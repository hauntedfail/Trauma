import { getLengthBucket } from "../../components/memories/browse-data";
import { getMemoryBackupQueue, type MemoryBackupQueue } from "../backup";
import { BackupEnvironmentFailsafeError } from "../backup/environment";
import {
  loadRuntimeTraumaConfig,
  type ResolvedTraumaConfig,
} from "../config";
import { initializeDatabase } from "../db";
import { MEMORY_TRIAGE_STATES } from "../db/repositories";
import { validateImportUrl } from "../importer";
import { createRuntimeMemoryImporter } from "../importer/runtime";
import { addMemory } from "../memories/add-memory";
import {
  createMarkdownMemory,
  MarkdownMemoryValidationError,
} from "../memories/create-markdown-memory";
import { deleteMemory } from "../memories/delete-memory";
import { listAgentMemories } from "../memories/list-memories";
import { updateMemory } from "../memories/update-memory";
import { loadReaderMemory } from "../reader/page-data";
import {
  MemoryContentStoreError,
  readMemoryContent,
  readResolvedMemoryContent,
} from "../store/memory-content";
import {
  isSupportedLanguageCode,
  type SupportedLanguageCode,
} from "../translation/languages";
import { resolveTranslatedMemoryContentPath } from "../translation/paths";
import {
  extractDomain,
  isRecord,
  toAgentActiveMemorySummary,
  toAgentContextItem,
} from "../agent-api/helpers";
import {
  optionalBoolean,
  optionalNullableNonNegativeInt,
  optionalNullableString,
  optionalString,
  optionalStringArray,
  optionalTriageState,
  parseBoundedInt,
  parseMarkdownEditsArg,
  requireNonEmptyString,
} from "./parsers";
import {
  mcpToolTextResult,
  type McpToolCallResult,
} from "./protocol";

export interface TraumaMcpDispatchDependencies {
  config?: ResolvedTraumaConfig;
  backupQueue?: MemoryBackupQueue;
  now?: () => Date;
  publicBaseUrl?: string;
}

export async function dispatchTraumaMcpTool(
  toolName: string,
  rawArgs: unknown,
  deps: TraumaMcpDispatchDependencies = {},
): Promise<McpToolCallResult> {
  const args = rawArgs === undefined ? {} : rawArgs;
  if (!isRecord(args)) {
    return mcpToolTextResult({ error: "tool arguments must be an object" }, true);
  }

  let config: ResolvedTraumaConfig;
  try {
    config = deps.config ?? loadRuntimeTraumaConfig();
  } catch (error) {
    return mcpToolTextResult(
      { error: error instanceof Error ? error.message : "failed to load Trauma config" },
      true,
    );
  }

  try {
    switch (toolName) {
      case "trauma_get_context":
        return await handleGetContext(config, args);
      case "trauma_list_memories":
        return await handleListMemories(config, args);
      case "trauma_get_memory":
        return await handleGetMemory(config, args);
      case "trauma_publish_report":
        return await handlePublishReport(config, args, deps);
      case "trauma_edit_memory":
        return await handleEditMemory(config, args, deps);
      case "trauma_import_url":
        return await handleImportUrl(config, args, deps);
      case "trauma_set_triage":
        return await handleSetTriage(config, args, deps);
      case "trauma_delete_memory":
        return await handleDeleteMemory(config, args, deps);
      case "trauma_list_taxonomy":
        return await handleListTaxonomy(config);
      default:
        return mcpToolTextResult({ error: `unknown tool: ${toolName}` }, true);
    }
  } catch (error) {
    if (error instanceof MarkdownMemoryValidationError) {
      return mcpToolTextResult(
        {
          error: error.message,
          ...(error.code === undefined ? {} : { code: error.code }),
        },
        true,
      );
    }
    if (error instanceof MemoryContentStoreError) {
      return mcpToolTextResult({ error: error.message, code: error.code }, true);
    }
    if (error instanceof BackupEnvironmentFailsafeError) {
      return mcpToolTextResult(
        { error: error.message, code: "backup_failsafe" },
        true,
      );
    }
    return mcpToolTextResult(
      { error: error instanceof Error ? error.message : String(error) },
      true,
    );
  }
}

async function handleGetContext(
  config: ResolvedTraumaConfig,
  args: Record<string, unknown>,
): Promise<McpToolCallResult> {
  const todayLimit = parseBoundedInt(args.today_limit, 50, 1, 100, "today_limit");
  const shelfLimit = parseBoundedInt(args.shelf_limit, 50, 1, 100, "shelf_limit");
  const connection = initializeDatabase(config);
  try {
    const [todayPage, shelfPage, recentOpenedPage] = await Promise.all([
      connection.repositories.memories.listForBrowsePage({
        lane: "today",
        categoryId: "",
        tagId: "",
        flashbackId: "",
        readState: "all",
        searchFields: [],
        searchTerms: [],
        cursor: null,
        limit: todayLimit,
      }),
      connection.repositories.memories.listForBrowsePage({
        lane: "shelf",
        categoryId: "",
        tagId: "",
        flashbackId: "",
        readState: "all",
        searchFields: [],
        searchTerms: [],
        cursor: null,
        limit: shelfLimit,
      }),
      connection.repositories.memories.listForBrowsePage({
        sort: "last_opened",
        categoryId: "",
        tagId: "",
        flashbackId: "",
        readState: "all",
        searchFields: [],
        searchTerms: [],
        cursor: null,
        limit: 10,
      }),
    ]);

    const activeRow = recentOpenedPage.rows.find(
      (row) => row.triageState !== "archive" && row.lastOpenedAt !== null,
    );

    return mcpToolTextResult({
      today: todayPage.rows.map(toAgentContextItem),
      shelf: shelfPage.rows.map(toAgentContextItem),
      activeMemory:
        activeRow === undefined ? null : toAgentActiveMemorySummary(activeRow),
    });
  } finally {
    connection.close();
  }
}

async function handleListMemories(
  config: ResolvedTraumaConfig,
  args: Record<string, unknown>,
): Promise<McpToolCallResult> {
  const q = optionalString(args.q, "q");
  const tag = optionalString(args.tag, "tag");
  const category = optionalString(args.category, "category");
  const triageState = optionalTriageState(args.triage_state);
  const limit = parseBoundedInt(args.limit, 20, 1, 100, "limit");
  const rawRead = optionalString(args.read, "read")?.trim().toLowerCase() ?? "all";
  if (rawRead !== "all" && rawRead !== "read" && rawRead !== "unread") {
    throw new MarkdownMemoryValidationError("read must be all, read, or unread");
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
      readState: rawRead,
      limit,
    });
    return mcpToolTextResult(result);
  } finally {
    connection.close();
  }
}

async function handleGetMemory(
  config: ResolvedTraumaConfig,
  args: Record<string, unknown>,
): Promise<McpToolCallResult> {
  const memoryId = requireNonEmptyString(args.memory_id, "memory_id");
  let langCode: SupportedLanguageCode | undefined;
  if (typeof args.lang === "string" && args.lang.trim() !== "") {
    if (!isSupportedLanguageCode(args.lang.trim())) {
      throw new MarkdownMemoryValidationError(
        "lang must be a supported translation language",
      );
    }
    langCode = args.lang.trim() as SupportedLanguageCode;
  }

  const result = await loadReaderMemory(memoryId, {
    config,
    ...(langCode === undefined ? {} : { langCode }),
  });
  if (result.status !== "ready") {
    throw new MarkdownMemoryValidationError(
      result.status === "not_found" ? "memory was not found" : result.message,
      result.status === "not_found" ? 404 : 400,
      result.status,
    );
  }

  const markdown =
    langCode === undefined
      ? (await readMemoryContent({ config, memoryId })).markdown
      : (
          await readResolvedMemoryContent(
            resolveTranslatedMemoryContentPath({ config, langCode, memoryId }),
          )
        ).markdown;

  const { memory, content, rendered } = result;
  return mcpToolTextResult({
    id: memory.id,
    url: memory.url,
    domain: extractDomain(memory.url),
    title: memory.title,
    description: memory.description,
    extractionStatus: memory.extractionStatus,
    read: memory.read,
    triageState: memory.triageState ?? "shelf",
    wordCount: memory.wordCount ?? null,
    lengthBucket: getLengthBucket(memory.wordCount),
    createdAt: memory.createdAt.toISOString(),
    updatedAt: memory.updatedAt.toISOString(),
    tags: memory.tags.map((entry) => entry.name),
    categories: memory.categories.map((entry) => entry.name),
    variants: content.variants,
    toc: rendered.toc,
    markdown,
    flashbacks: memory.flashbacks,
    moments: memory.moments,
  });
}

async function handlePublishReport(
  config: ResolvedTraumaConfig,
  args: Record<string, unknown>,
  deps: TraumaMcpDispatchDependencies,
): Promise<McpToolCallResult> {
  const title = requireNonEmptyString(args.title, "title");
  const markdown = requireNonEmptyString(args.markdown, "markdown");
  const url = optionalString(args.url, "url");
  const description = optionalNullableString(args.description, "description");
  const triageState = optionalTriageState(args.triage_state);
  const read = optionalBoolean(args.read, "read");
  const tags = optionalStringArray(args.tags, "tags");
  const categories = optionalStringArray(args.categories, "categories");

  const connection = initializeDatabase(config);
  const backupQueue = deps.backupQueue ?? getMemoryBackupQueue(config);
  try {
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
    const publicPath = `/memories/${created.memory.id}`;
    return mcpToolTextResult({
      id: created.memory.id,
      title: created.memory.title,
      url: created.memory.url,
      traumaPath: publicPath,
      ...(deps.publicBaseUrl === undefined
        ? {}
        : { traumaUrl: `${deps.publicBaseUrl.replace(/\/$/, "")}${publicPath}` }),
      triageState: created.memory.triageState,
      read: created.memory.read,
      wordCount: created.memory.wordCount,
      backupStatus: created.memory.backupStatus,
      tags: created.tags.map((entry) => entry.name),
      categories: created.categories.map((entry) => entry.name),
      createdAt: created.memory.createdAt.toISOString(),
    });
  } finally {
    connection.close();
  }
}

async function handleEditMemory(
  config: ResolvedTraumaConfig,
  args: Record<string, unknown>,
  deps: TraumaMcpDispatchDependencies,
): Promise<McpToolCallResult> {
  const memoryId = requireNonEmptyString(args.memory_id, "memory_id");
  const title = optionalString(args.title, "title");
  const description = optionalNullableString(args.description, "description");
  const url = optionalString(args.url, "url");
  const markdown = optionalString(args.markdown, "markdown");
  const edits = parseMarkdownEditsArg(args.edits);
  const triageState = optionalTriageState(args.triage_state);
  const todayCap = optionalNullableNonNegativeInt(args.today_cap, "today_cap");
  const read = optionalBoolean(args.read, "read");
  const tags = optionalStringArray(args.tags, "tags");
  const addTags = optionalStringArray(args.add_tags, "add_tags");
  const removeTags = optionalStringArray(args.remove_tags, "remove_tags");
  const categories = optionalStringArray(args.categories, "categories");
  const addCategories = optionalStringArray(args.add_categories, "add_categories");
  const removeCategories = optionalStringArray(
    args.remove_categories,
    "remove_categories",
  );

  const connection = initializeDatabase(config);
  const backupQueue = deps.backupQueue ?? getMemoryBackupQueue(config);
  try {
    const updated = await updateMemory({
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
    const publicPath = `/memories/${updated.memory.id}`;
    return mcpToolTextResult({
      id: updated.memory.id,
      title: updated.memory.title,
      url: updated.memory.url,
      traumaPath: publicPath,
      ...(deps.publicBaseUrl === undefined
        ? {}
        : { traumaUrl: `${deps.publicBaseUrl.replace(/\/$/, "")}${publicPath}` }),
      triageState: updated.memory.triageState,
      read: updated.memory.read,
      wordCount: updated.wordCount,
      backupStatus: updated.memory.backupStatus,
      changedFields: updated.changedFields,
      tags: updated.tags.map((entry) => entry.name),
      categories: updated.categories.map((entry) => entry.name),
      updatedAt: updated.memory.updatedAt.toISOString(),
    });
  } finally {
    connection.close();
  }
}

async function handleImportUrl(
  config: ResolvedTraumaConfig,
  args: Record<string, unknown>,
  deps: TraumaMcpDispatchDependencies,
): Promise<McpToolCallResult> {
  const rawUrl = requireNonEmptyString(args.url, "url");
  const validatedUrl = await validateImportUrl(rawUrl);
  const connection = initializeDatabase(config);
  const backupQueue = deps.backupQueue ?? getMemoryBackupQueue(config);
  try {
    const memory = await addMemory({
      url: validatedUrl,
      config,
      db: connection.db,
      backupQueue,
      importer: createRuntimeMemoryImporter(),
      ...(deps.now === undefined ? {} : { now: deps.now }),
    });
    return mcpToolTextResult({
      id: memory.id,
      title: memory.title,
      url: memory.url,
      extractionStatus: memory.extractionStatus,
      triageState: memory.triageState,
      wordCount: memory.wordCount,
      backupStatus: memory.backupStatus,
    });
  } finally {
    connection.close();
  }
}

async function handleSetTriage(
  config: ResolvedTraumaConfig,
  args: Record<string, unknown>,
  deps: TraumaMcpDispatchDependencies,
): Promise<McpToolCallResult> {
  const memoryId = requireNonEmptyString(args.memory_id, "memory_id");
  const triageState = optionalTriageState(args.triage_state);
  if (triageState === undefined) {
    throw new MarkdownMemoryValidationError(
      `triage_state must be one of: ${MEMORY_TRIAGE_STATES.join(", ")}`,
    );
  }
  const todayCap = optionalNullableNonNegativeInt(args.today_cap, "today_cap");
  const connection = initializeDatabase(config);
  try {
    const result = await connection.repositories.memories.setTriageState({
      memoryId,
      triageState,
      todayCap,
      now: deps.now?.() ?? new Date(),
    });
    if (result.status === "not_found") {
      throw new MarkdownMemoryValidationError("memory was not found", 404, "not_found");
    }
    if (result.status === "today_cap_reached") {
      throw new MarkdownMemoryValidationError(
        "Today is full. Finish or return one first.",
        409,
        "today_cap_reached",
      );
    }
    return mcpToolTextResult({
      memoryId: result.memory.id,
      triageState: result.memory.triageState,
      triageChangedAt: result.memory.triageChangedAt.toISOString(),
      changed: result.changed,
    });
  } finally {
    connection.close();
  }
}

async function handleDeleteMemory(
  config: ResolvedTraumaConfig,
  args: Record<string, unknown>,
  deps: TraumaMcpDispatchDependencies,
): Promise<McpToolCallResult> {
  const memoryId = requireNonEmptyString(args.memory_id, "memory_id");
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
      throw new MarkdownMemoryValidationError("memory was not found", 404, "not_found");
    }
    if (result.status === "failed") {
      throw new MarkdownMemoryValidationError(
        "failed to delete memory",
        409,
        "delete_failed",
      );
    }
    return mcpToolTextResult({ deleted: true, memoryId });
  } finally {
    connection.close();
  }
}

async function handleListTaxonomy(
  config: ResolvedTraumaConfig,
): Promise<McpToolCallResult> {
  const connection = initializeDatabase(config);
  try {
    const [tags, categories] = await Promise.all([
      connection.repositories.taxonomy.listTagsForBrowse(),
      connection.repositories.taxonomy.listCategoriesForBrowse(),
    ]);
    return mcpToolTextResult({ tags, categories });
  } finally {
    connection.close();
  }
}
