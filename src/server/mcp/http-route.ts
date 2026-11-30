import type { APIEvent } from "@solidjs/start/server";

import { isRecord } from "../agent-api/helpers";
import { MAX_AGENT_MARKDOWN_BODY_BYTES } from "../agent-api/memory-mutation-routes";
import { jsonResponse } from "../http/json";
import { readJsonMutationRequest } from "../http/mutation-request";
import {
  dispatchTraumaMcpTool,
  type TraumaMcpDispatchDependencies,
} from "./dispatch";
import {
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  jsonRpcError,
  jsonRpcSuccess,
  MCP_SERVER_INFO,
  negotiateProtocolVersion,
  type JsonRpcId,
  type JsonRpcResponse,
} from "./protocol";
import { TRAUMA_MCP_TOOLS } from "./tool-definitions";

export interface TraumaMcpHttpDependencies extends TraumaMcpDispatchDependencies {}

export function resolvePublicBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const explicit = env.TRAUMA_PUBLIC_URL?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit.replace(/\/$/, "");
  }
  const allowedHosts = env.TRAUMA_ALLOWED_HOSTS?.trim();
  if (allowedHosts !== undefined && allowedHosts.length > 0) {
    const firstHost = allowedHosts
      .split(",")
      .map((entry) => entry.trim())
      .find((entry) => entry.length > 0);
    if (firstHost !== undefined) {
      return `https://${firstHost}`;
    }
  }
  return undefined;
}

export async function handleMcpJsonRpcPayload(
  payload: unknown,
  deps: TraumaMcpHttpDependencies = {},
): Promise<JsonRpcResponse | null> {
  if (!isRecord(payload) || payload.jsonrpc !== "2.0" || typeof payload.method !== "string") {
    return jsonRpcError(null, JSON_RPC_INVALID_REQUEST, "Invalid JSON-RPC 2.0 request");
  }

  const hasId = Object.hasOwn(payload, "id");
  const rawId = payload.id;
  if (
    hasId &&
    rawId !== null &&
    typeof rawId !== "string" &&
    typeof rawId !== "number"
  ) {
    return jsonRpcError(null, JSON_RPC_INVALID_REQUEST, "Invalid JSON-RPC id");
  }
  const id: JsonRpcId = hasId ? (rawId as JsonRpcId) : null;
  const method = payload.method;
  const params = payload.params;

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return null;
  }

  if (method === "initialize") {
    const requestedVersion = isRecord(params) ? params.protocolVersion : undefined;
    return jsonRpcSuccess(id, {
      protocolVersion: negotiateProtocolVersion(requestedVersion),
      capabilities: {
        tools: {
          listChanged: false,
        },
      },
      serverInfo: MCP_SERVER_INFO,
    });
  }

  if (method === "ping") {
    return jsonRpcSuccess(id, {});
  }

  if (method === "tools/list") {
    return jsonRpcSuccess(id, {
      tools: TRAUMA_MCP_TOOLS,
    });
  }

  if (method === "tools/call") {
    if (!isRecord(params) || typeof params.name !== "string" || params.name.trim() === "") {
      return jsonRpcError(id, JSON_RPC_INVALID_PARAMS, "tools/call requires a non-empty tool name");
    }
    try {
      const result = await dispatchTraumaMcpTool(params.name.trim(), params.arguments, {
        ...deps,
        publicBaseUrl: deps.publicBaseUrl ?? resolvePublicBaseUrl(),
      });
      return jsonRpcSuccess(id, result);
    } catch (error) {
      return jsonRpcError(
        id,
        JSON_RPC_INTERNAL_ERROR,
        error instanceof Error ? error.message : "Internal MCP error",
      );
    }
  }

  if (!hasId) {
    return null;
  }

  return jsonRpcError(id, JSON_RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
}

export function createMcpPostHandler(deps: TraumaMcpHttpDependencies = {}) {
  return async function postMcp(event: APIEvent): Promise<Response> {
    return handleMcpPostRequest(event, deps);
  };
}

export function createMcpGetHandler() {
  return async function getMcp(): Promise<Response> {
    return jsonResponse(
      { error: "Use POST /api/mcp with JSON-RPC 2.0 payloads" },
      {
        status: 405,
        headers: { allow: "POST" },
      },
    );
  };
}

export async function handleMcpPostRequest(
  event: APIEvent,
  deps: TraumaMcpHttpDependencies = {},
): Promise<Response> {
  const body = await readJsonMutationRequest(event.request, {
    maxBytes: MAX_AGENT_MARKDOWN_BODY_BYTES,
  });
  if (!body.ok) {
    return jsonResponse({ error: body.error }, { status: body.status });
  }

  if (Array.isArray(body.payload)) {
    if (body.payload.length === 0) {
      return jsonResponse(
        jsonRpcError(null, JSON_RPC_INVALID_REQUEST, "Empty JSON-RPC batch"),
        { status: 400 },
      );
    }
    const responses: JsonRpcResponse[] = [];
    for (const item of body.payload) {
      const response = await handleMcpJsonRpcPayload(item, deps);
      if (response !== null) {
        responses.push(response);
      }
    }
    if (responses.length === 0) {
      return new Response(null, { status: 202 });
    }
    return jsonResponse(responses, { status: 200 });
  }

  const response = await handleMcpJsonRpcPayload(body.payload, deps);
  if (response === null) {
    return new Response(null, { status: 202 });
  }
  return jsonResponse(response, { status: 200 });
}
