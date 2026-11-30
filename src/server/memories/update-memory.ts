import type { ResolvedTraumaConfig } from "../config";
import type { MemoryBackupQueue } from "../backup";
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
  MemoryContentStoreError,
  readMemoryContent,
  writeMemoryContent,
  type MemoryContentFrontmatter,
} from "../store/memory-content";
import { markdownToSearchText, upsertMemorySearchDocument } from "../search";
import { withMemoryOperationMutationLease } from "./operation-coordination";
import { countMarkdownWords } from "./word-count";
import {
  MarkdownMemoryValidationError,
  normalizeReportUrl,
} from "./create-markdown-memory";
import {
  normalizeDistinctTaxonomyNames,
  reconcileMemoryCategories,
  reconcileMemoryTags,
  validateCandidateTagNames,
} from "./reconcile-taxonomy";

export interface MemoryMarkdownEdit {
  oldText: string;
  newText: string;
  replaceAll?: boolean;
}

export interface UpdateMemoryInput {
  config: ResolvedTraumaConfig;
  db: TraumaDatabase;
  backupQueue: MemoryBackupQueue;
  memoryId: string;
  title?: string;
  description?: string | null;
  url?: string;
  markdown?: string;
  edits?: readonly MemoryMarkdownEdit[];
  triageState?: MemoryTriageState;
  todayCap?: number | null;
  read?: boolean;
  tags?: readonly string[];
  addTags?: readonly string[];
  removeTags?: readonly string[];
  categories?: readonly string[];
  addCategories?: readonly string[];
  removeCategories?: readonly string[];
  now?: () => Date;
}

export interface UpdateMemoryResult {
  memory: Memory;
  markdown: string;
  wordCount: number;
  changedFields: string[];
  tags: Array<{ id: string; name: string }>;
  categories: Array<{ id: string; name: string }>;
}

export function applyMarkdownEdits(
  source: string,
  edits: readonly MemoryMarkdownEdit[],
): string {
  if (edits.length === 0) {
    throw new MarkdownMemoryValidationError("edits must contain at least one edit");
  }

  let current = source;
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index]!;
    if (typeof edit.oldText !== "string" || edit.oldText.length === 0) {
      throw new MarkdownMemoryValidationError(
        `edits[${index}].oldText must be a non-empty string`,
      );
    }
    if (typeof edit.newText !== "string") {
      throw new MarkdownMemoryValidationError(
        `edits[${index}].newText must be a string`,
      );
    }

    const firstIndex = current.indexOf(edit.oldText);
    if (firstIndex === -1) {
      throw new MarkdownMemoryValidationError(
        `edits[${index}].oldText was not found in memory markdown`,
        409,
        "edit_not_found",
      );
    }

    if (edit.replaceAll === true) {
      current = current.split(edit.oldText).join(edit.newText);
      continue;
    }

    const secondIndex = current.indexOf(
      edit.oldText,
      firstIndex + edit.oldText.length,
    );
    if (secondIndex !== -1) {
      throw new MarkdownMemoryValidationError(
        `edits[${index}].oldText matched multiple locations; provide more context or set replaceAll=true`,
        409,
        "edit_ambiguous",
      );
    }

    current =
      current.slice(0, firstIndex) +
      edit.newText +
      current.slice(firstIndex + edit.oldText.length);
  }

  return current;
}

export async function updateMemory(
  input: UpdateMemoryInput,
): Promise<UpdateMemoryResult> {
  const memoryId = input.memoryId.trim();
  if (memoryId.length === 0) {
    throw new MarkdownMemoryValidationError("memoryId must be a non-empty string");
  }
  if (input.markdown !== undefined && input.edits !== undefined) {
    throw new MarkdownMemoryValidationError(
      "markdown and edits cannot both be provided in the same update",
    );
  }
  if (
    input.tags !== undefined &&
    (input.addTags !== undefined || input.removeTags !== undefined)
  ) {
    throw new MarkdownMemoryValidationError(
      "tags cannot be combined with addTags or removeTags",
    );
  }
  if (
    input.categories !== undefined &&
    (input.addCategories !== undefined || input.removeCategories !== undefined)
  ) {
    throw new MarkdownMemoryValidationError(
      "categories cannot be combined with addCategories or removeCategories",
    );
  }
  if (input.title !== undefined && input.title.trim().length === 0) {
    throw new MarkdownMemoryValidationError("title must be a non-empty string");
  }
  if (input.url !== undefined) {
    normalizeReportUrl(input.url, memoryId);
  }
  if (input.triageState !== undefined && !isMemoryTriageState(input.triageState)) {
    throw new MarkdownMemoryValidationError(
      "triageState must be one of: shelf, today, library, archive",
    );
  }

  const repositories = createRepositories(input.db);
  await validateCandidateTagNames(
    repositories,
    normalizeDistinctTaxonomyNames(input.tags ?? input.addTags),
  );

  await assertBackupEnvironmentReady({
    config: input.config,
    db: input.db,
  });

  const now = (input.now ?? (() => new Date()))();

  const mutationResult = await withMemoryOperationMutationLease(
    input.config.storePath,
    async () => {
      const existing = await repositories.memories.findById(memoryId);
      const aggregate = await repositories.memories.findReaderAggregateById(memoryId);
      if (existing === undefined || aggregate === undefined) {
        throw new MarkdownMemoryValidationError("memory was not found", 404, "not_found");
      }

      let previousContent: { frontmatter: MemoryContentFrontmatter; markdown: string } | null =
        null;
      try {
        const readResult = await readMemoryContent({
          config: { storePath: input.config.storePath },
          memoryId,
        });
        previousContent = {
          frontmatter: readResult.frontmatter,
          markdown: readResult.markdown,
        };
      } catch (error) {
        if (
          error instanceof MemoryContentStoreError &&
          error.code === "missing_content" &&
          input.markdown !== undefined
        ) {
          previousContent = null;
        } else {
          throw error;
        }
      }

      const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
      const nextUrl =
        input.url !== undefined ? normalizeReportUrl(input.url, memoryId) : existing.url;
      const nextDescription =
        input.description === undefined
          ? existing.description
          : input.description === null || input.description.trim().length === 0
            ? null
            : input.description.trim();
      const nextRead = input.read !== undefined ? input.read : existing.read;

      let nextMarkdown: string;
      let markdownChanged = false;
      if (input.markdown !== undefined) {
        nextMarkdown = input.markdown;
        markdownChanged = previousContent === null || previousContent.markdown !== nextMarkdown;
      } else if (input.edits !== undefined) {
        if (previousContent === null) {
          throw new MarkdownMemoryValidationError(
            "CONTENT.md is missing for this memory; provide full markdown instead of edits",
            404,
            "content_missing",
          );
        }
        nextMarkdown = applyMarkdownEdits(previousContent.markdown, input.edits);
        markdownChanged = nextMarkdown !== previousContent.markdown;
      } else {
        if (previousContent === null) {
          throw new MarkdownMemoryValidationError(
            "CONTENT.md is missing for this memory",
            404,
            "content_missing",
          );
        }
        nextMarkdown = previousContent.markdown;
      }

      const nextFrontmatter: MemoryContentFrontmatter = {
        id: memoryId,
        url: nextUrl,
        title: nextTitle,
        capturedAt: previousContent?.frontmatter.capturedAt ?? existing.createdAt.toISOString(),
        extractionStatus:
          markdownChanged || previousContent === null
            ? "success"
            : previousContent.frontmatter.extractionStatus,
      };
      const frontmatterChanged =
        previousContent === null ||
        previousContent.frontmatter.title !== nextFrontmatter.title ||
        previousContent.frontmatter.url !== nextFrontmatter.url ||
        previousContent.frontmatter.extractionStatus !== nextFrontmatter.extractionStatus;
      const contentFileChanged = markdownChanged || frontmatterChanged;

      const changedFields: string[] = [];
      if (nextTitle !== existing.title) changedFields.push("title");
      if (nextDescription !== existing.description) changedFields.push("description");
      if (nextUrl !== existing.url) changedFields.push("url");
      if (markdownChanged) changedFields.push("markdown");
      if (nextRead !== existing.read) changedFields.push("read");

      if (input.triageState !== undefined && input.triageState !== existing.triageState) {
        const triageCheck = await repositories.memories.setTriageState({
          memoryId,
          triageState: input.triageState,
          todayCap: input.todayCap,
          now,
        });
        if (triageCheck.status === "today_cap_reached") {
          throw new MarkdownMemoryValidationError(
            "Today is full. Finish or return one first.",
            409,
            "today_cap_reached",
          );
        }
        if (triageCheck.status === "not_found") {
          throw new MarkdownMemoryValidationError("memory was not found", 404, "not_found");
        }
        if (triageCheck.changed) {
          changedFields.push("triageState");
        }
      }

      const nextWordCount = countMarkdownWords(nextMarkdown);
      let writtenRelativePath: string | null = null;
      if (contentFileChanged) {
        const written = await writeMemoryContent({
          config: { storePath: input.config.storePath },
          memoryId,
          overwrite: true,
          frontmatter: nextFrontmatter,
          markdown: nextMarkdown,
        });
        writtenRelativePath = written.relativePath;
      }

      let updatedMemory: Memory | undefined;
      try {
        updatedMemory = await repositories.memories.updateContentAndMetadata({
          memoryId,
          title: nextTitle,
          description: nextDescription,
          url: nextUrl,
          extractionStatus: nextFrontmatter.extractionStatus,
          extractionError:
            nextFrontmatter.extractionStatus === "success" ? null : existing.extractionError,
          wordCount: nextWordCount,
          read: nextRead,
          updatedAt: now,
        });
        if (updatedMemory === undefined) {
          throw new MarkdownMemoryValidationError("memory was not found", 404, "not_found");
        }
      } catch (error) {
        if (contentFileChanged && previousContent !== null) {
          await writeMemoryContent({
            config: { storePath: input.config.storePath },
            memoryId,
            overwrite: true,
            frontmatter: previousContent.frontmatter,
            markdown: previousContent.markdown,
          }).catch(() => undefined);
        }
        throw error;
      }

      if (
        markdownChanged ||
        nextTitle !== existing.title ||
        nextUrl !== existing.url ||
        nextDescription !== existing.description
      ) {
        upsertMemorySearchDocument(input.db, {
          memoryId,
          title: updatedMemory.title,
          url: updatedMemory.url,
          description: updatedMemory.description,
          bodyText: markdownToSearchText(nextMarkdown),
        });
      }

      const tagsChanged = await reconcileMemoryTags({
        repositories,
        memoryId,
        currentTags: aggregate.memoryTags.map((entry) => entry.tag),
        tags: input.tags,
        addTags: input.addTags,
        removeTags: input.removeTags,
        now,
      });
      if (tagsChanged) {
        changedFields.push("tags");
      }

      const categoriesChanged = await reconcileMemoryCategories({
        repositories,
        memoryId,
        currentCategories: aggregate.memoryCategories.map((entry) => entry.category),
        categories: input.categories,
        addCategories: input.addCategories,
        removeCategories: input.removeCategories,
        now,
      });
      if (categoriesChanged) {
        changedFields.push("categories");
      }

      const refreshedAggregate =
        await repositories.memories.findReaderAggregateById(memoryId);

      return {
        memory: updatedMemory,
        markdown: nextMarkdown,
        wordCount: nextWordCount,
        changedFields,
        writtenRelativePath,
        tags:
          refreshedAggregate?.memoryTags.map((entry) => ({
            id: entry.tag.id,
            name: entry.tag.name,
          })) ?? [],
        categories:
          refreshedAggregate?.memoryCategories.map((entry) => ({
            id: entry.category.id,
            name: entry.category.name,
          })) ?? [],
      };
    },
  );

  let finalMemory = mutationResult.memory;
  if (mutationResult.writtenRelativePath !== null && input.config.backup.git.enabled) {
    try {
      const queued = await input.backupQueue.enqueue({
        memoryId,
        contentPaths: [mutationResult.writtenRelativePath],
        reason: "memory_update",
      });
      const backupUpdate = await repositories.memories.updateBackupStatus({
        id: memoryId,
        backupStatus: queued.backupStatus,
        lastBackupAt: null,
        lastBackupError: null,
        updatedAt: now,
      });
      finalMemory = { ...finalMemory, ...backupUpdate };
    } catch (error) {
      try {
        const backupUpdate = await repositories.memories.updateBackupStatus({
          id: memoryId,
          backupStatus: "failed",
          lastBackupAt: null,
          lastBackupError: redactOperationalError(
            error instanceof Error ? error.message : String(error),
          ),
          updatedAt: now,
        });
        finalMemory = { ...finalMemory, ...backupUpdate };
      } catch {
        // Keep updated memory even if backup status recording fails.
      }
    }
  }

  return {
    memory: finalMemory,
    markdown: mutationResult.markdown,
    wordCount: mutationResult.wordCount,
    changedFields: mutationResult.changedFields,
    tags: mutationResult.tags,
    categories: mutationResult.categories,
  };
}
