import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

import {
  sourceFlashbackVariant,
  toFlashbackVariantColumns,
  type FlashbackVariant,
} from "../flashbacks/variant";
import type { ExtractionStatus } from "../memory-status";
import {
  DEFAULT_TRANSLATION_TARGET_LANGUAGE,
  type SupportedLanguageCode,
} from "../../settings/languages";
import { validateTagName } from "../../taxonomy/name-policy";
import { normalizeBrowseLimit } from "../browse/limits";
import { containsCjkCharacters, sanitizeFtsQuery } from "../search/fts";
import {
  TRANSLATION_CHUNK_STATUSES,
  type TranslationChunkStatus,
  type CodexReasoningEffort,
  type TranslationJobStatus,
  type TranslationPersistedError,
  type TranslationProjectionSpan,
  type TranslationUnavailableReason,
  type TranslationValidationDiagnostic,
} from "../translation/types";
import * as schema from "./schema";

export {
  MEMORY_TRIAGE_STATES,
  type MemoryLastPosition,
  type MemoryTriageState,
} from "./schema";

export type BrowseLane = "today" | "shelf" | "library";
export type BrowseSort = "recent" | "last_opened";
export type ShelfExpiryAction = "mark" | "soft-archive";

export type SetTriageStateResult =
  | { status: "updated"; memory: Memory; changed: boolean }
  | { status: "not_found" }
  | { status: "today_cap_reached"; todayCount: number; todayCap: number };

const TRIAGE_STATE_SET = new Set<string>(schema.MEMORY_TRIAGE_STATES);

export function isMemoryTriageState(value: unknown): value is schema.MemoryTriageState {
  return typeof value === "string" && TRIAGE_STATE_SET.has(value);
}

export function validateMemoryLastPosition(
  value: unknown,
): { ok: true; position: schema.MemoryLastPosition } | { ok: false; error: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "lastPosition must be an object" };
  }

  const record = value as Record<string, unknown>;
  const expectedKeys = [
    "variant",
    "headingId",
    "paragraphIndex",
    "scrollRatio",
    "updatedAt",
  ] as const;
  const keys = Object.keys(record);
  if (
    keys.length !== expectedKeys.length ||
    !expectedKeys.every((key) => Object.hasOwn(record, key))
  ) {
    return {
      ok: false,
      error:
        "lastPosition must contain only variant, headingId, paragraphIndex, scrollRatio, and updatedAt",
    };
  }

  if (typeof record.variant !== "string" || record.variant.trim().length === 0) {
    return { ok: false, error: "variant must be a non-empty string" };
  }

  if (
    record.headingId !== null &&
    (typeof record.headingId !== "string" || record.headingId.trim().length === 0)
  ) {
    return { ok: false, error: "headingId must be a non-empty string or null" };
  }

  if (
    typeof record.paragraphIndex !== "number" ||
    !Number.isInteger(record.paragraphIndex) ||
    record.paragraphIndex < 0
  ) {
    return { ok: false, error: "paragraphIndex must be a non-negative integer" };
  }

  if (
    typeof record.scrollRatio !== "number" ||
    !Number.isFinite(record.scrollRatio) ||
    record.scrollRatio < 0 ||
    record.scrollRatio > 1
  ) {
    return { ok: false, error: "scrollRatio must be a finite number between 0 and 1" };
  }

  if (
    typeof record.updatedAt !== "string" ||
    record.updatedAt.trim().length === 0 ||
    Number.isNaN(Date.parse(record.updatedAt))
  ) {
    return { ok: false, error: "updatedAt must be a valid ISO timestamp string" };
  }

  return {
    ok: true,
    position: {
      variant: record.variant.trim(),
      headingId: record.headingId === null ? null : record.headingId.trim(),
      paragraphIndex: record.paragraphIndex,
      scrollRatio: record.scrollRatio,
      updatedAt: record.updatedAt.trim(),
    },
  };
}

export function parseMemoryLastPosition(
  raw: string | null | undefined,
): schema.MemoryLastPosition | null {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    const validated = validateMemoryLastPosition(parsed);
    return validated.ok ? validated.position : null;
  } catch {
    return null;
  }
}

export type TraumaDatabase = BunSQLiteDatabase<typeof schema>;
export type Memory = typeof schema.memories.$inferSelect;
type NewMemory = typeof schema.memories.$inferInsert;
type Tag = typeof schema.tags.$inferSelect;
type Category = typeof schema.categories.$inferSelect;
type Moment = typeof schema.moments.$inferSelect;
type NewMoment = typeof schema.moments.$inferInsert;
export type Flashback = typeof schema.flashbacks.$inferSelect;
type AppSettings = typeof schema.appSettings.$inferSelect;
type TranslationJob = typeof schema.translationJobs.$inferSelect;
type NewTranslationJob = typeof schema.translationJobs.$inferInsert;
type TranslationChunk = typeof schema.translationChunks.$inferSelect;
type NewTranslationChunk = typeof schema.translationChunks.$inferInsert;
type TranslationProjectionSpanRow =
  typeof schema.translationProjectionSpans.$inferSelect;
export type BackupEnvironmentStamp =
  typeof schema.backupEnvironmentStamps.$inferSelect;
export type BackupFailsafeAlert =
  typeof schema.backupFailsafeAlerts.$inferSelect;
type MemoryBackupStatusUpdate = Pick<
  Memory,
  "id" | "backupStatus" | "lastBackupAt" | "lastBackupError" | "updatedAt"
>;
type MemoryBackupRetryRow = Pick<
  Memory,
  "id" | "contentPath" | "backupStatus" | "updatedAt"
>;
type ReaderMemoryRow = Pick<
  Memory,
  | "id"
  | "url"
  | "title"
  | "description"
  | "faviconUrl"
  | "extractionStatus"
  | "contentPath"
  | "read"
  | "triageState"
  | "triageChangedAt"
  | "lastPosition"
  | "lastOpenedAt"
  | "wordCount"
  | "createdAt"
  | "updatedAt"
>;
type ReaderMomentRow = Pick<
  Moment,
  | "id"
  | "sectionAnchor"
  | "sectionTitle"
  | "sectionLevel"
  | "sectionPath"
  | "sectionStartOffset"
  | "sectionEndOffset"
  | "contentHash"
  | "createdAt"
>;
type TaxonomyLabelRow = Pick<Tag | Category, "id" | "name">;
export type ReaderMemoryAggregateRow = ReaderMemoryRow & {
  moments: ReaderMomentRow[];
  memoryCategories: { category: TaxonomyLabelRow }[];
  memoryTags: { tag: TaxonomyLabelRow }[];
};

export interface MemoryBrowsePageRow {
  id: string;
  title: string;
  url: string;
  description: string;
  capturedAt: string;
  read: boolean;
  extractionStatus: ExtractionStatus;
  triageState: schema.MemoryTriageState;
  triageChangedAt: string;
  lastPosition: schema.MemoryLastPosition | null;
  lastOpenedAt: string | null;
  wordCount: number | null;
  shelfExpired?: boolean;
  categories: { id: string; name: string }[];
  tags: { id: string; name: string }[];
}

export type MemoryBrowseSearchField =
  | "title"
  | "url"
  | "tag"
  | "category"
  | "flashback";

export interface MemoryBrowseCursor {
  createdAt: Date;
  id: string;
  lastOpenedAt?: Date | null;
}

export interface ListMemoryBrowsePageInput {
  categoryId: string;
  cursor: MemoryBrowseCursor | null;
  flashbackId: string;
  limit: number;
  readState: "all" | "both" | "read" | "unread";
  lane?: BrowseLane;
  includeArchive?: boolean;
  sort?: BrowseSort;
  shelfTtlDays?: number | null;
  shelfExpiryAction?: ShelfExpiryAction;
  now?: Date;
  searchFields: {
    field: MemoryBrowseSearchField;
    values: string[];
  }[];
  searchTerms: string[];
  tagId: string;
}

export interface MemoryBrowsePageResult {
  rows: MemoryBrowsePageRow[];
  nextCursor: MemoryBrowseCursor | null;
}

export interface FlashbackBrowseRow {
  id: string;
  memoryId: string;
  memoryTitle: string;
  variantKind: "source" | "translation";
  langCode: SupportedLanguageCode | null;
  translationOutputHash: string | null;
  text: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  contentHash?: string | null;
  createdAt: string;
}

export interface FlashbackBrowseCursor {
  createdAt: Date;
  id: string;
}

export interface MomentBrowseCursor {
  createdAt: Date;
  id: string;
}

export interface MomentBrowseRow {
  id: string;
  memoryId: string;
  memoryTitle: string;
  memoryUrl: string;
  sectionAnchor: string;
  sectionTitle: string;
  sectionLevel: number;
  sectionPath: string;
  sectionStartOffset: number | null;
  sectionEndOffset: number | null;
  contentHash: string | null;
  createdAt: string;
}

export interface MemoryRepository {
  findById: (id: string) => Promise<Memory | undefined>;
  reserveCreationIdempotency: (input: {
    idempotencyKey: string;
    requestUrl: string;
    createdAt: Date;
  }) => Promise<
    | { status: "existing_reservation"; requestUrl: string }
    | { status: "new_reservation"; requestUrl: string }
    | { status: "memory_id_exists" }
  >;
  releaseCreationIdempotency: (input: {
    idempotencyKey: string;
    requestUrl: string;
  }) => Promise<boolean>;
  findReaderAggregateById: (
    id: string,
  ) => Promise<ReaderMemoryAggregateRow | undefined>;
  create: (input: NewMemory) => Promise<Memory>;
  updateContentAndMetadata: (input: {
    memoryId: string;
    title?: string;
    description?: string | null;
    url?: string;
    extractionStatus?: Memory["extractionStatus"];
    extractionError?: string | null;
    wordCount?: number | null;
    read?: boolean;
    updatedAt: Date;
  }) => Promise<Memory | undefined>;
  setReadStatus: (input: {
    memoryId: string;
    read: boolean;
    updatedAt: Date;
  }) => Promise<Memory | undefined>;
  setTriageState: (input: {
    memoryId: string;
    triageState: schema.MemoryTriageState;
    todayCap?: number | null;
    now?: Date;
  }) => Promise<SetTriageStateResult>;
  updateLastPosition: (input: {
    memoryId: string;
    lastPosition: schema.MemoryLastPosition;
    lastOpenedAt?: Date;
    updatedAt?: Date;
  }) => Promise<Memory | undefined>;
  markOpened: (input: {
    memoryId: string;
    openedAt?: Date;
  }) => Promise<Memory | undefined>;
  findDeletionTarget: (
    memoryId: string,
  ) => Promise<{ id: string; contentPath: string } | undefined>;
  deleteMemoryRecord: (memoryId: string) => Promise<boolean>;
  updateBackupStatus: (input: {
    id: string;
    backupStatus: schema.BackupStatus;
    lastBackupAt?: Date | null;
    lastBackupError?: string | null;
    updatedAt: Date;
  }) => Promise<MemoryBackupStatusUpdate>;
  listBackupsEligibleForRetry: () => Promise<MemoryBackupRetryRow[]>;
  listForBrowsePage: (input: ListMemoryBrowsePageInput) => Promise<MemoryBrowsePageResult>;
}

export interface TaxonomyBrowseRow {
  id: string;
  name: string;
  memoryCount: number;
  lastAssignedAt: string | null;
}

export interface TaxonomyRepository {
  createTag: (input: { id: string; name: string; now: Date }) => Promise<Tag>;
  createAndAttachTagToMemory: (input: {
    id: string;
    memoryId: string;
    name: string;
    now: Date;
  }) => Promise<Tag>;
  createCategory: (input: {
    id: string;
    name: string;
    now: Date;
  }) => Promise<Category>;
  createAndAttachCategoryToMemory: (input: {
    id: string;
    memoryId: string;
    name: string;
    now: Date;
  }) => Promise<Category>;
  findTagByName: (name: string) => Promise<Tag | undefined>;
  findAttachedTagByName: (input: {
    memoryId: string;
    name: string;
  }) => Promise<Tag | undefined>;
  findCategoryByName: (name: string) => Promise<Category | undefined>;
  attachTagToMemory: (input: {
    memoryId: string;
    tagId: string;
    now: Date;
  }) => Promise<void>;
  detachTagFromMemory: (input: {
    memoryId: string;
    tagId: string;
  }) => Promise<void>;
  attachCategoryToMemory: (input: {
    memoryId: string;
    categoryId: string;
    now: Date;
  }) => Promise<void>;
  detachCategoryFromMemory: (input: {
    memoryId: string;
    categoryId: string;
  }) => Promise<void>;
  listTagsForBrowse: () => Promise<TaxonomyBrowseRow[]>;
  listCategoriesForBrowse: () => Promise<TaxonomyBrowseRow[]>;
}

export interface FlashbackRepository {
  listForMemory: (memoryId: string) => Promise<Flashback[]>;
  replaceForMemory: (memoryId: string, flashbacks: Flashback[]) => Promise<Flashback[]>;
  listForMemoryVariant: (input: {
    memoryId: string;
    variant: FlashbackVariant;
  }) => Promise<Flashback[]>;
  replaceForMemoryVariant: (input: {
    memoryId: string;
    variant: FlashbackVariant;
    flashbacks: Flashback[];
  }) => Promise<Flashback[]>;
  listRecentForBrowse: (input: {
    cursor?: FlashbackBrowseCursor | null;
    limit: number;
  }) => Promise<FlashbackBrowseRow[]>;
  listForBrowseMemoryIds: (input: { memoryIds: string[] }) => Promise<FlashbackBrowseRow[]>;
  findForBrowseById: (flashbackId: string) => Promise<FlashbackBrowseRow | undefined>;
}

export interface MomentRepository {
  create: (
    input: NewMoment,
  ) => Promise<{ moment: Moment; alreadyExists: boolean }>;
  deleteById: (momentId: string) => Promise<boolean>;
  listForMemory: (memoryId: string) => Promise<Moment[]>;
  listPageForBrowse: (input: {
    cursor?: MomentBrowseCursor | null;
    limit: number;
  }) => Promise<MomentBrowseRow[]>;
}

export type TranslationJobRecord = Omit<TranslationJob, "error"> & {
  error: TranslationPersistedError | null;
};

export type TranslationChunkRecord = Omit<
  TranslationChunk,
  "blockIdsJson" | "error"
> & {
  blockIds: string[];
  error: TranslationPersistedError | null;
};

export interface CreateTranslationJobInput {
  jobId: string;
  memoryId: string;
  langCode: string;
  sourceHash: string;
  model: string | null;
  reasoningEffort?: CodexReasoningEffort | null;
  promptPolicyVersion: string;
  chunkerVersion: string;
  chunkCount: number;
  now: Date;
}

export interface InsertTranslationChunkInput {
  chunkIndex: number;
  sourceChunkHash: string;
  blockIds: string[];
  status: TranslationChunkStatus;
  now: Date;
}

export interface TranslationChunkPatch {
  status?: TranslationChunkStatus;
  retryCount?: number;
  projectionSpansJson?: string | null;
  translatedMarkdown?: string | null;
  translatedHash?: string | null;
  error?: TranslationPersistedError | null;
  updatedAt: Date;
}

export interface TranslationJobPatch {
  chunkCount?: number;
  outputPath?: string | null;
  outputHash?: string | null;
  error?: TranslationPersistedError | null;
  completedAt?: Date | null;
  updatedAt: Date;
}

export interface TranslationRepository {
  createTranslationJob: (
    input: CreateTranslationJobInput,
  ) => Promise<TranslationJobRecord>;
  createTranslationJobWithChunks: (
    input: CreateTranslationJobInput,
    chunks: InsertTranslationChunkInput[],
  ) => Promise<TranslationJobRecord>;
  getTranslationJob: (jobId: string) => Promise<TranslationJobRecord | null>;
  findCompleteTranslationRecord: (
    memoryId: string,
    langCode: string,
    sourceHash: string,
  ) => Promise<TranslationJobRecord | null>;
  listCompleteTranslationRecordsForMemory: (
    memoryId: string,
  ) => Promise<TranslationJobRecord[]>;
  findActiveTranslationJob: (
    memoryId: string,
    langCode: string,
    sourceHash: string,
  ) => Promise<TranslationJobRecord | null>;
  updateTranslationJobStatus: (
    jobId: string,
    status: TranslationJobStatus,
    patch: TranslationJobPatch,
  ) => Promise<void>;
  transitionTranslationJobStatus: (
    jobId: string,
    expectedStatus: TranslationJobStatus,
    status: TranslationJobStatus,
    patch: TranslationJobPatch,
  ) => Promise<boolean>;
  claimTranslationJob: (
    jobId: string,
    expectedStatus: "pending",
    updatedAt: Date,
  ) => Promise<boolean>;
  cancelPendingTranslationJob: (
    jobId: string,
    updatedAt: Date,
  ) => Promise<boolean>;
  requestRunningTranslationJobCancellation: (
    jobId: string,
    updatedAt: Date,
  ) => Promise<boolean>;
  markTranslationUnavailable: (
    jobId: string,
    reason: TranslationUnavailableReason,
    updatedAt: Date,
  ) => Promise<void>;
  insertTranslationChunks: (
    jobId: string,
    chunks: InsertTranslationChunkInput[],
  ) => Promise<void>;
  getTranslationChunks: (jobId: string) => Promise<TranslationChunkRecord[]>;
  updateTranslationChunk: (
    jobId: string,
    chunkIndex: number,
    patch: TranslationChunkPatch,
  ) => Promise<void>;
  purgeCompletedTranslationChunks: (
    jobId: string,
    updatedAt: Date,
  ) => Promise<void>;
  countTranslationChunksByStatus: (
    jobId: string,
  ) => Promise<Record<TranslationChunkStatus, number>>;
  deleteProjectionSpansForJob: (jobId: string) => Promise<void>;
  listCurrentProjectionSpans: (input: {
    langCode: SupportedLanguageCode;
    memoryId: string;
    outputHash: string;
    sourceHash: string;
  }) => Promise<TranslationProjectionSpan[]>;
  replaceProjectionSpansForJob: (
    jobId: string,
    spans: TranslationProjectionSpan[],
  ) => Promise<void>;
  getTranslationTargetLanguage: () => Promise<SupportedLanguageCode | null>;
  setTranslationTargetLanguage: (
    langCode: SupportedLanguageCode,
    updatedAt: Date,
  ) => Promise<void>;
}

export interface BackupEnvironmentRepository {
  getBackupEnvironmentStamp: () => Promise<BackupEnvironmentStamp | undefined>;
  upsertBackupEnvironmentStamp: (
    input: BackupEnvironmentStamp,
  ) => Promise<BackupEnvironmentStamp>;
  getBackupFailsafeAlert: () => Promise<BackupFailsafeAlert | undefined>;
  upsertBackupFailsafeAlert: (
    input: BackupFailsafeAlert,
  ) => Promise<BackupFailsafeAlert>;
  clearBackupFailsafeAlert: () => Promise<void>;
}

export interface SettingsRepository {
  getSettings: (now: Date) => Promise<AppSettings>;
  updateTranslationDefaults: (input: {
    language: SupportedLanguageCode;
    model: string | null;
    reasoningEffort: CodexReasoningEffort | null;
    updatedAt: Date;
  }) => Promise<AppSettings>;
  updateCodexTranslationDefaults: (input: {
    model?: string | null;
    reasoningEffort?: CodexReasoningEffort | null;
    updatedAt: Date;
  }) => Promise<AppSettings>;
  updateTranslationTargetLanguage: (input: {
    language: SupportedLanguageCode;
    updatedAt: Date;
  }) => Promise<AppSettings>;
}

export type MemoryComment = typeof schema.memoryComments.$inferSelect;
export type NewMemoryComment = typeof schema.memoryComments.$inferInsert;

export interface CommentRepository {
  create: (input: NewMemoryComment) => Promise<MemoryComment>;
  deleteById: (input: { memoryId: string; commentId: string }) => Promise<boolean>;
  listForMemory: (memoryId: string) => Promise<MemoryComment[]>;
}

export interface TraumaRepositories {
  backupEnvironment: BackupEnvironmentRepository;
  comments: CommentRepository;
  moments: MomentRepository;
  memories: MemoryRepository;
  flashbacks: FlashbackRepository;
  settings: SettingsRepository;
  taxonomy: TaxonomyRepository;
  translations: TranslationRepository;
}

export class MemoryRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryRepositoryError";
  }
}

export function createRepositories(db: TraumaDatabase): TraumaRepositories {
  return {
    backupEnvironment: {
      getBackupEnvironmentStamp: async () =>
        db.query.backupEnvironmentStamps.findFirst({
          where: eq(schema.backupEnvironmentStamps.id, "default"),
        }),
      upsertBackupEnvironmentStamp: async (input) => {
        await db
          .insert(schema.backupEnvironmentStamps)
          .values(input)
          .onConflictDoUpdate({
            target: schema.backupEnvironmentStamps.id,
            set: {
              projectPath: input.projectPath,
              storePath: input.storePath,
              gitRemote: input.gitRemote,
              gitRemoteUrl: input.gitRemoteUrl,
              gitBranch: input.gitBranch,
              updatedAt: input.updatedAt,
            },
          })
          .run();
        return input;
      },
      getBackupFailsafeAlert: async () =>
        db.query.backupFailsafeAlerts.findFirst({
          where: eq(schema.backupFailsafeAlerts.id, "active"),
        }),
      upsertBackupFailsafeAlert: async (input) => {
        const existing = await db.query.backupFailsafeAlerts.findFirst({
          where: eq(schema.backupFailsafeAlerts.id, input.id),
        });
        if (
          existing !== undefined &&
          hasSameBackupFailsafeAlertContent(existing, input)
        ) {
          return existing;
        }
        const alert = await db
          .insert(schema.backupFailsafeAlerts)
          .values(input)
          .onConflictDoUpdate({
            target: schema.backupFailsafeAlerts.id,
            set: {
              kind: input.kind,
              severity: input.severity,
              message: input.message,
              previousProjectPath: input.previousProjectPath,
              previousStorePath: input.previousStorePath,
              currentProjectPath: input.currentProjectPath,
              currentStorePath: input.currentStorePath,
              gitRemote: input.gitRemote,
              gitRemoteUrl: input.gitRemoteUrl,
              gitBranch: input.gitBranch,
              error: input.error,
              updatedAt: input.updatedAt,
            },
          })
          .returning()
          .get();
        if (alert === undefined) {
          throw new Error("failed to persist backup failsafe alert");
        }
        return alert;
      },
      clearBackupFailsafeAlert: async () => {
        await db
          .delete(schema.backupFailsafeAlerts)
          .where(eq(schema.backupFailsafeAlerts.id, "active"))
          .run();
      },
    },
    comments: {
      create: async (input) =>
        db.transaction((tx) => {
          const memory = tx
            .select({ id: schema.memories.id })
            .from(schema.memories)
            .where(eq(schema.memories.id, input.memoryId))
            .get();
          if (memory === undefined) {
            throw new MemoryRepositoryError(
              `Cannot create comment for missing memory: ${input.memoryId}`,
            );
          }

          const created = tx
            .insert(schema.memoryComments)
            .values(input)
            .returning()
            .get();
          if (created === undefined) {
            throw new MemoryRepositoryError("Failed to create memory comment");
          }
          return created;
        }),
      deleteById: async (input) => {
        const deleted = await db
          .delete(schema.memoryComments)
          .where(
            and(
              eq(schema.memoryComments.id, input.commentId),
              eq(schema.memoryComments.memoryId, input.memoryId),
            ),
          )
          .returning({ id: schema.memoryComments.id })
          .get();
        return deleted !== undefined;
      },
      listForMemory: async (memoryId) =>
        db
          .select()
          .from(schema.memoryComments)
          .where(eq(schema.memoryComments.memoryId, memoryId))
          .orderBy(
            asc(schema.memoryComments.createdAt),
            asc(schema.memoryComments.id),
          )
          .all(),
    },
    moments: {
      create: async (input) =>
        db.transaction(
          (tx) => {
            const memory = tx
              .select({ id: schema.memories.id })
              .from(schema.memories)
              .where(eq(schema.memories.id, input.memoryId))
              .get();
            if (memory === undefined) {
              throw new MemoryRepositoryError(
                `Cannot create moment for missing memory: ${input.memoryId}`,
              );
            }

            const existingByPath = tx
              .select()
              .from(schema.moments)
              .where(
                and(
                  eq(schema.moments.memoryId, input.memoryId),
                  eq(schema.moments.sectionPath, input.sectionPath),
                ),
              )
              .get();
            if (existingByPath !== undefined) {
              if (existingByPath.sectionAnchor !== input.sectionAnchor) {
                const existingByAnchor = tx
                  .select()
                  .from(schema.moments)
                  .where(
                    and(
                      eq(schema.moments.memoryId, input.memoryId),
                      eq(schema.moments.sectionAnchor, input.sectionAnchor),
                    ),
                  )
                  .get();
                if (
                  existingByAnchor !== undefined &&
                  existingByAnchor.id !== existingByPath.id
                ) {
                  tx
                    .delete(schema.moments)
                    .where(eq(schema.moments.id, existingByAnchor.id))
                    .run();
                }
              }

              const updated = tx
                .update(schema.moments)
                .set({
                  sectionAnchor: input.sectionAnchor,
                  sectionTitle: input.sectionTitle,
                  sectionLevel: input.sectionLevel,
                  sectionStartOffset: input.sectionStartOffset ?? null,
                  sectionEndOffset: input.sectionEndOffset ?? null,
                  contentHash: input.contentHash ?? null,
                  updatedAt: input.updatedAt,
                })
                .where(eq(schema.moments.id, existingByPath.id))
                .returning()
                .get();
              return {
                moment: updated ?? existingByPath,
                alreadyExists: true,
              };
            }

            const existingByAnchor = tx
              .select()
              .from(schema.moments)
              .where(
                and(
                  eq(schema.moments.memoryId, input.memoryId),
                  eq(schema.moments.sectionAnchor, input.sectionAnchor),
                ),
              )
              .get();
            if (existingByAnchor !== undefined) {
              const updated = tx
                .update(schema.moments)
                .set({
                  sectionTitle: input.sectionTitle,
                  sectionLevel: input.sectionLevel,
                  sectionPath: input.sectionPath,
                  sectionStartOffset: input.sectionStartOffset ?? null,
                  sectionEndOffset: input.sectionEndOffset ?? null,
                  contentHash: input.contentHash ?? null,
                  updatedAt: input.updatedAt,
                })
                .where(eq(schema.moments.id, existingByAnchor.id))
                .returning()
                .get();
              return {
                moment: updated ?? existingByAnchor,
                alreadyExists: true,
              };
            }

            tx
              .insert(schema.moments)
              .values(input)
              .onConflictDoNothing({
                target: [schema.moments.memoryId, schema.moments.sectionPath],
              })
              .run();

            const moment = tx
              .select()
              .from(schema.moments)
              .where(
                and(
                  eq(schema.moments.memoryId, input.memoryId),
                  eq(schema.moments.sectionPath, input.sectionPath),
                ),
              )
              .get();
            if (moment === undefined) {
              throw new MemoryRepositoryError(
                `Cannot find moment after create: ${input.memoryId}#${input.sectionPath}`,
              );
            }
            return {
              moment,
              alreadyExists: moment.id !== input.id,
            };
          },
          { behavior: "immediate" },
        ),
      deleteById: async (momentId) => {
        const deleted = await db
          .delete(schema.moments)
          .where(eq(schema.moments.id, momentId))
          .returning({ id: schema.moments.id })
          .get();
        return deleted !== undefined;
      },
      listForMemory: async (memoryId) =>
        db.query.moments.findMany({
          where: eq(schema.moments.memoryId, memoryId),
          orderBy: [desc(schema.moments.createdAt)],
        }),
      listPageForBrowse: async (input) => {
        const rows = await db
          .select({
            id: schema.moments.id,
            memoryId: schema.moments.memoryId,
            memoryTitle: schema.memories.title,
            memoryUrl: schema.memories.url,
            sectionAnchor: schema.moments.sectionAnchor,
            sectionTitle: schema.moments.sectionTitle,
            sectionLevel: schema.moments.sectionLevel,
            sectionPath: schema.moments.sectionPath,
            sectionStartOffset: schema.moments.sectionStartOffset,
            sectionEndOffset: schema.moments.sectionEndOffset,
            contentHash: schema.moments.contentHash,
            createdAt: schema.moments.createdAt,
          })
          .from(schema.moments)
          .innerJoin(
            schema.memories,
            eq(schema.moments.memoryId, schema.memories.id),
          )
          .where(buildMomentBrowseCursorWhere(input.cursor ?? null))
          .orderBy(desc(schema.moments.createdAt), desc(schema.moments.id))
          .limit(normalizeBrowseLimit(input.limit));

        return rows.map((row) => ({
          ...row,
          createdAt: formatDateTime(row.createdAt),
        }));
      },
    },
    flashbacks: {
      listForMemory: async (memoryId) =>
        listFlashbacksForMemoryVariant(db, {
          memoryId,
          variant: sourceFlashbackVariant,
        }),
      replaceForMemory: async (memoryId, flashbackRows) =>
        replaceFlashbacksForMemoryVariant(db, {
          memoryId,
          variant: sourceFlashbackVariant,
          flashbacks: flashbackRows,
        }),
      listForMemoryVariant: async (input) =>
        listFlashbacksForMemoryVariant(db, input),
      replaceForMemoryVariant: async (input) =>
        replaceFlashbacksForMemoryVariant(db, input),
      listRecentForBrowse: async (input) => {
        const rows = await selectFlashbackBrowseRows(db)
          .where(buildFlashbackBrowseCursorWhere(input.cursor ?? null))
          .orderBy(desc(schema.flashbacks.createdAt), desc(schema.flashbacks.id))
          .limit(normalizeBrowseLimit(input.limit));

        return rows.map(formatFlashbackBrowseRow);
      },
      listForBrowseMemoryIds: async (input) => {
        if (input.memoryIds.length === 0) {
          return [];
        }

        const rows = await selectFlashbackBrowseRows(db)
          .where(inArray(schema.flashbacks.memoryId, input.memoryIds))
          .orderBy(desc(schema.flashbacks.createdAt), desc(schema.flashbacks.id));

        return rows.map(formatFlashbackBrowseRow);
      },
      findForBrowseById: async (flashbackId) => {
        const row = await selectFlashbackBrowseRows(db)
          .where(eq(schema.flashbacks.id, flashbackId))
          .get();

        return row === undefined ? undefined : formatFlashbackBrowseRow(row);
      },
    },
    memories: {
      findById: async (id) =>
        db.query.memories.findFirst({
          where: eq(schema.memories.id, id),
        }),
      reserveCreationIdempotency: async (input) => {
        return db.transaction((tx) => {
          const reservation = tx
            .select({ requestUrl: schema.memoryCreationIdempotency.requestUrl })
            .from(schema.memoryCreationIdempotency)
            .where(
              eq(
                schema.memoryCreationIdempotency.idempotencyKey,
                input.idempotencyKey,
              ),
            )
            .get();
          if (reservation !== undefined) {
            return { status: "existing_reservation" as const, ...reservation };
          }

          const existingMemory = tx
            .select({ id: schema.memories.id })
            .from(schema.memories)
            .where(eq(schema.memories.id, input.idempotencyKey))
            .get();
          if (existingMemory !== undefined) {
            return { status: "memory_id_exists" as const };
          }

          tx.insert(schema.memoryCreationIdempotency).values(input).run();
          return {
            status: "new_reservation" as const,
            requestUrl: input.requestUrl,
          };
        });
      },
      releaseCreationIdempotency: async (input) => {
        const released = await db
          .delete(schema.memoryCreationIdempotency)
          .where(and(
            eq(
              schema.memoryCreationIdempotency.idempotencyKey,
              input.idempotencyKey,
            ),
            eq(schema.memoryCreationIdempotency.requestUrl, input.requestUrl),
          ))
          .returning({ idempotencyKey: schema.memoryCreationIdempotency.idempotencyKey })
          .get();
        return released !== undefined;
      },
      findReaderAggregateById: async (id) =>
        db.query.memories.findFirst({
          columns: {
            id: true,
            url: true,
            title: true,
            description: true,
            faviconUrl: true,
            extractionStatus: true,
            contentPath: true,
            read: true,
            triageState: true,
            triageChangedAt: true,
            lastPosition: true,
            lastOpenedAt: true,
            wordCount: true,
            createdAt: true,
            updatedAt: true,
          },
          where: eq(schema.memories.id, id),
          with: {
            moments: {
              columns: {
                id: true,
                sectionAnchor: true,
                sectionTitle: true,
                sectionLevel: true,
                sectionPath: true,
                sectionStartOffset: true,
                sectionEndOffset: true,
                contentHash: true,
                createdAt: true,
              },
            },
            memoryCategories: {
              with: {
                category: {
                  columns: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
            memoryTags: {
              with: {
                tag: {
                  columns: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
          },
        }),
      create: async (input) => {
        const triageState = input.triageState ?? "shelf";
        const triageChangedAt =
          input.triageChangedAt ?? input.updatedAt ?? input.createdAt;
        const lastPosition = input.lastPosition ?? null;
        const lastOpenedAt = input.lastOpenedAt ?? null;
        const wordCount = input.wordCount ?? null;
        await db
          .insert(schema.memories)
          .values({
            ...input,
            triageState,
            triageChangedAt,
            lastPosition,
            lastOpenedAt,
            wordCount,
          })
          .run();
        return {
          id: input.id,
          url: input.url,
          title: input.title,
          description: input.description ?? null,
          faviconUrl: input.faviconUrl ?? null,
          contentPath: input.contentPath,
          extractionStatus: input.extractionStatus,
          extractionError: input.extractionError ?? null,
          read: input.read ?? false,
          triageState,
          triageChangedAt,
          lastPosition,
          lastOpenedAt,
          wordCount,
          backupStatus: input.backupStatus,
          lastBackupAt: input.lastBackupAt ?? null,
          lastBackupError: input.lastBackupError ?? null,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
        };
      },
      updateContentAndMetadata: async (input) => {
        const patch: Partial<typeof schema.memories.$inferInsert> = {
          updatedAt: input.updatedAt,
        };
        if (input.title !== undefined) {
          patch.title = input.title;
        }
        if (input.description !== undefined) {
          patch.description = input.description;
        }
        if (input.url !== undefined) {
          patch.url = input.url;
        }
        if (input.extractionStatus !== undefined) {
          patch.extractionStatus = input.extractionStatus;
        }
        if (input.extractionError !== undefined) {
          patch.extractionError = input.extractionError;
        }
        if (input.wordCount !== undefined) {
          patch.wordCount = input.wordCount;
        }
        if (input.read !== undefined) {
          patch.read = input.read;
        }
        return db
          .update(schema.memories)
          .set(patch)
          .where(eq(schema.memories.id, input.memoryId))
          .returning()
          .get();
      },
      setReadStatus: async (input) =>
        db
          .update(schema.memories)
          .set({
            read: input.read,
            updatedAt: input.updatedAt,
          })
          .where(eq(schema.memories.id, input.memoryId))
          .returning()
          .get(),
      setTriageState: async (input) =>
        db.transaction(
          (tx) => {
            const existing = tx
              .select()
              .from(schema.memories)
              .where(eq(schema.memories.id, input.memoryId))
              .get();
            if (existing === undefined) {
              return { status: "not_found" as const };
            }

            if (existing.triageState === input.triageState) {
              return {
                status: "updated" as const,
                memory: existing,
                changed: false,
              };
            }

            if (
              input.triageState === "today" &&
              typeof input.todayCap === "number" &&
              Number.isFinite(input.todayCap) &&
              input.todayCap >= 0
            ) {
              const countRow = tx
                .select({ count: sql<number>`count(*)` })
                .from(schema.memories)
                .where(eq(schema.memories.triageState, "today"))
                .get();
              const todayCount = Number(countRow?.count ?? 0);
              if (todayCount >= input.todayCap) {
                return {
                  status: "today_cap_reached" as const,
                  todayCount,
                  todayCap: input.todayCap,
                };
              }
            }

            const now = input.now ?? new Date();
            const updated = tx
              .update(schema.memories)
              .set({
                triageState: input.triageState,
                triageChangedAt: now,
                updatedAt: now,
              })
              .where(eq(schema.memories.id, input.memoryId))
              .returning()
              .get();
            if (updated === undefined) {
              return { status: "not_found" as const };
            }
            return {
              status: "updated" as const,
              memory: updated,
              changed: true,
            };
          },
          { behavior: "immediate" },
        ),
      updateLastPosition: async (input) => {
        const now = input.updatedAt ?? new Date();
        const parsedUpdatedAt = new Date(input.lastPosition.updatedAt);
        const lastOpenedAt =
          input.lastOpenedAt ??
          (Number.isNaN(parsedUpdatedAt.getTime()) ? now : parsedUpdatedAt);
        return db
          .update(schema.memories)
          .set({
            lastPosition: JSON.stringify(input.lastPosition),
            lastOpenedAt,
            updatedAt: now,
          })
          .where(eq(schema.memories.id, input.memoryId))
          .returning()
          .get();
      },
      markOpened: async (input) => {
        const openedAt = input.openedAt ?? new Date();
        return db
          .update(schema.memories)
          .set({
            lastOpenedAt: openedAt,
            updatedAt: openedAt,
          })
          .where(eq(schema.memories.id, input.memoryId))
          .returning()
          .get();
      },
      findDeletionTarget: async (memoryId) =>
        db.query.memories.findFirst({
          columns: {
            id: true,
            contentPath: true,
          },
          where: eq(schema.memories.id, memoryId),
        }),
      deleteMemoryRecord: async (memoryId) => {
        const deleted = await db
          .delete(schema.memories)
          .where(eq(schema.memories.id, memoryId))
          .returning({ id: schema.memories.id })
          .get();
        return deleted !== undefined;
      },
      updateBackupStatus: async (input) => {
        const values: {
          backupStatus: schema.BackupStatus;
          lastBackupAt?: Date | null;
          lastBackupError?: string | null;
          updatedAt: Date;
        } = {
          backupStatus: input.backupStatus,
          updatedAt: input.updatedAt,
        };
        if ("lastBackupAt" in input) {
          values.lastBackupAt = input.lastBackupAt;
        }
        if ("lastBackupError" in input) {
          values.lastBackupError = input.lastBackupError;
        }

        const updated = await db
          .update(schema.memories)
          .set(values)
          .where(eq(schema.memories.id, input.id))
          .returning({
            id: schema.memories.id,
            backupStatus: schema.memories.backupStatus,
            lastBackupAt: schema.memories.lastBackupAt,
            lastBackupError: schema.memories.lastBackupError,
            updatedAt: schema.memories.updatedAt,
          })
          .get();
        if (updated === undefined) {
          throw new MemoryRepositoryError(
            `Cannot update backup status for missing memory: ${input.id}`,
          );
        }
        return updated;
      },
      listBackupsEligibleForRetry: async () =>
        db.query.memories.findMany({
          columns: {
            id: true,
            contentPath: true,
            backupStatus: true,
            updatedAt: true,
          },
          where: inArray(schema.memories.backupStatus, ["pending", "queued", "failed"]),
          orderBy: [asc(schema.memories.updatedAt), asc(schema.memories.id)],
        }),
      listForBrowsePage: async (input) => listMemoryBrowsePage(db, input),
    },
    taxonomy: {
      createTag: async (input) => {
        const name = requireValidTagName(input.name);
        const existing = await findTagByName(db, name);
        if (existing !== undefined) {
          return existing;
        }

        await db
          .insert(schema.tags)
          .values({
            id: input.id,
            name,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .onConflictDoNothing()
          .run();
        return requireTagByName(db, name);
      },
      createAndAttachTagToMemory: async (input) =>
        db.transaction((tx) => {
          const name = normalizeTaxonomyLookupName(input.name);
          const memory = tx
            .select({ id: schema.memories.id })
            .from(schema.memories)
            .where(eq(schema.memories.id, input.memoryId))
            .get();
          if (memory === undefined) {
            throw new MemoryRepositoryError(
              `Cannot attach tag to missing memory: ${input.memoryId}`,
            );
          }

          const attachedTag =
            tx
              .select({
                id: schema.tags.id,
                name: schema.tags.name,
                createdAt: schema.tags.createdAt,
                updatedAt: schema.tags.updatedAt,
              })
              .from(schema.tags)
              .innerJoin(
                schema.memoryTags,
                eq(schema.tags.id, schema.memoryTags.tagId),
              )
              .where(
                and(
                  eq(schema.memoryTags.memoryId, input.memoryId),
                  eq(schema.tags.name, name),
                ),
              )
              .get() ??
            tx
              .select({
                id: schema.tags.id,
                name: schema.tags.name,
                createdAt: schema.tags.createdAt,
                updatedAt: schema.tags.updatedAt,
              })
              .from(schema.tags)
              .innerJoin(
                schema.memoryTags,
                eq(schema.tags.id, schema.memoryTags.tagId),
              )
              .where(
                and(
                  eq(schema.memoryTags.memoryId, input.memoryId),
                  taxonomyNameEquals(schema.tags.name, name),
                ),
              )
              .get();
          if (attachedTag !== undefined) {
            return attachedTag;
          }

          let tag =
            tx.select().from(schema.tags).where(eq(schema.tags.name, name)).get() ??
            tx
              .select()
              .from(schema.tags)
              .where(taxonomyNameEquals(schema.tags.name, name))
              .get();
          if (tag === undefined) {
            const validName = requireValidTagName(name);
            tx
              .insert(schema.tags)
              .values({
                id: input.id,
                name: validName,
                createdAt: input.now,
                updatedAt: input.now,
              })
              .onConflictDoNothing()
              .run();

            tag =
              tx
                .select()
                .from(schema.tags)
                .where(eq(schema.tags.name, validName))
                .get() ??
              tx
                .select()
                .from(schema.tags)
                .where(taxonomyNameEquals(schema.tags.name, validName))
                .get();
          }
          if (tag === undefined) {
            throw new MemoryRepositoryError(
              `Cannot find tag after create: ${name}`,
            );
          }

          tx
            .insert(schema.memoryTags)
            .values({
              memoryId: input.memoryId,
              tagId: tag.id,
              createdAt: input.now,
              updatedAt: input.now,
            })
            .onConflictDoUpdate({
              target: [schema.memoryTags.memoryId, schema.memoryTags.tagId],
              set: {
                updatedAt: input.now,
              },
            })
            .run();

          return tag;
        }),
      createCategory: async (input) => {
        const name = normalizeTaxonomyLookupName(input.name);
        const existing = await findCategoryByName(db, name);
        if (existing !== undefined) {
          return existing;
        }

        await db
          .insert(schema.categories)
          .values({
            id: input.id,
            name,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .onConflictDoNothing()
          .run();
        return requireCategoryByName(db, name);
      },
      createAndAttachCategoryToMemory: async (input) =>
        db.transaction((tx) => {
          const name = normalizeTaxonomyLookupName(input.name);
          const memory = tx
            .select({ id: schema.memories.id })
            .from(schema.memories)
            .where(eq(schema.memories.id, input.memoryId))
            .get();
          if (memory === undefined) {
            throw new MemoryRepositoryError(
              `Cannot attach category to missing memory: ${input.memoryId}`,
            );
          }

          let category =
            tx
              .select()
              .from(schema.categories)
              .where(eq(schema.categories.name, name))
              .get() ??
            tx
              .select()
              .from(schema.categories)
              .where(taxonomyNameEquals(schema.categories.name, name))
              .get();
          if (category === undefined) {
            tx
              .insert(schema.categories)
              .values({
                id: input.id,
                name,
                createdAt: input.now,
                updatedAt: input.now,
              })
              .onConflictDoNothing()
              .run();

            category =
              tx
                .select()
                .from(schema.categories)
                .where(eq(schema.categories.name, name))
                .get() ??
              tx
                .select()
                .from(schema.categories)
                .where(taxonomyNameEquals(schema.categories.name, name))
                .get();
          }
          if (category === undefined) {
            throw new MemoryRepositoryError(
              `Cannot find category after create: ${input.name}`,
            );
          }

          tx
            .insert(schema.memoryCategories)
            .values({
              memoryId: input.memoryId,
              categoryId: category.id,
              createdAt: input.now,
              updatedAt: input.now,
            })
            .onConflictDoUpdate({
              target: [
                schema.memoryCategories.memoryId,
                schema.memoryCategories.categoryId,
              ],
              set: {
                updatedAt: input.now,
              },
            })
            .run();

          return category;
        }),
      findTagByName: async (name) =>
        findTagByName(db, name),
      findAttachedTagByName: async (input) =>
        findAttachedTagByName(db, input.memoryId, input.name),
      findCategoryByName: async (name) =>
        findCategoryByName(db, name),
      attachTagToMemory: async (input) => {
        await assertMemoryExists(db, input.memoryId, "attach tag to");
        await requireTagById(db, input.tagId);
        await db
          .insert(schema.memoryTags)
          .values({
            memoryId: input.memoryId,
            tagId: input.tagId,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .onConflictDoUpdate({
            target: [schema.memoryTags.memoryId, schema.memoryTags.tagId],
            set: {
              updatedAt: input.now,
            },
          })
          .run();
      },
      detachTagFromMemory: async (input) => {
        await assertMemoryExists(db, input.memoryId, "detach tag from");
        await assertTagExists(db, input.tagId);
        await db
          .delete(schema.memoryTags)
          .where(
            and(
              eq(schema.memoryTags.memoryId, input.memoryId),
              eq(schema.memoryTags.tagId, input.tagId),
            ),
          )
          .run();
      },
      attachCategoryToMemory: async (input) => {
        await assertMemoryExists(db, input.memoryId, "attach category to");
        await assertCategoryExists(db, input.categoryId);
        await db
          .insert(schema.memoryCategories)
          .values({
            memoryId: input.memoryId,
            categoryId: input.categoryId,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .onConflictDoUpdate({
            target: [
              schema.memoryCategories.memoryId,
              schema.memoryCategories.categoryId,
            ],
            set: {
              updatedAt: input.now,
            },
          })
          .run();
      },
      detachCategoryFromMemory: async (input) => {
        await assertMemoryExists(db, input.memoryId, "detach category from");
        await assertCategoryExists(db, input.categoryId);
        await db
          .delete(schema.memoryCategories)
          .where(
            and(
              eq(schema.memoryCategories.memoryId, input.memoryId),
              eq(schema.memoryCategories.categoryId, input.categoryId),
            ),
          )
          .run();
      },
      listTagsForBrowse: async () => listTagsForBrowse(db),
      listCategoriesForBrowse: async () => listCategoriesForBrowse(db),
    },
    translations: {
      createTranslationJob: async (input) => {
        await assertMemoryExists(db, input.memoryId, "create translation for");
        const row = await db
          .insert(schema.translationJobs)
          .values(toNewTranslationJob(input))
          .returning()
          .get();
        return toTranslationJobRecord(row);
      },
      createTranslationJobWithChunks: async (input, chunks) => {
        if (input.chunkCount !== chunks.length) {
          throw new MemoryRepositoryError(
            "Translation job chunk count must match its initial chunks.",
          );
        }

        const row = db.transaction((tx) => {
          const memory = tx
            .select({ id: schema.memories.id })
            .from(schema.memories)
            .where(eq(schema.memories.id, input.memoryId))
            .get();
          if (memory === undefined) {
            throw new MemoryRepositoryError(
              `Cannot create translation for missing memory: ${input.memoryId}`,
            );
          }

          const created = tx
            .insert(schema.translationJobs)
            .values(toNewTranslationJob(input))
            .returning()
            .get();
          if (chunks.length > 0) {
            tx
              .insert(schema.translationChunks)
              .values(toNewTranslationChunks(input.jobId, chunks))
              .run();
          }
          return created;
        });
        return toTranslationJobRecord(row);
      },
      getTranslationJob: async (jobId) => {
        const row = await db.query.translationJobs.findFirst({
          where: eq(schema.translationJobs.jobId, jobId),
        });
        return row === undefined ? null : toTranslationJobRecord(row);
      },
      findCompleteTranslationRecord: async (memoryId, langCode, sourceHash) => {
        const row = await db.query.translationJobs.findFirst({
          where: and(
            eq(schema.translationJobs.memoryId, memoryId),
            eq(schema.translationJobs.langCode, langCode),
            eq(schema.translationJobs.sourceHash, sourceHash),
            eq(schema.translationJobs.status, "complete"),
          ),
        });
        return row === undefined ? null : toTranslationJobRecord(row);
      },
      listCompleteTranslationRecordsForMemory: async (memoryId) => {
        const rows = await db.query.translationJobs.findMany({
          where: and(
            eq(schema.translationJobs.memoryId, memoryId),
            eq(schema.translationJobs.status, "complete"),
          ),
          orderBy: [
            asc(schema.translationJobs.langCode),
            desc(schema.translationJobs.updatedAt),
          ],
        });
        return rows.map(toTranslationJobRecord);
      },
      findActiveTranslationJob: async (memoryId, langCode, sourceHash) => {
        const row = await db.query.translationJobs.findFirst({
          where: and(
            eq(schema.translationJobs.memoryId, memoryId),
            eq(schema.translationJobs.langCode, langCode),
            eq(schema.translationJobs.sourceHash, sourceHash),
            inArray(schema.translationJobs.status, [
              "pending",
              "running",
              "cancel_requested",
              "stitching",
              "committing",
            ]),
          ),
        });
        return row === undefined ? null : toTranslationJobRecord(row);
      },
      updateTranslationJobStatus: async (jobId, status, patch) => {
        await db
          .update(schema.translationJobs)
          .set({
            status,
            chunkCount: patch.chunkCount,
            outputPath: patch.outputPath,
            outputHash: patch.outputHash,
            error: serializeTranslationError(patch.error),
            completedAt: patch.completedAt,
            updatedAt: patch.updatedAt,
          })
          .where(eq(schema.translationJobs.jobId, jobId))
          .run();
      },
      transitionTranslationJobStatus: async (jobId, expectedStatus, status, patch) => {
        const updated = await db
          .update(schema.translationJobs)
          .set({
            status,
            chunkCount: patch.chunkCount,
            outputPath: patch.outputPath,
            outputHash: patch.outputHash,
            error: serializeTranslationError(patch.error),
            completedAt: patch.completedAt,
            updatedAt: patch.updatedAt,
          })
          .where(
            and(
              eq(schema.translationJobs.jobId, jobId),
              eq(schema.translationJobs.status, expectedStatus),
            ),
          )
          .returning({ jobId: schema.translationJobs.jobId })
          .get();
        return updated !== undefined;
      },
      claimTranslationJob: async (jobId, expectedStatus, updatedAt) => {
        const updated = await db
          .update(schema.translationJobs)
          .set({
            status: "running",
            updatedAt,
          })
          .where(
            and(
              eq(schema.translationJobs.jobId, jobId),
              eq(schema.translationJobs.status, expectedStatus),
            ),
          )
          .returning({ jobId: schema.translationJobs.jobId })
          .get();
        return updated !== undefined;
      },
      cancelPendingTranslationJob: async (jobId, updatedAt) => {
        const updated = await db
          .update(schema.translationJobs)
          .set({
            status: "canceled",
            updatedAt,
            completedAt: updatedAt,
          })
          .where(
            and(
              eq(schema.translationJobs.jobId, jobId),
              eq(schema.translationJobs.status, "pending"),
            ),
          )
          .returning({ jobId: schema.translationJobs.jobId })
          .get();
        return updated !== undefined;
      },
      requestRunningTranslationJobCancellation: async (jobId, updatedAt) => {
        const updated = await db
          .update(schema.translationJobs)
          .set({
            status: "cancel_requested",
            updatedAt,
          })
          .where(
            and(
              eq(schema.translationJobs.jobId, jobId),
              eq(schema.translationJobs.status, "running"),
            ),
          )
          .returning({ jobId: schema.translationJobs.jobId })
          .get();
        return updated !== undefined;
      },
      markTranslationUnavailable: async (jobId, reason, updatedAt) => {
        await db
          .update(schema.translationJobs)
          .set({
            status: "unavailable",
            outputPath: null,
            error: serializeTranslationError({
              code: "translation_unavailable",
              message:
                "The translated output is no longer available. Start a new translation.",
              action: "start_fresh_translation",
              reason,
            }),
            updatedAt,
          })
          .where(eq(schema.translationJobs.jobId, jobId))
          .run();
      },
      insertTranslationChunks: async (jobId, chunks) => {
        if (chunks.length === 0) {
          return;
        }

        await db
          .insert(schema.translationChunks)
          .values(toNewTranslationChunks(jobId, chunks))
          .run();
      },
      getTranslationChunks: async (jobId) => {
        const rows = await db.query.translationChunks.findMany({
          where: eq(schema.translationChunks.jobId, jobId),
          orderBy: [asc(schema.translationChunks.chunkIndex)],
        });
        return rows.map(toTranslationChunkRecord);
      },
      updateTranslationChunk: async (jobId, chunkIndex, patch) => {
        await db
          .update(schema.translationChunks)
          .set({
            status: patch.status,
            retryCount: patch.retryCount,
            projectionSpansJson: patch.projectionSpansJson,
            translatedMarkdown: patch.translatedMarkdown,
            translatedHash: patch.translatedHash,
            error: serializeTranslationError(patch.error),
            updatedAt: patch.updatedAt,
          })
          .where(
            and(
              eq(schema.translationChunks.jobId, jobId),
              eq(schema.translationChunks.chunkIndex, chunkIndex),
            ),
          )
          .run();
      },
      purgeCompletedTranslationChunks: async (jobId, updatedAt) => {
        await db
          .update(schema.translationChunks)
          .set({
            status: "purged",
            projectionSpansJson: null,
            translatedMarkdown: null,
            updatedAt,
          })
          .where(
            and(
              eq(schema.translationChunks.jobId, jobId),
              eq(schema.translationChunks.status, "complete"),
            ),
          )
          .run();
      },
      countTranslationChunksByStatus: async (jobId) => {
        const counts = createEmptyTranslationChunkCounts();
        const rows = await db
          .select({
            status: schema.translationChunks.status,
            count: sql<number>`count(*)`,
          })
          .from(schema.translationChunks)
          .where(eq(schema.translationChunks.jobId, jobId))
          .groupBy(schema.translationChunks.status);
        for (const row of rows) {
          counts[row.status] = Number(row.count);
        }
        return counts;
      },
      deleteProjectionSpansForJob: async (jobId) => {
        await db
          .delete(schema.translationProjectionSpans)
          .where(eq(schema.translationProjectionSpans.jobId, jobId))
          .run();
      },
      listCurrentProjectionSpans: async (input) => {
        const rows = await db.query.translationProjectionSpans.findMany({
          where: and(
            eq(schema.translationProjectionSpans.memoryId, input.memoryId),
            eq(schema.translationProjectionSpans.langCode, input.langCode),
            eq(schema.translationProjectionSpans.sourceHash, input.sourceHash),
            eq(schema.translationProjectionSpans.outputHash, input.outputHash),
          ),
          orderBy: [asc(schema.translationProjectionSpans.spanIndex)],
        });
        return rows.map(toTranslationProjectionSpanRecord);
      },
      replaceProjectionSpansForJob: async (jobId, spans) => {
        const mismatched = spans.find((span) => span.jobId !== jobId);
        if (mismatched !== undefined) {
          throw new MemoryRepositoryError(
            "Cannot replace projection spans for a different translation job.",
          );
        }

        db.transaction((tx) => {
          tx
            .delete(schema.translationProjectionSpans)
            .where(eq(schema.translationProjectionSpans.jobId, jobId))
            .run();
          if (spans.length > 0) {
            tx.insert(schema.translationProjectionSpans).values(spans).run();
          }
        });
      },
      getTranslationTargetLanguage: async () => {
        const settings = await db.query.appSettings.findFirst({
          where: eq(schema.appSettings.id, "default"),
        });
        return settings?.translationTargetLanguage ?? null;
      },
      setTranslationTargetLanguage: async (langCode, updatedAt) => {
        await getOrCreateSettings(db, updatedAt);
        await db
          .update(schema.appSettings)
          .set({
            translationTargetLanguage: langCode,
            updatedAt,
          })
          .where(eq(schema.appSettings.id, "default"))
          .run();
      },
    },
    settings: {
      getSettings: async (now) => getOrCreateSettings(db, now),
      updateTranslationDefaults: async (input) =>
        updateSettingsTranslationDefaults(db, input),
      updateTranslationTargetLanguage: async (input) =>
        updateSettingsTranslationDefaults(db, input),
      updateCodexTranslationDefaults: async (input) =>
        updateSettingsTranslationDefaults(db, input),
    },
  };
}

function hasSameBackupFailsafeAlertContent(
  left: BackupFailsafeAlert,
  right: BackupFailsafeAlert,
) {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.severity === right.severity &&
    left.message === right.message &&
    left.previousProjectPath === right.previousProjectPath &&
    left.previousStorePath === right.previousStorePath &&
    left.currentProjectPath === right.currentProjectPath &&
    left.currentStorePath === right.currentStorePath &&
    left.gitRemote === right.gitRemote &&
    left.gitRemoteUrl === right.gitRemoteUrl &&
    left.gitBranch === right.gitBranch &&
    left.error === right.error
  );
}

function selectFlashbackBrowseRows(db: TraumaDatabase) {
  return db
    .select({
      id: schema.flashbacks.id,
      memoryId: schema.flashbacks.memoryId,
      memoryTitle: schema.memories.title,
      variantKind: schema.flashbacks.variantKind,
      langCode: schema.flashbacks.langCode,
      translationOutputHash: schema.flashbacks.translationOutputHash,
      text: schema.flashbacks.text,
      prefix: schema.flashbacks.prefix,
      suffix: schema.flashbacks.suffix,
      startOffset: schema.flashbacks.startOffset,
      endOffset: schema.flashbacks.endOffset,
      contentHash: schema.flashbacks.contentHash,
      createdAt: schema.flashbacks.createdAt,
    })
    .from(schema.flashbacks)
    .innerJoin(
      schema.memories,
      eq(schema.flashbacks.memoryId, schema.memories.id),
    );
}

function formatFlashbackBrowseRow(row: {
  id: string;
  memoryId: string;
  memoryTitle: string;
  variantKind: "source" | "translation";
  langCode: SupportedLanguageCode | null;
  translationOutputHash: string | null;
  text: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  contentHash: string | null;
  createdAt: Date | number;
}): FlashbackBrowseRow {
  return {
    ...row,
    createdAt: formatDateTime(row.createdAt),
  };
}

async function listMemoryBrowsePage(
  db: TraumaDatabase,
  input: ListMemoryBrowsePageInput,
): Promise<MemoryBrowsePageResult> {
  if (input.readState === "both") {
    return { rows: [], nextCursor: null };
  }

  const now = input.now ?? new Date();
  const hasShelfTtl =
    input.lane === "shelf" &&
    input.includeArchive !== true &&
    typeof input.shelfTtlDays === "number" &&
    Number.isFinite(input.shelfTtlDays) &&
    input.shelfTtlDays > 0;
  const shelfExpiryCutoffMs = hasShelfTtl
    ? now.getTime() - (input.shelfTtlDays as number) * 86_400_000
    : null;

  if (
    hasShelfTtl &&
    shelfExpiryCutoffMs !== null &&
    input.shelfExpiryAction === "soft-archive"
  ) {
    await db
      .update(schema.memories)
      .set({
        triageState: "archive",
        triageChangedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.memories.triageState, "shelf"),
          sql`${schema.memories.triageChangedAt} < ${shelfExpiryCutoffMs}`,
        ),
      )
      .run();
  }

  const sort = input.sort ?? "recent";
  const limit = normalizeBrowseLimit(input.limit);
  const orderByClauses =
    sort === "last_opened"
      ? [
          sql`(${schema.memories.lastOpenedAt} is null) asc`,
          desc(schema.memories.lastOpenedAt),
          desc(schema.memories.createdAt),
          desc(schema.memories.id),
        ]
      : [desc(schema.memories.createdAt), desc(schema.memories.id)];

  const fetchedRows = await db
    .select({
      id: schema.memories.id,
      title: schema.memories.title,
      url: schema.memories.url,
      description: schema.memories.description,
      createdAt: schema.memories.createdAt,
      read: schema.memories.read,
      extractionStatus: schema.memories.extractionStatus,
      triageState: schema.memories.triageState,
      triageChangedAt: schema.memories.triageChangedAt,
      lastPosition: schema.memories.lastPosition,
      lastOpenedAt: schema.memories.lastOpenedAt,
      wordCount: schema.memories.wordCount,
    })
    .from(schema.memories)
    .where(buildMemoryBrowsePageWhere(input))
    .orderBy(...orderByClauses)
    .limit(limit + 1);

  const pageRows = fetchedRows.slice(0, limit);
  const lastPageRow = pageRows[pageRows.length - 1];
  const nextCursor: MemoryBrowseCursor | null =
    fetchedRows.length > limit && lastPageRow !== undefined
      ? sort === "last_opened"
        ? {
            createdAt: lastPageRow.createdAt,
            id: lastPageRow.id,
            lastOpenedAt: lastPageRow.lastOpenedAt,
          }
        : { createdAt: lastPageRow.createdAt, id: lastPageRow.id }
      : null;
  const memoryIds = pageRows.map((row) => row.id);
  const [categoriesByMemoryId, tagsByMemoryId] = await Promise.all([
    listBrowsePageCategoriesByMemoryId(db, memoryIds),
    listBrowsePageTagsByMemoryId(db, memoryIds),
  ]);

  return {
    rows: pageRows.map((memory) => {
      const row: MemoryBrowsePageRow = {
        id: memory.id,
        title: memory.title,
        url: memory.url,
        description: memory.description ?? "",
        capturedAt: formatDate(memory.createdAt),
        read: memory.read,
        extractionStatus: memory.extractionStatus,
        triageState: memory.triageState,
        triageChangedAt: formatDateTime(memory.triageChangedAt),
        lastPosition: parseMemoryLastPosition(memory.lastPosition),
        lastOpenedAt:
          memory.lastOpenedAt !== null
            ? formatDateTime(memory.lastOpenedAt)
            : null,
        wordCount: memory.wordCount ?? null,
        categories: categoriesByMemoryId.get(memory.id) ?? [],
        tags: tagsByMemoryId.get(memory.id) ?? [],
      };
      if (hasShelfTtl && shelfExpiryCutoffMs !== null) {
        row.shelfExpired =
          memory.triageChangedAt.getTime() < shelfExpiryCutoffMs;
      }
      return row;
    }),
    nextCursor,
  };
}

function buildMemoryBrowsePageWhere(
  input: ListMemoryBrowsePageInput,
): SQL | undefined {
  const filters: SQL[] = [];

  if (input.cursor !== null) {
    const cursorCreatedAt = input.cursor.createdAt.getTime();
    if (input.sort === "last_opened") {
      if (
        input.cursor.lastOpenedAt !== undefined &&
        input.cursor.lastOpenedAt !== null
      ) {
        const cursorLastOpenedAt = input.cursor.lastOpenedAt.getTime();
        filters.push(
          sql`(
            (${schema.memories.lastOpenedAt} is not null and (
              ${schema.memories.lastOpenedAt} < ${cursorLastOpenedAt}
              or (${schema.memories.lastOpenedAt} = ${cursorLastOpenedAt} and (
                ${schema.memories.createdAt} < ${cursorCreatedAt}
                or (${schema.memories.createdAt} = ${cursorCreatedAt} and ${schema.memories.id} < ${input.cursor.id})
              ))
            ))
            or ${schema.memories.lastOpenedAt} is null
          )`,
        );
      } else {
        filters.push(
          sql`(${schema.memories.lastOpenedAt} is null and (${schema.memories.createdAt} < ${cursorCreatedAt} or (${schema.memories.createdAt} = ${cursorCreatedAt} and ${schema.memories.id} < ${input.cursor.id})))`,
        );
      }
    } else {
      filters.push(
        sql`(${schema.memories.createdAt} < ${cursorCreatedAt} or (${schema.memories.createdAt} = ${cursorCreatedAt} and ${schema.memories.id} < ${input.cursor.id}))`,
      );
    }
  }

  if (input.includeArchive === true) {
    filters.push(eq(schema.memories.triageState, "archive"));
  } else if (input.lane !== undefined) {
    filters.push(eq(schema.memories.triageState, input.lane));
  }

  if (input.readState === "read") {
    filters.push(eq(schema.memories.read, true));
  } else if (input.readState === "unread") {
    filters.push(eq(schema.memories.read, false));
  }

  if (input.categoryId.length > 0) {
    filters.push(memoryHasCategoryId(input.categoryId));
  }

  if (input.tagId.length > 0) {
    filters.push(memoryHasTagId(input.tagId));
  }

  if (input.flashbackId.length > 0) {
    filters.push(memoryHasFlashbackId(input.flashbackId));
  }

  for (const term of input.searchTerms.map(normalizeBrowseSearchValue)) {
    if (term.length > 0) {
      filters.push(memoryMatchesFreeSearchTerm(term));
    }
  }

  for (const field of input.searchFields) {
    for (const value of field.values.map(normalizeBrowseSearchValue)) {
      if (value.length > 0) {
        filters.push(memoryMatchesFieldSearchValue(field.field, value));
      }
    }
  }

  return and(...filters);
}

export function buildFlashbackBrowseCursorWhere(
  cursor: FlashbackBrowseCursor | null,
): SQL | undefined {
  if (cursor === null) {
    return undefined;
  }

  return sql`(${schema.flashbacks.createdAt}, ${schema.flashbacks.id}) < (${
    sql.param(cursor.createdAt, schema.flashbacks.createdAt)
  }, ${sql.param(cursor.id, schema.flashbacks.id)})`;
}

export function buildMomentBrowseCursorWhere(
  cursor: MomentBrowseCursor | null,
): SQL | undefined {
  if (cursor === null) {
    return undefined;
  }

  return sql`(${schema.moments.createdAt}, ${schema.moments.id}) < (${
    sql.param(cursor.createdAt, schema.moments.createdAt)
  }, ${sql.param(cursor.id, schema.moments.id)})`;
}

function memoryHasCategoryId(categoryId: string): SQL {
  return sql`exists (
    select 1 from ${schema.memoryCategories}
    where ${schema.memoryCategories.memoryId} = ${schema.memories.id}
      and ${schema.memoryCategories.categoryId} = ${categoryId}
  )`;
}

function memoryHasTagId(tagId: string): SQL {
  return sql`exists (
    select 1 from ${schema.memoryTags}
    where ${schema.memoryTags.memoryId} = ${schema.memories.id}
      and ${schema.memoryTags.tagId} = ${tagId}
  )`;
}

function memoryHasFlashbackId(flashbackId: string): SQL {
  return sql`exists (
    select 1 from ${schema.flashbacks}
    where ${schema.flashbacks.memoryId} = ${schema.memories.id}
      and ${schema.flashbacks.id} = ${flashbackId}
  )`;
}

function memoryMatchesFreeSearchTerm(term: string): SQL {
  return (
    or(
      likeInsensitive(schema.memories.title, term),
      likeInsensitive(schema.memories.url, term),
      likeInsensitive(schema.memories.description, term),
      memoryHasCategoryNameLike(term),
      memoryHasTagNameLike(term),
      memoryHasFlashbackTextLike(term),
      memoryMatchesSearchFts(term),
    ) ?? sql`0 = 1`
  );
}

function memoryMatchesSearchFts(term: string): SQL {
  const clauses: SQL[] = [];
  const sanitized = sanitizeFtsQuery(term);
  if (sanitized.length > 0) {
    clauses.push(
      sql`${schema.memories.id} in (
        select memory_id from memory_search_fts
        where memory_search_fts match ${sanitized}
      )`,
    );
  }
  if (containsCjkCharacters(term)) {
    const likePattern = `%${escapeSqlLikeValue(term)}%`;
    clauses.push(
      sql`${schema.memories.id} in (
        select memory_id from memory_search_fts
        where lower(body_text) like ${likePattern} escape '\\'
      )`,
    );
  }
  return or(...clauses) ?? sql`0 = 1`;
}

function memoryMatchesFieldSearchValue(
  field: MemoryBrowseSearchField,
  value: string,
): SQL {
  switch (field) {
    case "title":
      return likeInsensitive(schema.memories.title, value);
    case "url":
      return likeInsensitive(schema.memories.url, value);
    case "tag":
      return memoryHasTagName(value);
    case "category":
      return memoryHasCategoryName(value);
    case "flashback":
      return memoryHasFlashbackTextLike(value);
  }
}

function memoryHasCategoryName(value: string): SQL {
  return sql`exists (
    select 1 from ${schema.memoryCategories}
    inner join ${schema.categories}
      on ${schema.categories.id} = ${schema.memoryCategories.categoryId}
    where ${schema.memoryCategories.memoryId} = ${schema.memories.id}
      and lower(${schema.categories.name}) = ${value}
  )`;
}

function memoryHasTagName(value: string): SQL {
  return sql`exists (
    select 1 from ${schema.memoryTags}
    inner join ${schema.tags}
      on ${schema.tags.id} = ${schema.memoryTags.tagId}
    where ${schema.memoryTags.memoryId} = ${schema.memories.id}
      and lower(${schema.tags.name}) = ${value}
  )`;
}

function memoryHasCategoryNameLike(value: string): SQL {
  return sql`exists (
    select 1 from ${schema.memoryCategories}
    inner join ${schema.categories}
      on ${schema.categories.id} = ${schema.memoryCategories.categoryId}
    where ${schema.memoryCategories.memoryId} = ${schema.memories.id}
      and ${likeInsensitive(schema.categories.name, value)}
  )`;
}

function memoryHasTagNameLike(value: string): SQL {
  return sql`exists (
    select 1 from ${schema.memoryTags}
    inner join ${schema.tags}
      on ${schema.tags.id} = ${schema.memoryTags.tagId}
    where ${schema.memoryTags.memoryId} = ${schema.memories.id}
      and ${likeInsensitive(schema.tags.name, value)}
  )`;
}

function memoryHasFlashbackTextLike(value: string): SQL {
  return sql`exists (
    select 1 from ${schema.flashbacks}
    where ${schema.flashbacks.memoryId} = ${schema.memories.id}
      and (
        ${likeInsensitive(schema.flashbacks.text, value)}
        or ${likeInsensitive(schema.flashbacks.prefix, value)}
        or ${likeInsensitive(schema.flashbacks.suffix, value)}
      )
  )`;
}

function likeInsensitive(
  column:
    | typeof schema.memories.title
    | typeof schema.memories.url
    | typeof schema.memories.description
    | typeof schema.categories.name
    | typeof schema.tags.name
    | typeof schema.flashbacks.text
    | typeof schema.flashbacks.prefix
    | typeof schema.flashbacks.suffix,
  value: string,
): SQL {
  return sql`lower(${column}) like ${`%${escapeSqlLikeValue(value)}%`} escape '\\'`;
}

function escapeSqlLikeValue(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function normalizeBrowseSearchValue(value: string): string {
  return value.trim().toLowerCase();
}

async function listBrowsePageCategoriesByMemoryId(
  db: TraumaDatabase,
  memoryIds: string[],
): Promise<Map<string, { id: string; name: string }[]>> {
  const grouped = createEmptyTaxonomyMap(memoryIds);
  if (memoryIds.length === 0) {
    return grouped;
  }

  const rows = await db
    .select({
      memoryId: schema.memoryCategories.memoryId,
      id: schema.categories.id,
      name: schema.categories.name,
    })
    .from(schema.memoryCategories)
    .innerJoin(
      schema.categories,
      eq(schema.categories.id, schema.memoryCategories.categoryId),
    )
    .where(inArray(schema.memoryCategories.memoryId, memoryIds))
    .orderBy(asc(schema.categories.name), asc(schema.categories.id));

  for (const row of rows) {
    grouped.get(row.memoryId)?.push({ id: row.id, name: row.name });
  }

  return grouped;
}

async function listBrowsePageTagsByMemoryId(
  db: TraumaDatabase,
  memoryIds: string[],
): Promise<Map<string, { id: string; name: string }[]>> {
  const grouped = createEmptyTaxonomyMap(memoryIds);
  if (memoryIds.length === 0) {
    return grouped;
  }

  const rows = await db
    .select({
      memoryId: schema.memoryTags.memoryId,
      id: schema.tags.id,
      name: schema.tags.name,
    })
    .from(schema.memoryTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.memoryTags.tagId))
    .where(inArray(schema.memoryTags.memoryId, memoryIds))
    .orderBy(asc(schema.tags.name), asc(schema.tags.id));

  for (const row of rows) {
    grouped.get(row.memoryId)?.push({ id: row.id, name: row.name });
  }

  return grouped;
}

function createEmptyTaxonomyMap(
  memoryIds: string[],
): Map<string, { id: string; name: string }[]> {
  return new Map(memoryIds.map((memoryId) => [memoryId, []]));
}

function listFlashbacksForMemoryVariant(
  db: TraumaDatabase,
  input: {
    memoryId: string;
    variant: FlashbackVariant;
  },
): Promise<Flashback[]> {
  return db.query.flashbacks.findMany({
    where: flashbackVariantWhere(input.memoryId, input.variant),
    orderBy: [asc(schema.flashbacks.startOffset)],
  });
}

async function replaceFlashbacksForMemoryVariant(
  db: TraumaDatabase,
  input: {
    memoryId: string;
    variant: FlashbackVariant;
    flashbacks: Flashback[];
  },
): Promise<Flashback[]> {
  const columns = toFlashbackVariantColumns(input.variant);
  const mismatchedRow = input.flashbacks.find(
    (flashback) =>
      flashback.memoryId !== input.memoryId ||
      flashback.variantKind !== columns.variantKind ||
      flashback.langCode !== columns.langCode ||
      flashback.translationOutputHash !== columns.translationOutputHash,
  );
  if (mismatchedRow !== undefined) {
    throw new MemoryRepositoryError(
      "Cannot replace flashbacks for one memory variant with rows from another memory variant.",
    );
  }

  db.transaction((tx) => {
    tx
      .delete(schema.flashbacks)
      .where(flashbackVariantWhere(input.memoryId, input.variant))
      .run();

    if (input.flashbacks.length > 0) {
      tx.insert(schema.flashbacks).values(input.flashbacks).run();
    }
  });

  return input.flashbacks;
}

function flashbackVariantWhere(memoryId: string, variant: FlashbackVariant) {
  const columns = toFlashbackVariantColumns(variant);
  return and(
    eq(schema.flashbacks.memoryId, memoryId),
    eq(schema.flashbacks.variantKind, columns.variantKind),
    columns.langCode === null
      ? isNull(schema.flashbacks.langCode)
      : eq(schema.flashbacks.langCode, columns.langCode),
    columns.translationOutputHash === null
      ? isNull(schema.flashbacks.translationOutputHash)
      : eq(schema.flashbacks.translationOutputHash, columns.translationOutputHash),
  );
}

async function getOrCreateSettings(
  db: TraumaDatabase,
  now: Date,
): Promise<AppSettings> {
  const existing = await db.query.appSettings.findFirst({
    where: eq(schema.appSettings.id, "default"),
  });
  if (existing !== undefined) {
    return existing;
  }

  const settings = {
    id: "default",
    translationTargetLanguage: DEFAULT_TRANSLATION_TARGET_LANGUAGE,
    codexTranslationModel: null,
    codexTranslationReasoningEffort: null,
    createdAt: now,
    updatedAt: now,
  } satisfies typeof schema.appSettings.$inferInsert;
  await db
    .insert(schema.appSettings)
    .values(settings)
    .onConflictDoNothing({ target: schema.appSettings.id })
    .run();

  const current = await db.query.appSettings.findFirst({
    where: eq(schema.appSettings.id, "default"),
  });
  if (current === undefined) {
    throw new MemoryRepositoryError("Cannot initialize app settings.");
  }

  return current;
}

async function updateSettingsTranslationDefaults(
  db: TraumaDatabase,
  input: {
    language?: SupportedLanguageCode;
    model?: string | null;
    reasoningEffort?: CodexReasoningEffort | null;
    updatedAt: Date;
  },
): Promise<AppSettings> {
  await getOrCreateSettings(db, input.updatedAt);
  const values: {
    translationTargetLanguage?: SupportedLanguageCode;
    codexTranslationModel?: string | null;
    codexTranslationReasoningEffort?: CodexReasoningEffort | null;
    updatedAt: Date;
  } = {
    updatedAt: input.updatedAt,
  };
  if (input.language !== undefined) {
    values.translationTargetLanguage = input.language;
  }
  if (input.model !== undefined) {
    values.codexTranslationModel = input.model;
  }
  if (input.reasoningEffort !== undefined) {
    values.codexTranslationReasoningEffort = input.reasoningEffort;
  }
  const updated = await db
    .update(schema.appSettings)
    .set(values)
    .where(eq(schema.appSettings.id, "default"))
    .returning()
    .get();
  if (updated === undefined) {
    throw new MemoryRepositoryError("Cannot update app settings.");
  }
  return updated;
}

function toNewTranslationJob(
  input: CreateTranslationJobInput,
): NewTranslationJob {
  return {
    jobId: input.jobId,
    memoryId: input.memoryId,
    langCode: input.langCode,
    sourceHash: input.sourceHash,
    model: input.model,
    reasoningEffort: input.reasoningEffort ?? null,
    promptPolicyVersion: input.promptPolicyVersion,
    chunkerVersion: input.chunkerVersion,
    status: "pending",
    chunkCount: input.chunkCount,
    outputPath: null,
    outputHash: null,
    error: null,
    completedAt: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function toNewTranslationChunks(
  jobId: string,
  chunks: InsertTranslationChunkInput[],
): NewTranslationChunk[] {
  return chunks.map((chunk) => ({
    jobId,
    chunkIndex: chunk.chunkIndex,
    sourceChunkHash: chunk.sourceChunkHash,
    blockIdsJson: serializeBlockIds(chunk.blockIds),
    status: chunk.status,
    retryCount: 0,
    translatedMarkdown: null,
    translatedHash: null,
    error: null,
    createdAt: chunk.now,
    updatedAt: chunk.now,
  }));
}

function toTranslationJobRecord(row: TranslationJob): TranslationJobRecord {
  return {
    ...row,
    error: parseTranslationError(row.error),
  };
}

function toTranslationChunkRecord(
  row: TranslationChunk,
): TranslationChunkRecord {
  const { blockIdsJson, error, ...rest } = row;
  return {
    ...rest,
    blockIds: parseBlockIds(blockIdsJson),
    error: parseTranslationError(error),
  };
}

function toTranslationProjectionSpanRecord(
  row: TranslationProjectionSpanRow,
): TranslationProjectionSpan {
  return row;
}

function serializeBlockIds(blockIds: string[]): string {
  return JSON.stringify(blockIds);
}

function parseBlockIds(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  if (
    Array.isArray(parsed) &&
    parsed.every((item) => typeof item === "string")
  ) {
    return parsed;
  }

  throw new MemoryRepositoryError("Invalid translation block ids.");
}

function serializeTranslationError(
  error: TranslationPersistedError | null | undefined,
): string | null | undefined {
  if (error === undefined || error === null) {
    return error;
  }

  return JSON.stringify(error);
}

function parseTranslationError(
  value: string | null,
): TranslationPersistedError | null {
  if (value === null) {
    return null;
  }

  const parsed: unknown = JSON.parse(value);
  if (!isTranslationPersistedError(parsed)) {
    throw new MemoryRepositoryError("Invalid persisted translation error.");
  }
  return parsed;
}

function isTranslationPersistedError(
  value: unknown,
): value is TranslationPersistedError {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;
  return (
    typeof record.code === "string" &&
    typeof record.message === "string" &&
    (record.action === undefined || typeof record.action === "string") &&
    (record.reason === undefined || typeof record.reason === "string") &&
    (
      record.diagnostics === undefined ||
      (
        Array.isArray(record.diagnostics) &&
        record.diagnostics.every(isTranslationValidationDiagnostic)
      )
    )
  );
}

function isTranslationValidationDiagnostic(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    hasOnlyKeys(record, TRANSLATION_VALIDATION_DIAGNOSTIC_KEYS) &&
    isTranslationValidationDiagnosticKind(record.kind) &&
    typeof record.message === "string" &&
    isSafeDiagnosticText(record.message) &&
    (record.chunkIndex === undefined || Number.isSafeInteger(record.chunkIndex)) &&
    (record.segmentId === undefined || typeof record.segmentId === "string") &&
    (record.blockId === undefined || typeof record.blockId === "string") &&
    isOptionalDiagnosticEntry(record.sourceEntry) &&
    isOptionalDiagnosticEntry(record.translatedEntry) &&
    isOptionalDiagnosticEntry(record.protectedSpan)
  );
}

function isOptionalDiagnosticEntry(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    hasOnlyKeys(record, TRANSLATION_DIAGNOSTIC_ENTRY_KEYS) &&
    typeof record.kind === "string" &&
    isSafeDiagnosticText(record.kind) &&
    typeof record.valuePreview === "string" &&
    isSafeDiagnosticText(record.valuePreview)
  );
}

function isSafeDiagnosticText(value: string): boolean {
  return value.length <= 512 && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value);
}

const TRANSLATION_VALIDATION_DIAGNOSTIC_KEYS = new Set([
  "kind",
  "message",
  "chunkIndex",
  "segmentId",
  "blockId",
  "sourceEntry",
  "translatedEntry",
  "protectedSpan",
]);

const TRANSLATION_DIAGNOSTIC_ENTRY_KEYS = new Set([
  "kind",
  "valuePreview",
]);

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): boolean {
  return Object.keys(record).every((key) => allowedKeys.has(key));
}

function isTranslationValidationDiagnosticKind(
  value: unknown,
): value is TranslationValidationDiagnostic["kind"] {
  return value === "markdown_structure" ||
    value === "protected_span" ||
    value === "segment_schema" ||
    value === "segment_length_ratio" ||
    value === "projection";
}

function createEmptyTranslationChunkCounts(): Record<TranslationChunkStatus, number> {
  return Object.fromEntries(
    TRANSLATION_CHUNK_STATUSES.map((status) => [status, 0]),
  ) as Record<TranslationChunkStatus, number>;
}

async function requireTagByName(db: TraumaDatabase, name: string): Promise<Tag> {
  const tag = await findTagByName(db, name);
  if (tag === undefined) {
    throw new MemoryRepositoryError(`Cannot find tag after create: ${name}`);
  }
  return tag;
}

async function requireCategoryByName(
  db: TraumaDatabase,
  name: string,
): Promise<Category> {
  const category = await findCategoryByName(db, name);
  if (category === undefined) {
    throw new MemoryRepositoryError(`Cannot find category after create: ${name}`);
  }
  return category;
}

async function findTagByName(
  db: TraumaDatabase,
  name: string,
): Promise<Tag | undefined> {
  const exactName = normalizeTaxonomyLookupName(name);
  return (
    (await db.query.tags.findFirst({
      where: eq(schema.tags.name, exactName),
    })) ??
    (await db.query.tags.findFirst({
      where: taxonomyNameEquals(schema.tags.name, exactName),
    }))
  );
}

async function findCategoryByName(
  db: TraumaDatabase,
  name: string,
): Promise<Category | undefined> {
  const exactName = normalizeTaxonomyLookupName(name);
  return (
    (await db.query.categories.findFirst({
      where: eq(schema.categories.name, exactName),
    })) ??
    (await db.query.categories.findFirst({
      where: taxonomyNameEquals(schema.categories.name, exactName),
    }))
  );
}

function taxonomyNameEquals(
  column: typeof schema.tags.name | typeof schema.categories.name,
  name: string,
) {
  const normalizedName = normalizeTaxonomyLookupName(name);
  return or(
    eq(column, normalizedName),
    sql`lower(${column}) = ${foldAsciiTaxonomyLookupName(normalizedName)}`,
  );
}

function normalizeTaxonomyLookupName(name: string): string {
  return name.trim();
}

function foldAsciiTaxonomyLookupName(name: string): string {
  return name.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

async function assertMemoryExists(
  db: TraumaDatabase,
  memoryId: string,
  action:
    | "attach category to"
    | "attach tag to"
    | "create translation for"
    | "detach category from"
    | "detach tag from",
): Promise<void> {
  const memory = await db.query.memories.findFirst({
    columns: {
      id: true,
    },
    where: eq(schema.memories.id, memoryId),
  });
  if (memory === undefined) {
    throw new MemoryRepositoryError(`Cannot ${action} missing memory: ${memoryId}`);
  }
}

async function assertTagExists(db: TraumaDatabase, tagId: string): Promise<void> {
  const tag = await db.query.tags.findFirst({
    columns: {
      id: true,
    },
    where: eq(schema.tags.id, tagId),
  });
  if (tag === undefined) {
    throw new MemoryRepositoryError(`Cannot attach missing tag: ${tagId}`);
  }
}

async function requireTagById(
  db: TraumaDatabase,
  tagId: string,
): Promise<Tag> {
  const tag = await db.query.tags.findFirst({
    where: eq(schema.tags.id, tagId),
  });
  if (tag === undefined) {
    throw new MemoryRepositoryError(`Cannot attach missing tag: ${tagId}`);
  }

  return tag;
}

async function findAttachedTagByName(
  db: TraumaDatabase,
  memoryId: string,
  name: string,
): Promise<Tag | undefined> {
  const exactName = normalizeTaxonomyLookupName(name);
  const exact = db
    .select({
      id: schema.tags.id,
      name: schema.tags.name,
      createdAt: schema.tags.createdAt,
      updatedAt: schema.tags.updatedAt,
    })
    .from(schema.tags)
    .innerJoin(schema.memoryTags, eq(schema.tags.id, schema.memoryTags.tagId))
    .where(
      and(
        eq(schema.memoryTags.memoryId, memoryId),
        eq(schema.tags.name, exactName),
      ),
    )
    .get();
  if (exact !== undefined) {
    return exact;
  }

  return db
    .select({
      id: schema.tags.id,
      name: schema.tags.name,
      createdAt: schema.tags.createdAt,
      updatedAt: schema.tags.updatedAt,
    })
    .from(schema.tags)
    .innerJoin(schema.memoryTags, eq(schema.tags.id, schema.memoryTags.tagId))
    .where(
      and(
        eq(schema.memoryTags.memoryId, memoryId),
        taxonomyNameEquals(schema.tags.name, name),
      ),
    )
    .get();
}

function requireValidTagName(name: string): string {
  const validation = validateTagName(name);
  if (!validation.ok) {
    throw new MemoryRepositoryError(validation.error);
  }

  return validation.name;
}

async function assertCategoryExists(
  db: TraumaDatabase,
  categoryId: string,
): Promise<void> {
  const category = await db.query.categories.findFirst({
    columns: {
      id: true,
    },
    where: eq(schema.categories.id, categoryId),
  });
  if (category === undefined) {
    throw new MemoryRepositoryError(`Cannot attach missing category: ${categoryId}`);
  }
}

async function listTagsForBrowse(db: TraumaDatabase): Promise<TaxonomyBrowseRow[]> {
  const rows = await db
    .select({
      id: schema.tags.id,
      name: schema.tags.name,
      memoryCount: sql<number>`count(${schema.memoryTags.memoryId})`,
      lastAssignedAt: sql<Date | number | null>`max(${schema.memoryTags.updatedAt})`,
    })
    .from(schema.tags)
    .leftJoin(schema.memoryTags, eq(schema.tags.id, schema.memoryTags.tagId))
    .groupBy(schema.tags.id, schema.tags.name)
    .orderBy(
      desc(sql`count(${schema.memoryTags.memoryId})`),
      desc(sql`max(${schema.memoryTags.updatedAt})`),
      asc(schema.tags.name),
    );

  return rows.map(formatTaxonomyBrowseRow);
}

async function listCategoriesForBrowse(
  db: TraumaDatabase,
): Promise<TaxonomyBrowseRow[]> {
  const rows = await db
    .select({
      id: schema.categories.id,
      name: schema.categories.name,
      memoryCount: sql<number>`count(${schema.memoryCategories.memoryId})`,
      lastAssignedAt: sql<Date | number | null>`max(${schema.memoryCategories.updatedAt})`,
    })
    .from(schema.categories)
    .leftJoin(
      schema.memoryCategories,
      eq(schema.categories.id, schema.memoryCategories.categoryId),
    )
    .groupBy(schema.categories.id, schema.categories.name)
    .orderBy(
      desc(sql`count(${schema.memoryCategories.memoryId})`),
      desc(sql`max(${schema.memoryCategories.updatedAt})`),
      asc(schema.categories.name),
    );

  return rows.map(formatTaxonomyBrowseRow);
}

function formatTaxonomyBrowseRow(row: {
  id: string;
  name: string;
  memoryCount: number;
  lastAssignedAt: Date | number | null;
}): TaxonomyBrowseRow {
  return {
    id: row.id,
    name: row.name,
    memoryCount: row.memoryCount,
    lastAssignedAt:
      row.lastAssignedAt === null ? null : formatDateTime(row.lastAssignedAt),
  };
}

function formatDate(value: Date | number) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, 10);
}

function formatDateTime(value: Date | number) {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}
