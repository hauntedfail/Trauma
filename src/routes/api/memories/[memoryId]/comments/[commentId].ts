import type { APIEvent } from "@solidjs/start/server";

import { loadRuntimeTraumaConfig, TraumaConfigError } from "~/server/config";
import { initializeDatabase } from "~/server/db";
import { guardMutationRequest } from "~/server/http/mutation-request";

export async function DELETE(event: APIEvent): Promise<Response> {
  const guard = guardMutationRequest(event.request);
  if (!guard.ok) {
    return json({ error: guard.error }, { status: guard.status });
  }

  const memoryId = event.params.memoryId?.trim();
  const commentId = event.params.commentId?.trim();
  if (memoryId === undefined || memoryId === "") {
    return json({ error: "memoryId must be a non-empty string" }, { status: 400 });
  }
  if (commentId === undefined || commentId === "") {
    return json({ error: "commentId must be a non-empty string" }, { status: 400 });
  }

  let config;
  try {
    config = loadRuntimeTraumaConfig();
  } catch (error) {
    return json({ error: formatConfigError(error) }, { status: 500 });
  }

  const connection = initializeDatabase(config);
  try {
    const deleted = await connection.repositories.comments.deleteById({
      memoryId,
      commentId,
    });
    if (!deleted) {
      return json({ error: "comment was not found" }, { status: 404 });
    }
    return json({ deleted: true, commentId }, { status: 200 });
  } finally {
    connection.close();
  }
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
