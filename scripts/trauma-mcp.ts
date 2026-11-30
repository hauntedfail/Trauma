import { Buffer } from "node:buffer";

import {
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_PARSE_ERROR,
  jsonRpcError,
} from "../src/server/mcp/protocol";

export type StdioFramingMode = "ndjson" | "content-length";

export interface ParsedStdioFrame {
  mode: StdioFramingMode;
  payload: string;
}

export interface TraumaMcpBridgeOptions {
  baseUrl: string;
  apiToken?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TRAUMA_URL = "http://127.0.0.1:3000";

export function resolveBridgeOptions(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): TraumaMcpBridgeOptions {
  let baseUrl = env.TRAUMA_URL?.trim() || DEFAULT_TRAUMA_URL;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url" && i + 1 < argv.length) {
      baseUrl = argv[i + 1]!.trim();
      i += 1;
    } else if (arg?.startsWith("--url=")) {
      baseUrl = arg.slice("--url=".length).trim();
    }
  }
  const apiToken = env.TRAUMA_API_TOKEN?.trim() || undefined;
  return {
    baseUrl: baseUrl.replace(/\/$/, ""),
    ...(apiToken === undefined ? {} : { apiToken }),
  };
}

export function formatStdioFrame(
  payload: string,
  mode: StdioFramingMode,
): Buffer {
  if (mode === "content-length") {
    const body = Buffer.from(payload, "utf8");
    const header = Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "utf8");
    return Buffer.concat([header, body]);
  }
  return Buffer.from(`${payload}\n`, "utf8");
}

export function extractStdioFrames(buffer: Buffer): {
  frames: ParsedStdioFrame[];
  remainder: Buffer;
} {
  const frames: ParsedStdioFrame[] = [];
  let cursor = buffer;

  while (cursor.byteLength > 0) {
    // Strip leading blank lines between NDJSON frames.
    while (
      cursor.byteLength > 0 &&
      (cursor[0] === 0x0a || cursor[0] === 0x0d)
    ) {
      cursor = cursor.subarray(1);
    }
    if (cursor.byteLength === 0) {
      break;
    }

    const prefix = cursor.subarray(0, Math.min(cursor.byteLength, 32)).toString("utf8");
    if (/^content-length:/i.test(prefix)) {
      const headerEnd = findHeaderSeparator(cursor);
      if (headerEnd === null) {
        break;
      }
      const headerText = cursor.subarray(0, headerEnd.index).toString("utf8");
      const match = /content-length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        // Malformed header block; discard up to separator.
        cursor = cursor.subarray(headerEnd.index + headerEnd.length);
        continue;
      }
      const contentLength = Number.parseInt(match[1]!, 10);
      const bodyStart = headerEnd.index + headerEnd.length;
      if (cursor.byteLength < bodyStart + contentLength) {
        break;
      }
      const payload = cursor
        .subarray(bodyStart, bodyStart + contentLength)
        .toString("utf8");
      frames.push({ mode: "content-length", payload });
      cursor = cursor.subarray(bodyStart + contentLength);
      continue;
    }

    const newlineIndex = cursor.indexOf(0x0a);
    if (newlineIndex === -1) {
      break;
    }
    const line = cursor.subarray(0, newlineIndex).toString("utf8").trim();
    cursor = cursor.subarray(newlineIndex + 1);
    if (line.length > 0) {
      frames.push({ mode: "ndjson", payload: line });
    }
  }

  return { frames, remainder: cursor };
}

export async function forwardJsonRpcToTrauma(
  rawJson: string,
  options: TraumaMcpBridgeOptions,
): Promise<string | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return JSON.stringify(
      jsonRpcError(null, JSON_RPC_PARSE_ERROR, "Parse error: invalid JSON"),
    );
  }

  const endpoint = `${options.baseUrl}/api/mcp`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.apiToken !== undefined) {
    headers.authorization = `Bearer ${options.apiToken}`;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(parsed),
    });

    if (response.status === 202 || response.status === 204) {
      return null;
    }

    const responseText = await response.text();
    if (!response.ok) {
      const requestId = extractJsonRpcId(parsed);
      if (requestId === undefined) {
        return null;
      }
      return JSON.stringify(
        jsonRpcError(
          requestId,
          JSON_RPC_INTERNAL_ERROR,
          `Trauma MCP endpoint returned HTTP ${response.status}: ${responseText.slice(0, 300)}`,
        ),
      );
    }

    const trimmed = responseText.trim();
    return trimmed.length === 0 ? null : trimmed;
  } catch (error) {
    const requestId = extractJsonRpcId(parsed);
    if (requestId === undefined) {
      return null;
    }
    const detail = error instanceof Error ? error.message : String(error);
    return JSON.stringify(
      jsonRpcError(
        requestId,
        JSON_RPC_INTERNAL_ERROR,
        `Failed to reach Trauma server at ${endpoint}: ${detail}`,
      ),
    );
  }
}

function findHeaderSeparator(
  buffer: Buffer,
): { index: number; length: number } | null {
  const crlf = buffer.indexOf("\r\n\r\n");
  if (crlf !== -1) {
    return { index: crlf, length: 4 };
  }
  const lf = buffer.indexOf("\n\n");
  if (lf !== -1) {
    return { index: lf, length: 2 };
  }
  return null;
}

function extractJsonRpcId(
  payload: unknown,
): string | number | null | undefined {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (!Object.hasOwn(record, "id")) {
    return undefined;
  }
  const id = record.id;
  if (id === null || typeof id === "string" || typeof id === "number") {
    return id;
  }
  return null;
}

async function runStdioBridge(): Promise<void> {
  const options = resolveBridgeOptions();
  let buffered: Buffer = Buffer.alloc(0);
  let queue: Promise<void> = Promise.resolve();

  const scheduleFrame = (frame: ParsedStdioFrame) => {
    queue = queue.then(async () => {
      const reply = await forwardJsonRpcToTrauma(frame.payload, options);
      if (reply !== null) {
        process.stdout.write(formatStdioFrame(reply, frame.mode));
      }
    });
  };

  process.stdin.on("data", (chunk: Buffer | string) => {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    buffered = Buffer.concat([buffered, incoming]);
    const extracted = extractStdioFrames(buffered);
    buffered = extracted.remainder;
    for (const frame of extracted.frames) {
      scheduleFrame(frame);
    }
  });

  await new Promise<void>((resolve) => {
    process.stdin.on("end", () => {
      if (buffered.byteLength > 0) {
        const trailing = buffered.toString("utf8").trim();
        if (trailing.length > 0 && trailing.startsWith("{")) {
          scheduleFrame({ mode: "ndjson", payload: trailing });
        }
      }
      void queue.finally(resolve);
    });
    process.stdin.on("error", () => {
      void queue.finally(resolve);
    });
  });
}

if (import.meta.main) {
  runStdioBridge().catch((error) => {
    process.stderr.write(
      `trauma-mcp fatal error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
}
