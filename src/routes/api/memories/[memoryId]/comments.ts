import { randomUUID } from "node:crypto";

import type { APIEvent } from "@solidjs/start/server";

import { loadRuntimeTraumaConfig, TraumaConfigError } from "~/server/config";
import { initializeDatabase, type MemoryComment } from "~/server/db";
import { readJsonMutationRequest } from "~/server/http/mutation-request";

const MAX_COMMENT_BODY_LENGTH = 500_000;
const MAX_COMMENT_AUTHOR_LENGTH = 64;
const ALLOWED_KEYS = new Set(["body", "author"]);

type CommentPayload =
  | { ok: true; author: string; body: string }
  | { ok: false; error: string; status?: number };

export async function GET(event: APIEvent): Promise<Response> {
  const memoryId = event.params.memoryId?.trim();
  if (memoryId === undefined || memoryId === "") {
    return json({ error: "memoryId must be a non-empty string" }, { status: 400 });
  }

  let config;
  try {
    config = loadRuntimeTraumaConfig();
  } catch (error) {
    return json({ error: formatConfigError(error) }, { status: 500 });
  }

  const connection = initializeDatabase(config);
  try {
    const memory = await connection.repositories.memories.findById(memoryId);
    if (memory === undefined) {
      return json({ error: "memory was not found" }, { status: 404 });
    }
    const comments = await connection.repositories.comments.listForMemory(memoryId);
    return json({ comments: comments.map(formatComment) }, { status: 200 });
  } finally {
    connection.close();
  }
}

export async function POST(event: APIEvent): Promise<Response> {
  const memoryId = event.params.memoryId?.trim();
  if (memoryId === undefined || memoryId === "") {
    return json({ error: "memoryId must be a non-empty string" }, { status: 400 });
  }

  const payload = await parseCommentPayload(event.request);
  if (!payload.ok) {
    return json({ error: payload.error }, { status: payload.status ?? 400 });
  }

  let config;
  try {
    config = loadRuntimeTraumaConfig();
  } catch (error) {
    return json({ error: formatConfigError(error) }, { status: 500 });
  }

  const now = new Date();
  const connection = initializeDatabase(config);
  try {
    const memory = await connection.repositories.memories.findById(memoryId);
    if (memory === undefined) {
      return json({ error: "memory was not found" }, { status: 404 });
    }

    const comment = await connection.repositories.comments.create({
      id: randomUUID(),
      memoryId,
      author: payload.author,
      body: payload.body,
      createdAt: now,
      updatedAt: now,
    });

    return json({ comment: formatComment(comment) }, { status: 201 });
  } finally {
    connection.close();
  }
}

async function parseCommentPayload(request: Request): Promise<CommentPayload> {
  const result = await readJsonMutationRequest(request);
  if (!result.ok) {
    return result;
  }

  const payload = result.payload;
  if (!isRecord(payload)) {
    return { ok: false, error: "request body must be an object" };
  }

  for (const key of Object.keys(payload)) {
    if (!ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `unexpected field in request body: ${key}` };
    }
  }

  if (typeof payload.body !== "string") {
    return { ok: false, error: "body must be a string" };
  }
  if (payload.body.trim().length === 0) {
    return { ok: false, error: "body must not be empty" };
  }
  if (payload.body.length > MAX_COMMENT_BODY_LENGTH) {
    return {
      ok: false,
      error: `body exceeds maximum length (${MAX_COMMENT_BODY_LENGTH} chars)`,
      status: 413,
    };
  }

  let author = "owner";
  if (payload.author !== undefined) {
    if (typeof payload.author !== "string") {
      return { ok: false, error: "author must be a string" };
    }
    const trimmedAuthor = payload.author.trim();
    if (trimmedAuthor.length === 0) {
      return { ok: false, error: "author must not be empty" };
    }
    if (trimmedAuthor.length > MAX_COMMENT_AUTHOR_LENGTH) {
      return {
        ok: false,
        error: `author exceeds maximum length (${MAX_COMMENT_AUTHOR_LENGTH} chars)`,
      };
    }
    author = trimmedAuthor;
  }

  return { ok: true, author, body: payload.body };
}

function formatComment(comment: MemoryComment) {
  return {
    id: comment.id,
    memoryId: comment.memoryId,
    author: comment.author,
    body: comment.body,
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatConfigError(error: unknown): string {
  if (error instanceof TraumaConfigError) {
    return error.message;
  }
  return "failed to load Trauma configuration";
}

function json(data: unknown, init: ResponseInit): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...init.headers,
    },
  });
}
