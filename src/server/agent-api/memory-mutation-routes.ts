import type { APIEvent } from "@solidjs/start/server";

import { getLengthBucket } from "../../components/memories/browse-data";
import { getMemoryBackupQueue, type MemoryBackupQueue } from "../backup";
import { BackupEnvironmentFailsafeError } from "../backup/environment";
import {
  loadRuntimeTraumaConfig,
  type ResolvedTraumaConfig,
} from "../config";
import { initializeDatabase } from "../db";
import {
  isMemoryTriageState,
  MEMORY_TRIAGE_STATES,
  type Memory,
  type MemoryTriageState,
} from "../db/repositories";
import { authenticateApiRequest } from "../http/api-auth";
import { formatConfigError, jsonResponse } from "../http/json";
import {
  guardMutationRequest,
  readJsonMutationRequest,
} from "../http/mutation-request";
import { ImportAdmissionError, validateImportUrl } from "../importer";
import { createRuntimeMemoryImporter } from "../importer/runtime";
import {
  AddMemoryIdempotencyConflictError,
  AddMemoryIdempotencyReplayError,
  addMemory,
} from "../memories/add-memory";
import {
  createMarkdownMemory,
  MarkdownMemoryValidationError,
} from "../memories/create-markdown-memory";
import { deleteMemory } from "../memories/delete-memory";
import { listAgentMemories } from "../memories/list-memories";
import { updateMemory } from "../memories/update-memory";
import {
  optionalBoolean,
  optionalNullableNonNegativeInt,
  optionalNullableString,
  optionalString,
  optionalStringArray,
  optionalTriageState,
  parseMarkdownEditsArg,
  requireNonEmptyString,
} from "../mcp/parsers";
import { MemoryContentStoreError } from "../store/memory-content";
import { agentErrorResponse, extractDomain, isRecord } from "./helpers";

export const MAX_AGENT_MARKDOWN_BODY_BYTES = 4 * 1024 * 1024;
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;

export interface AgentMemoryMutationDependencies {
  config?: ResolvedTraumaConfig;
  backupQueue?: MemoryBackupQueue;
  now?: () => Date;
}

export function createAgentMemoriesListHandler(
  deps: AgentMemoryMutationDependencies = {},
) {
  return async function getAgentMemories(event: APIEvent): Promise<Response> {
    return handleAgentListMemoriesRequest(event, deps);
  };
}

export function createAgentMemoriesCreateHandler(
  deps: AgentMemoryMutationDependencies = {},
) {
  return async function postAgentMemories(event: APIEvent): Promise<Response> {
    return handleAgentCreateMemoryRequest(event, deps);
  };
}

export function createAgentMemoryPatchHandler(
  deps: AgentMemoryMutationDependencies = {},
) {
  return async function patchAgentMemory(event: APIEvent): Promise<Response> {
    return handleAgentPatchMemoryRequest(event, deps);
  };
}

export function createAgentMemoryDeleteHandler(
  deps: AgentMemoryMutationDependencies = {},
) {
  return async function deleteAgentMemory(event: APIEvent): Promise<Response> {
    return handleAgentDeleteMemoryRequest(event, deps);
  };
}

export async function handleAgentListMemoriesRequest(
  event: APIEvent,
  deps: AgentMemoryMutationDependencies = {},
): Promise<Response> {
  const auth = authenticateApiRequest(event.request);
  if (!auth.ok) {
    return agentErrorResponse(auth.error, auth.status);
  }

  const url = new URL(event.request.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const tag = url.searchParams.get("tag")?.trim() ?? "";
  const category = url.searchParams.get("category")?.trim() ?? "";
  const rawLane =
    url.searchParams.get("triageState")?.trim() ??
    url.searchParams.get("triage_state")?.trim() ??
    url.searchParams.get("lane")?.trim() ??
    "";
  const rawRead = url.searchParams.get("read")?.trim().toLowerCase() ?? "all";
  const rawLimit = url.searchParams.get("limit")?.trim() ?? "";

  let limit = DEFAULT_LIST_LIMIT;
  if (rawLimit !== "") {
    if (!/^\d+$/.test(rawLimit)) {
      return agentErrorResponse(
        `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
        400,
      );
    }
    const parsed = Number.parseInt(rawLimit, 10);
    if (parsed < 1 || parsed > MAX_LIST_LIMIT) {
      return agentErrorResponse(
        `limit must be an integer between 1 and ${MAX_LIST_LIMIT}`,
        400,
      );
    }
    limit = parsed;
  }

  let readState: "all" | "read" | "unread" = "all";
  if (rawRead === "read" || rawRead === "true") {
    readState = "read";
  } else if (rawRead === "unread" || rawRead === "false") {
    readState = "unread";
  } else if (rawRead !== "all" && rawRead !== "") {
    return agentErrorResponse("read must be all, read, unread, true, or false", 400);
  }

  let triageState: MemoryTriageState | undefined;
  if (rawLane !== "") {
    if (!isMemoryTriageState(rawLane)) {
      return agentErrorResponse(
        `triageState must be one of: ${MEMORY_TRIAGE_STATES.join(", ")}`,
        400,
      );
    }
    triageState = rawLane;
  }

  let config: ResolvedTraumaConfig;
  try {
    config = deps.config ?? loadRuntimeTraumaConfig();
  } catch (error) {
    return agentErrorResponse(formatConfigError(error), 500);
  }

  const connection = initializeDatabase(config);
  try {
    const result = await listAgentMemories({
      config,
      connection,
      q,
      tag,
      category,
      triageState,
      readState,
      limit,
    });
    return jsonResponse(result, { status: 200 });
  } finally {
    connection.close();
  }
}

export async function handleAgentCreateMemoryRequest(
  event: APIEvent,
  deps: AgentMemoryMutationDependencies = {},
): Promise<Response> {
  const body = await readJsonMutationRequest(event.request, {
    maxBytes: MAX_AGENT_MARKDOWN_BODY_BYTES,
  });
  if (!body.ok) {
    return agentErrorResponse(body.error, body.status);
  }
  if (!isRecord(body.payload)) {
    return agentErrorResponse("request body must be an object", 400);
  }
  const payload = body.payload;

  let config: ResolvedTraumaConfig;
  try {
    config = deps.config ?? loadRuntimeTraumaConfig();
  } catch (error) {
    return agentErrorResponse(formatConfigError(error), 500);
  }

  const connection = initializeDatabase(config);
  const backupQueue = deps.backupQueue ?? getMemoryBackupQueue(config);
  try {
    if (Object.hasOwn(payload, "markdown")) {
      const title = requireNonEmptyString(payload.title, "title");
      const markdown = requireNonEmptyString(payload.markdown, "markdown");
      const url = optionalString(payload.url, "url");
      const description = optionalNullableString(payload.description, "description");
      const triageState = optionalTriageState(
        payload.triageState ?? payload.triage_state,
        "triageState",
      );
      const read = optionalBoolean(payload.read, "read");
      const tags = optionalStringArray(payload.tags, "tags");
      const categories = optionalStringArray(payload.categories, "categories");

      const created = await createMarkdownMemory({
        config,
        db: connection.db,
        backupQueue,
        title,
        markdown,
        ...(url === undefined ? {} : { url }),
        ...(description === undefined ? {} : { description }),
        ...(triageState === undefined ? {} : { triageState }),
        ...(read === undefined ? {} : { read }),
        ...(tags === undefined ? {} : { tags }),
        ...(categories === undefined ? {} : { categories }),
        ...(deps.now === undefined ? {} : { now: deps.now }),
      });
      return jsonResponse(
        {
          memory: toSerializedMemory(created.memory),
          tags: created.tags,
          categories: created.categories,
          wordCount: created.memory.wordCount,
        },
        { status: 201 },
      );
    }

    if (typeof payload.url !== "string" || payload.url.trim() === "") {
      return agentErrorResponse(
        "request body must provide either markdown + title or url",
        400,
      );
    }
    let validatedUrl: string;
    try {
      validatedUrl = await validateImportUrl(payload.url.trim());
    } catch {
      return agentErrorResponse("url must be a valid absolute URL", 400);
    }

    const memory = await addMemory({
      url: validatedUrl,
      config,
      db: connection.db,
      backupQueue,
      importer: createRuntimeMemoryImporter(),
      ...(deps.now === undefined ? {} : { now: deps.now }),
    });
    return jsonResponse({ memory: toSerializedMemory(memory) }, { status: 201 });
  } catch (error) {
    return mapMutationError(error);
  } finally {
    connection.close();
  }
}

export async function handleAgentPatchMemoryRequest(
  event: APIEvent,
  deps: AgentMemoryMutationDependencies = {},
): Promise<Response> {
  const memoryId = event.params.memoryId?.trim();
  if (memoryId === undefined || memoryId === "") {
    return agentErrorResponse("memoryId must be a non-empty string", 400);
  }

  const body = await readJsonMutationRequest(event.request, {
    maxBytes: MAX_AGENT_MARKDOWN_BODY_BYTES,
  });
  if (!body.ok) {
    return agentErrorResponse(body.error, body.status);
  }
  if (!isRecord(body.payload)) {
    return agentErrorResponse("request body must be an object", 400);
  }
  const payload = body.payload;

  let config: ResolvedTraumaConfig;
  try {
    config = deps.config ?? loadRuntimeTraumaConfig();
  } catch (error) {
    return agentErrorResponse(formatConfigError(error), 500);
  }

  const connection = initializeDatabase(config);
  const backupQueue = deps.backupQueue ?? getMemoryBackupQueue(config);
  try {
    const title = optionalString(payload.title, "title");
    const description = optionalNullableString(payload.description, "description");
    const url = optionalString(payload.url, "url");
    const markdown = optionalString(payload.markdown, "markdown");
    const edits = parseMarkdownEditsArg(payload.edits);
    const triageState = optionalTriageState(
      payload.triageState ?? payload.triage_state,
      "triageState",
    );
    const todayCap = optionalNullableNonNegativeInt(
      payload.todayCap ?? payload.today_cap,
      "todayCap",
    );
    const read = optionalBoolean(payload.read, "read");
    const tags = optionalStringArray(payload.tags, "tags");
    const addTags = optionalStringArray(payload.addTags ?? payload.add_tags, "addTags");
    const removeTags = optionalStringArray(
      payload.removeTags ?? payload.remove_tags,
      "removeTags",
    );
    const categories = optionalStringArray(payload.categories, "categories");
    const addCategories = optionalStringArray(
      payload.addCategories ?? payload.add_categories,
      "addCategories",
    );
    const removeCategories = optionalStringArray(
      payload.removeCategories ?? payload.remove_categories,
      "removeCategories",
    );

    const result = await updateMemory({
      config,
      db: connection.db,
      backupQueue,
      memoryId,
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      ...(url === undefined ? {} : { url }),
      ...(markdown === undefined ? {} : { markdown }),
      ...(edits === undefined ? {} : { edits }),
      ...(triageState === undefined ? {} : { triageState }),
      ...(todayCap === undefined ? {} : { todayCap }),
      ...(read === undefined ? {} : { read }),
      ...(tags === undefined ? {} : { tags }),
      ...(addTags === undefined ? {} : { addTags }),
      ...(removeTags === undefined ? {} : { removeTags }),
      ...(categories === undefined ? {} : { categories }),
      ...(addCategories === undefined ? {} : { addCategories }),
      ...(removeCategories === undefined ? {} : { removeCategories }),
      ...(deps.now === undefined ? {} : { now: deps.now }),
    });
    return jsonResponse(
      {
        memory: toSerializedMemory(result.memory),
        wordCount: result.wordCount,
        changedFields: result.changedFields,
        tags: result.tags,
        categories: result.categories,
      },
      { status: 200 },
    );
  } catch (error) {
    return mapMutationError(error);
  } finally {
    connection.close();
  }
}

export async function handleAgentDeleteMemoryRequest(
  event: APIEvent,
  deps: AgentMemoryMutationDependencies = {},
): Promise<Response> {
  const guard = guardMutationRequest(event.request);
  if (!guard.ok) {
    return agentErrorResponse(guard.error, guard.status);
  }
  const memoryId = event.params.memoryId?.trim();
  if (memoryId === undefined || memoryId === "") {
    return agentErrorResponse("memoryId must be a non-empty string", 400);
  }

  let config: ResolvedTraumaConfig;
  try {
    config = deps.config ?? loadRuntimeTraumaConfig();
  } catch (error) {
    return agentErrorResponse(formatConfigError(error), 500);
  }

  const connection = initializeDatabase(config);
  try {
    const result = await deleteMemory({
      backupQueue: config.backup.git.enabled
        ? undefined
        : (deps.backupQueue ?? getMemoryBackupQueue(config)),
      config,
      db: connection.db,
      memoryId,
    });
    if (result.status === "not_found") {
      return agentErrorResponse("memory was not found", 404);
    }
    if (result.status === "failed") {
      return agentErrorResponse("failed to delete memory", 500);
    }
    return jsonResponse({ deleted: true, memoryId }, { status: 200 });
  } catch (error) {
    return mapMutationError(error);
  } finally {
    connection.close();
  }
}

function toSerializedMemory(memory: Memory) {
  return {
    id: memory.id,
    url: memory.url,
    domain: extractDomain(memory.url),
    title: memory.title,
    description: memory.description,
    extractionStatus: memory.extractionStatus,
    read: memory.read,
    triageState: memory.triageState,
    triageChangedAt: memory.triageChangedAt?.toISOString() ?? null,
    wordCount: memory.wordCount,
    lengthBucket: getLengthBucket(memory.wordCount),
    backupStatus: memory.backupStatus,
    createdAt: memory.createdAt.toISOString(),
    updatedAt: memory.updatedAt.toISOString(),
  };
}

function mapMutationError(error: unknown): Response {
  if (error instanceof MarkdownMemoryValidationError) {
    return agentErrorResponse(
      error.message,
      error.status,
      error.code === undefined ? undefined : { code: error.code },
    );
  }
  if (error instanceof MemoryContentStoreError) {
    const status = error.code === "missing_content" ? 404 : 500;
    return agentErrorResponse(error.message, status, { code: error.code });
  }
  if (error instanceof BackupEnvironmentFailsafeError) {
    return agentErrorResponse(error.message, 409, {
      code: "backup_failsafe",
      backupFailsafe: error.alert ?? null,
    });
  }
  if (
    error instanceof AddMemoryIdempotencyConflictError ||
    error instanceof AddMemoryIdempotencyReplayError
  ) {
    return agentErrorResponse(error.message, 409);
  }
  if (error instanceof ImportAdmissionError) {
    return agentErrorResponse(
      error.message,
      429,
      { code: error.code },
      { "retry-after": String(error.retryAfterSeconds) },
    );
  }
  throw error;
}
