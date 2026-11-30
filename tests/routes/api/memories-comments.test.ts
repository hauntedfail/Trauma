import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  GET as GET_COMMENTS,
  POST as POST_COMMENT,
} from "../../../src/routes/api/memories/[memoryId]/comments";
import { DELETE as DELETE_COMMENT } from "../../../src/routes/api/memories/[memoryId]/comments/[commentId]";
import { initializeDatabase } from "../../../src/server/db";
import { TRAUMA_API_TOKEN_ENV_VAR } from "../../../src/server/http/api-auth";
import {
  createApiEvent,
  loadRouteConfig,
  writeRouteConfig,
} from "../../server/routes/api-test-helpers";

const tempDirs: string[] = [];
const originalConfigPath = process.env.TRAUMA_CONFIG_PATH;
const originalApiToken = process.env[TRAUMA_API_TOKEN_ENV_VAR];

const MEMORY_ID = "018f04a2-3c6f-7c88-9a8b-8c99a9b7f701";
const MISSING_MEMORY_ID = "018f04a2-3c6f-7c88-9a8b-8c99a9b7f799";

afterEach(async () => {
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

  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function setupWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "trauma-comments-api-"));
  tempDirs.push(root);
  const configPath = await writeRouteConfig(root);
  process.env.TRAUMA_CONFIG_PATH = configPath;
  const config = loadRouteConfig(configPath);
  const connection = initializeDatabase(config);
  const now = new Date("2026-12-01T00:00:00.000Z");

  try {
    await connection.repositories.memories.create({
      id: MEMORY_ID,
      url: "https://example.com/setup",
      title: "Setup Guide",
      description: null,
      faviconUrl: null,
      contentPath: `memories/${MEMORY_ID}/CONTENT.md`,
      extractionStatus: "success",
      extractionError: null,
      backupStatus: "disabled",
      triageState: "today",
      triageChangedAt: now,
      wordCount: 100,
      createdAt: now,
      updatedAt: now,
    });
  } finally {
    connection.close();
  }

  return { config };
}

describe("memory comments API", () => {
  it("lists, creates, preserves multiline logs, and deletes comments", async () => {
    await setupWorkspace();

    const emptyRes = await GET_COMMENTS(
      createApiEvent(
        new Request(`http://127.0.0.1:3000/api/memories/${MEMORY_ID}/comments`),
        { memoryId: MEMORY_ID },
      ),
    );
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ comments: [] });

    const multilineLog = "PS C:\\setup> error\n  line 2\n  UnauthorizedAccessException";
    const postRes = await POST_COMMENT(
      createApiEvent(
        new Request(`http://127.0.0.1:3000/api/memories/${MEMORY_ID}/comments`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://127.0.0.1:3000",
          },
          body: JSON.stringify({ body: multilineLog }),
        }),
        { memoryId: MEMORY_ID },
      ),
    );
    expect(postRes.status).toBe(201);
    const createdJson = (await postRes.json()) as {
      comment: { id: string; memoryId: string; author: string; body: string };
    };
    expect(createdJson.comment.memoryId).toBe(MEMORY_ID);
    expect(createdJson.comment.author).toBe("owner");
    expect(createdJson.comment.body).toBe(multilineLog);

    const listRes = await GET_COMMENTS(
      createApiEvent(
        new Request(`http://127.0.0.1:3000/api/memories/${MEMORY_ID}/comments`),
        { memoryId: MEMORY_ID },
      ),
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      comments: Array<{ id: string; body: string }>;
    };
    expect(listJson.comments).toHaveLength(1);
    expect(listJson.comments[0]?.body).toBe(multilineLog);

    const deleteRes = await DELETE_COMMENT(
      createApiEvent(
        new Request(
          `http://127.0.0.1:3000/api/memories/${MEMORY_ID}/comments/${createdJson.comment.id}`,
          {
            method: "DELETE",
            headers: { origin: "http://127.0.0.1:3000" },
          },
        ),
        { memoryId: MEMORY_ID, commentId: createdJson.comment.id },
      ),
    );
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({
      deleted: true,
      commentId: createdJson.comment.id,
    });

    const afterDeleteRes = await GET_COMMENTS(
      createApiEvent(
        new Request(`http://127.0.0.1:3000/api/memories/${MEMORY_ID}/comments`),
        { memoryId: MEMORY_ID },
      ),
    );
    expect(await afterDeleteRes.json()).toEqual({ comments: [] });
  });

  it("rejects empty body and returns 404 for missing memory or comment", async () => {
    await setupWorkspace();

    const emptyPost = await POST_COMMENT(
      createApiEvent(
        new Request(`http://127.0.0.1:3000/api/memories/${MEMORY_ID}/comments`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://127.0.0.1:3000",
          },
          body: JSON.stringify({ body: "   \n  " }),
        }),
        { memoryId: MEMORY_ID },
      ),
    );
    expect(emptyPost.status).toBe(400);

    const missingGet = await GET_COMMENTS(
      createApiEvent(
        new Request(
          `http://127.0.0.1:3000/api/memories/${MISSING_MEMORY_ID}/comments`,
        ),
        { memoryId: MISSING_MEMORY_ID },
      ),
    );
    expect(missingGet.status).toBe(404);

    const missingDelete = await DELETE_COMMENT(
      createApiEvent(
        new Request(
          `http://127.0.0.1:3000/api/memories/${MEMORY_ID}/comments/nonexistent`,
          {
            method: "DELETE",
            headers: { origin: "http://127.0.0.1:3000" },
          },
        ),
        { memoryId: MEMORY_ID, commentId: "nonexistent" },
      ),
    );
    expect(missingDelete.status).toBe(404);
  });
});
