import type { ResolvedTraumaConfig } from "../config";
import {
  runSerializedGitBackupJob,
  type MemoryBackupQueue,
} from "../backup";
import {
  assertBackupEnvironmentReady,
  redactOperationalError,
} from "../backup/environment";
import type { TraumaDatabase } from "../db";
import {
  createRepositories,
  isMemoryTriageState,
  type Memory,
  type MemoryTriageState,
} from "../db/repositories";
import {
  deleteMemoryContent,
  MemoryContentStoreError,
  resolveMemoryContentPath,
  writeMemoryContent,
} from "../store/memory-content";
import { markdownToSearchText, upsertMemorySearchDocument } from "../search";
import { generateTaxonomyId } from "../taxonomy/id";
import {
  normalizeTaxonomyName,
  validateTagName,
} from "../../taxonomy/name-policy";
import { assertMemoryId, generateMemoryId } from "./id";
import { withMemoryOperationMutationLease } from "./operation-coordination";
import {
  clearMemoryOperationJournal,
  persistMemoryCreationJournal,
  recoverInterruptedMemoryOperations,
} from "./operation-journal";
import { countMarkdownWords } from "./word-count";

export interface CreateMarkdownMemoryInput {
  config: ResolvedTraumaConfig;
  db: TraumaDatabase;
  backupQueue: MemoryBackupQueue;
  title: string;
  markdown: string;
  url?: string;
  description?: string | null;
  triageState?: MemoryTriageState;
  todayCap?: number | null;
  read?: boolean;
  tags?: readonly string[];
  categories?: readonly string[];
  generateId?: () => string;
  now?: () => Date;
}

export interface CreateMarkdownMemoryResult {
  memory: Memory;
  markdown: string;
  tags: Array<{ id: string; name: string }>;
  categories: Array<{ id: string; name: string }>;
}

export class MarkdownMemoryValidationError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 404 | 409 = 400,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "MarkdownMemoryValidationError";
  }
}

export function normalizeReportUrl(rawUrl: string | undefined, memoryId: string): string {
  if (rawUrl === undefined || rawUrl.trim() === "") {
    return `https://trauma.local/reports/${memoryId}`;
  }
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new MarkdownMemoryValidationError("url must be a valid absolute http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new MarkdownMemoryValidationError("url must use http or https protocol");
  }
  return parsed.toString();
}

export async function createMarkdownMemory(
  input: CreateMarkdownMemoryInput,
): Promise<CreateMarkdownMemoryResult> {
  const title = input.title.trim();
  if (title.length === 0) {
    throw new MarkdownMemoryValidationError("title must be a non-empty string");
  }
  if (typeof input.markdown !== "string" || input.markdown.trim().length === 0) {
    throw new MarkdownMemoryValidationError("markdown must be a non-empty string");
  }
  const triageState: MemoryTriageState = input.triageState ?? "shelf";
  if (!isMemoryTriageState(triageState)) {
    throw new MarkdownMemoryValidationError(
      "triageState must be one of: shelf, today, library, archive",
    );
  }

  const id = (input.generateId ?? generateMemoryId)();
  assertMemoryId(id);
  const url = normalizeReportUrl(input.url, id);
  const description = normalizeOptionalDescription(input.description);
  const read = input.read ?? false;
  const normalizedTags = normalizeDistinctNames(input.tags);
  const normalizedCategories = normalizeDistinctNames(input.categories);
  const repositories = createRepositories(input.db);

  for (const tagName of normalizedTags) {
    const existing = await repositories.taxonomy.findTagByName(tagName);
    if (existing === undefined) {
      const validation = validateTagName(tagName);
      if (!validation.ok) {
        throw new MarkdownMemoryValidationError(validation.error);
      }
    }
  }

  await recoverInterruptedMemoryOperations({
    completeMissingDeletionBackup: async (deletion) => {
      await assertBackupEnvironmentReady({
        config: input.config,
        db: input.db,
      });
      await runSerializedGitBackupJob({
        config: input.config,
        job: { ...deletion, reason: "memory_deletion" },
      });
    },
    config: input.config,
    memories: repositories.memories,
  });

  await assertBackupEnvironmentReady({
    config: input.config,
    db: input.db,
  });

  if (
    triageState === "today" &&
    typeof input.todayCap === "number" &&
    Number.isFinite(input.todayCap) &&
    input.todayCap >= 0
  ) {
    const todayPage = await repositories.memories.listForBrowsePage({
      lane: "today",
      categoryId: "",
      tagId: "",
      flashbackId: "",
      readState: "all",
      searchFields: [],
      searchTerms: [],
      cursor: null,
      limit: input.todayCap + 1,
    });
    if (todayPage.rows.length >= input.todayCap) {
      throw new MarkdownMemoryValidationError(
        "Today is full. Finish or return one first.",
        409,
        "today_cap_reached",
      );
    }
  }

  const capturedAt = (input.now ?? (() => new Date()))();
  const wordCount = countMarkdownWords(input.markdown);
  const initialBackupStatus = input.config.backup.git.enabled ? "pending" : "disabled";
  const contentPath = resolveMemoryContentPath(
    { storePath: input.config.storePath },
    id,
  );
  const creationJournal = {
    version: 1,
    kind: "memory_creation",
    memory: {
      id,
      url,
      title,
      description,
      faviconUrl: null,
      contentPath: contentPath.relativePath,
      extractionStatus: "success" as const,
      extractionError: null,
      read: false as const,
      backupStatus: initialBackupStatus,
      createdAt: capturedAt.toISOString(),
      updatedAt: capturedAt.toISOString(),
    },
  } as const;

  const { memory, written, tags, categories } = await withMemoryOperationMutationLease(
    input.config.storePath,
    async () => {
      await persistMemoryCreationJournal({
        config: input.config,
        journal: creationJournal,
      });

      let createdMemory: Memory;
      let writtenContent: Awaited<ReturnType<typeof writeMemoryContent>>;
      let contentWritten = false;
      try {
        writtenContent = await writeMemoryContent({
          config: { storePath: input.config.storePath },
          memoryId: id,
          overwrite: false,
          frontmatter: {
            id,
            url,
            title,
            capturedAt: capturedAt.toISOString(),
            extractionStatus: "success",
          },
          markdown: input.markdown,
        });
        contentWritten = true;
        createdMemory = await repositories.memories.create({
          ...creationJournal.memory,
          read,
          triageState,
          triageChangedAt: capturedAt,
          lastPosition: null,
          lastOpenedAt: null,
          wordCount,
          createdAt: capturedAt,
          updatedAt: capturedAt,
          lastBackupAt: null,
          lastBackupError: null,
        });
      } catch (error) {
        try {
          if (
            contentWritten ||
            (error instanceof MemoryContentStoreError &&
              error.code === "content_cleanup_failed")
          ) {
            await deleteMemoryContent({
              config: { storePath: input.config.storePath },
              memoryId: id,
            });
          }
          await clearMemoryOperationJournal({
            config: input.config,
            memoryId: id,
          });
        } catch {
          // Retain journal for startup recovery if cleanup fails.
        }
        throw error;
      }

      await clearMemoryOperationJournal({
        config: input.config,
        memoryId: id,
      }).catch(() => undefined);

      upsertMemorySearchDocument(input.db, {
        memoryId: createdMemory.id,
        title: createdMemory.title,
        url: createdMemory.url,
        description: createdMemory.description,
        bodyText: markdownToSearchText(input.markdown),
      });

      const attachedTags: Array<{ id: string; name: string }> = [];
      for (const tagName of normalizedTags) {
        const tag = await repositories.taxonomy.createAndAttachTagToMemory({
          id: generateTaxonomyId(),
          memoryId: createdMemory.id,
          name: tagName,
          now: capturedAt,
        });
        attachedTags.push({ id: tag.id, name: tag.name });
      }

      const attachedCategories: Array<{ id: string; name: string }> = [];
      for (const categoryName of normalizedCategories) {
        const category = await repositories.taxonomy.createAndAttachCategoryToMemory({
          id: generateTaxonomyId(),
          memoryId: createdMemory.id,
          name: categoryName,
          now: capturedAt,
        });
        attachedCategories.push({ id: category.id, name: category.name });
      }

      return {
        memory: createdMemory,
        written: writtenContent,
        tags: attachedTags,
        categories: attachedCategories,
      };
    },
  );

  let finalMemory = memory;
  if (input.config.backup.git.enabled) {
    try {
      const queued = await input.backupQueue.enqueue({
        memoryId: id,
        contentPaths: [written.relativePath],
        reason: "memory_creation",
      });
      const backupUpdate = await repositories.memories.updateBackupStatus({
        id,
        backupStatus: queued.backupStatus,
        lastBackupAt: null,
        lastBackupError: null,
        updatedAt: capturedAt,
      });
      finalMemory = { ...memory, ...backupUpdate };
    } catch (error) {
      try {
        const backupUpdate = await repositories.memories.updateBackupStatus({
          id,
          backupStatus: "failed",
          lastBackupAt: null,
          lastBackupError: redactOperationalError(
            error instanceof Error ? error.message : String(error),
          ),
          updatedAt: capturedAt,
        });
        finalMemory = { ...memory, ...backupUpdate };
      } catch {
        // Keep created memory even if backup status recording fails.
      }
    }
  }

  return {
    memory: finalMemory,
    markdown: input.markdown,
    tags,
    categories,
  };
}

function normalizeOptionalDescription(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeDistinctNames(names: readonly string[] | undefined): string[] {
  if (names === undefined) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of names) {
    const normalized = normalizeTaxonomyName(raw);
    if (normalized.length === 0) {
      continue;
    }
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(normalized);
    }
  }
  return result;
}
