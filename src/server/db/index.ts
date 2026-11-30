import {
  appSettings,
  backupEnvironmentStamps,
  backupFailsafeAlerts,
  categories,
  flashbacks,
  memories,
  memoryComments,
  memoryCreationIdempotency,
  memoryCategories,
  memoryTags,
  moments,
  openaiAuthCredentials,
  tags,
  translationChunks,
  translationJobs,
  translationProjectionSpans,
} from "./schema";

export { initializeDatabase } from "./connection";
export { createRepositories, MemoryRepositoryError } from "./repositories";
export type {
  TraumaDatabaseConnection,
} from "./connection";
export type {
  BackupEnvironmentRepository,
  BackupEnvironmentStamp,
  BackupFailsafeAlert,
  CommentRepository,
  FlashbackRepository,
  MemoryComment,
  MemoryRepository,
  MomentRepository,
  NewMemoryComment,
  TraumaDatabase,
  TraumaRepositories,
  TranslationRepository,
} from "./repositories";
export * from "./schema";

export const schema = {
  appSettings,
  backupEnvironmentStamps,
  backupFailsafeAlerts,
  categories,
  flashbacks,
  memories,
  memoryComments,
  memoryCreationIdempotency,
  memoryCategories,
  memoryTags,
  moments,
  openaiAuthCredentials,
  tags,
  translationChunks,
  translationJobs,
  translationProjectionSpans,
};
