import { Buffer } from "node:buffer";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  extractStdioFrames,
  formatStdioFrame,
  forwardJsonRpcToTrauma,
} from "../../../scripts/trauma-mcp";
import {
  GET as GET_AGENT_MEMORIES,
  POST as POST_AGENT_MEMORIES,
} from "../../../src/routes/api/agent/v1/memories";
import {
  DELETE as DELETE_AGENT_MEMORY,
  GET as GET_AGENT_MEMORY,
  PATCH as PATCH_AGENT_MEMORY,
} from "../../../src/routes/api/agent/v1/memories/[memoryId]";
import { GET as GET_MCP, POST as POST_MCP } from "../../../src/routes/api/mcp";
import { TRAUMA_API_TOKEN_ENV_VAR } from "../../../src/server/http/api-auth";
import { ensureRuntimeProcessLease } from "../../../src/server/runtime/process-lease";
import {
  createApiEvent,
  loadRouteConfig,
  writeRouteConfig,
} from "../routes/api-test-helpers";

const tempDirs: string[] = [];
const leaseDisposers: Array<() => void> = [];
const originalConfigPath = process.env.TRAUMA_CONFIG_PATH;
const originalApiToken = process.env[TRAUMA_API_TOKEN_ENV_VAR];
const originalAllowedHosts = process.env.TRAUMA_ALLOWED_HOSTS;

afterEach(async () => {
  for (const dispose of leaseDisposers.splice(0)) {
    dispose();
  }
  if (originalConfigPath === undefined) {
    delete process.env.TRAUMA_CONFIG_PATH;
  } else {
    process.env.TRAUMA_CONFIG_PATH = originalConfigPath;
  }
  if (originalApiToken === undefined) {
    delete process.env[TRAUMA_API_TOKEN_ENV_VAR];
  } else {
    process.env[TRAUMA_API_TOKEN_ENV_VAR] = originalApiToken;
  }
  if (originalAllowedHosts === undefined) {
    delete process.env.TRAUMA_ALLOWED_HOSTS;
  } else {
    process.env.TRAUMA_ALLOWED_HOSTS = originalAllowedHosts;
  }

  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function setupMcpWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "trauma-mcp-"));
  tempDirs.push(root);
  const configPath = await writeRouteConfig(root);
  process.env.TRAUMA_CONFIG_PATH = configPath;
  process.env.TRAUMA_ALLOWED_HOSTS = "trauma.haunted.fail";
  const config = loadRouteConfig(configPath);
  const lease = ensureRuntimeProcessLease(config);
  leaseDisposers.push(() => lease.release());
  return { root, config };
}

async function callMcp(
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const request = new Request("http://127.0.0.1:3000/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return POST_MCP(createApiEvent(request));
}

describe("Trauma MCP endpoint and Agent v1 report routes", () => {
  it("handles MCP initialize, tools/list, and full publish -> read -> edit -> search -> delete lifecycle", async () => {
    await setupMcpWorkspace();

    const getRes = await GET_MCP();
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");

    const initRes = await callMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initJson.result.protocolVersion).toBe("2025-03-26");
    expect(initJson.result.serverInfo.name).toBe("trauma-mcp");

    const notifRes = await callMcp({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notifRes.status).toBe(202);

    const listToolsRes = await callMcp({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    const listToolsJson = (await listToolsRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const toolNames = listToolsJson.result.tools.map((tool) => tool.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        "trauma_get_context",
        "trauma_list_memories",
        "trauma_get_memory",
        "trauma_publish_report",
        "trauma_edit_memory",
        "trauma_import_url",
        "trauma_set_triage",
        "trauma_delete_memory",
        "trauma_list_taxonomy",
      ]),
    );

    // 1. Publish lossless Markdown report
    const publishRes = await callMcp({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "trauma_publish_report",
        arguments: {
          title: "MCP Report Test",
          markdown: "# MCP Report Test\n\nOriginal section: mcp_alpha_token.\n",
          description: "Published via MCP",
          triage_state: "today",
          tags: ["mcp", "report"],
          categories: ["research"],
        },
      },
    });
    const publishEnvelope = (await publishRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(publishEnvelope.result.isError).toBeUndefined();
    const published = JSON.parse(publishEnvelope.result.content[0]!.text) as {
      id: string;
      traumaUrl: string;
      triageState: string;
      tags: string[];
      categories: string[];
    };
    expect(published.traumaUrl).toBe(
      `https://trauma.haunted.fail/memories/${published.id}`,
    );
    expect(published.triageState).toBe("today");
    expect(published.tags.sort()).toEqual(["mcp", "report"]);
    expect(published.categories).toEqual(["research"]);

    // 2. Edit the report surgically via trauma_edit_memory
    const editRes = await callMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "trauma_edit_memory",
        arguments: {
          memory_id: published.id,
          title: "MCP Report Test (Revised)",
          edits: [
            {
              old_text: "mcp_alpha_token",
              new_text: "mcp_beta_revised",
            },
          ],
          add_tags: ["revised"],
          remove_tags: ["report"],
        },
      },
    });
    const editEnvelope = (await editRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(editEnvelope.result.isError).toBeUndefined();
    const edited = JSON.parse(editEnvelope.result.content[0]!.text) as {
      title: string;
      changedFields: string[];
      tags: string[];
    };
    expect(edited.title).toBe("MCP Report Test (Revised)");
    expect(edited.changedFields).toEqual(
      expect.arrayContaining(["title", "markdown", "tags"]),
    );
    expect(edited.tags.sort()).toEqual(["mcp", "revised"]);

    // 3. Read back full memory via trauma_get_memory
    const getMemRes = await callMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "trauma_get_memory",
        arguments: { memory_id: published.id },
      },
    });
    const getMemEnvelope = (await getMemRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const fetched = JSON.parse(getMemEnvelope.result.content[0]!.text) as {
      title: string;
      markdown: string;
    };
    expect(fetched.title).toBe("MCP Report Test (Revised)");
    expect(fetched.markdown).toContain("mcp_beta_revised");
    expect(fetched.markdown).not.toContain("mcp_alpha_token");

    // 4. Full-text search via trauma_list_memories
    const searchRes = await callMcp({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "trauma_list_memories",
        arguments: { q: "mcp_beta_revised", triage_state: "today" },
      },
    });
    const searchEnvelope = (await searchRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const searchPayload = JSON.parse(searchEnvelope.result.content[0]!.text) as {
      items: Array<{ id: string }>;
    };
    expect(searchPayload.items.map((item) => item.id)).toContain(published.id);

    // 5. Taxonomy & Context
    const taxRes = await callMcp({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "trauma_list_taxonomy", arguments: {} },
    });
    const taxEnvelope = (await taxRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const taxonomy = JSON.parse(taxEnvelope.result.content[0]!.text) as {
      tags: Array<{ name: string }>;
      categories: Array<{ name: string }>;
    };
    expect(taxonomy.tags.map((t) => t.name)).toContain("revised");
    expect(taxonomy.categories.map((c) => c.name)).toContain("research");

    // 6. Delete memory via trauma_delete_memory
    const delRes = await callMcp({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: {
        name: "trauma_delete_memory",
        arguments: { memory_id: published.id },
      },
    });
    const delEnvelope = (await delRes.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(delEnvelope.result.isError).toBeUndefined();
    expect(JSON.parse(delEnvelope.result.content[0]!.text)).toEqual({
      deleted: true,
      memoryId: published.id,
    });
  });

  it("enforces Bearer auth on /api/mcp and supports Agent v1 REST create/list/patch/delete", async () => {
    await setupMcpWorkspace();
    process.env[TRAUMA_API_TOKEN_ENV_VAR] = "test-secret-token-value";

    const unauthorized = await callMcp(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { authorization: "Bearer wrong-token" },
    );
    expect(unauthorized.status).toBe(401);

    const authorizedHeaders = {
      "content-type": "application/json",
      authorization: "Bearer test-secret-token-value",
    };

    const createRes = await POST_AGENT_MEMORIES(
      createApiEvent(
        new Request("http://127.0.0.1:3000/api/agent/v1/memories", {
          method: "POST",
          headers: authorizedHeaders,
          body: JSON.stringify({
            title: "REST Report",
            markdown: "# REST Report\n\nBody before patch.",
            triageState: "today",
            tags: ["rest"],
          }),
        }),
      ),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { memory: { id: string } };

    const patchRes = await PATCH_AGENT_MEMORY(
      createApiEvent(
        new Request(`http://127.0.0.1:3000/api/agent/v1/memories/${created.memory.id}`, {
          method: "PATCH",
          headers: authorizedHeaders,
          body: JSON.stringify({
            edits: [{ oldText: "Body before patch.", newText: "Body after patch." }],
          }),
        }),
        { memoryId: created.memory.id },
      ),
    );
    expect(patchRes.status).toBe(200);

    const readRes = await GET_AGENT_MEMORY(
      createApiEvent(
        new Request(`http://127.0.0.1:3000/api/agent/v1/memories/${created.memory.id}`, {
          headers: { authorization: "Bearer test-secret-token-value" },
        }),
        { memoryId: created.memory.id },
      ),
    );
    expect(readRes.status).toBe(200);
    const readJson = (await readRes.json()) as { markdown: string };
    expect(readJson.markdown).toContain("Body after patch.");

    const listRes = await GET_AGENT_MEMORIES(
      createApiEvent(
        new Request("http://127.0.0.1:3000/api/agent/v1/memories?q=after+patch", {
          headers: { authorization: "Bearer test-secret-token-value" },
        }),
      ),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { items: Array<{ id: string }> };
    expect(listJson.items.map((item) => item.id)).toContain(created.memory.id);

    const delRes = await DELETE_AGENT_MEMORY(
      createApiEvent(
        new Request(`http://127.0.0.1:3000/api/agent/v1/memories/${created.memory.id}`, {
          method: "DELETE",
          headers: { authorization: "Bearer test-secret-token-value" },
        }),
        { memoryId: created.memory.id },
      ),
    );
    expect(delRes.status).toBe(200);
  });

  it("parses both NDJSON and Content-Length stdio frames and forwards JSON-RPC cleanly", async () => {
    const ndjson = Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"partial":');
    const parsedNdjson = extractStdioFrames(ndjson);
    expect(parsedNdjson.frames).toEqual([
      { mode: "ndjson", payload: '{"jsonrpc":"2.0","id":1,"method":"ping"}' },
    ]);
    expect(parsedNdjson.remainder.toString("utf8")).toBe('{"partial":');

    const body = '{"jsonrpc":"2.0","id":2,"method":"tools/list"}';
    const framed = formatStdioFrame(body, "content-length");
    const parsedFramed = extractStdioFrames(framed);
    expect(parsedFramed.frames).toEqual([{ mode: "content-length", payload: body }]);
    expect(parsedFramed.remainder.byteLength).toBe(0);

    const reply = await forwardJsonRpcToTrauma(body, {
      baseUrl: "http://127.0.0.1:3000",
      apiToken: "tok",
      fetchImpl: (async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        expect(headers.authorization).toBe("Bearer tok");
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });
    expect(JSON.parse(reply!)).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { tools: [] },
    });
  });
});
