import { getLengthBucket, type BrowseLengthBucket } from "../../components/memories/browse-data";
import { extractDomain } from "../agent-api/helpers";
import type { ResolvedTraumaConfig } from "../config";
import type { TraumaDatabaseConnection } from "../db";
import type { BrowseLane, MemoryTriageState } from "../db/repositories";
import { backfillMemorySearchIndex, searchMemoryFts } from "../search";

export interface AgentMemorySummaryItem {
  id: string;
  title: string;
  url: string;
  domain: string;
  description: string | null;
  triageState: MemoryTriageState;
  read: boolean;
  wordCount: number | null;
  lengthBucket: BrowseLengthBucket | null;
  extractionStatus: string;
  capturedAt: string;
  tags: string[];
  categories: string[];
  snippet?: string;
  rank?: number;
}

export interface ListAgentMemoriesInput {
  config: ResolvedTraumaConfig;
  connection: TraumaDatabaseConnection;
  q?: string;
  tag?: string;
  category?: string;
  triageState?: MemoryTriageState;
  readState?: "all" | "read" | "unread";
  limit?: number;
}

export interface ListAgentMemoriesResult {
  items: AgentMemorySummaryItem[];
  totalReturned: number;
}

export async function listAgentMemories(
  input: ListAgentMemoriesInput,
): Promise<ListAgentMemoriesResult> {
  const q = input.q?.trim() ?? "";
  const tag = input.tag?.trim() ?? "";
  const category = input.category?.trim() ?? "";
  const readState = input.readState ?? "all";
  const limit = input.limit ?? 20;
  const filterTriageState = input.triageState;
  const lane: BrowseLane | undefined =
    filterTriageState === "today" ||
    filterTriageState === "shelf" ||
    filterTriageState === "library"
      ? filterTriageState
      : undefined;

  let tagId = "";
  if (tag.length > 0) {
    const allTags = await input.connection.repositories.taxonomy.listTagsForBrowse();
    const matched = allTags.find(
      (entry) => entry.id === tag || entry.name.toLowerCase() === tag.toLowerCase(),
    );
    if (matched === undefined) {
      return { items: [], totalReturned: 0 };
    }
    tagId = matched.id;
  }

  let categoryId = "";
  if (category.length > 0) {
    const allCategories =
      await input.connection.repositories.taxonomy.listCategoriesForBrowse();
    const matched = allCategories.find(
      (entry) =>
        entry.id === category || entry.name.toLowerCase() === category.toLowerCase(),
    );
    if (matched === undefined) {
      return { items: [], totalReturned: 0 };
    }
    categoryId = matched.id;
  }

  if (q.length > 0) {
    await backfillMemorySearchIndex({
      db: input.connection.sqlite,
      storePath: input.config.storePath,
    });
    const matches = searchMemoryFts(input.connection.sqlite, q, {
      limit: Math.min(limit * 4, 200),
      offset: 0,
    });
    const items: AgentMemorySummaryItem[] = [];
    for (const match of matches) {
      if (items.length >= limit) break;
      const aggregate =
        await input.connection.repositories.memories.findReaderAggregateById(match.memoryId);
      if (aggregate === undefined) continue;
      if (
        filterTriageState !== undefined &&
        aggregate.triageState !== filterTriageState
      ) {
        continue;
      }
      if (readState === "read" && !aggregate.read) continue;
      if (readState === "unread" && aggregate.read) continue;
      if (
        tagId !== "" &&
        !aggregate.memoryTags.some((entry) => entry.tag.id === tagId)
      ) {
        continue;
      }
      if (
        categoryId !== "" &&
        !aggregate.memoryCategories.some((entry) => entry.category.id === categoryId)
      ) {
        continue;
      }
      items.push({
        id: aggregate.id,
        title: aggregate.title,
        url: aggregate.url,
        domain: extractDomain(aggregate.url),
        description: aggregate.description,
        triageState: aggregate.triageState,
        read: aggregate.read,
        wordCount: aggregate.wordCount,
        lengthBucket: getLengthBucket(aggregate.wordCount),
        extractionStatus: aggregate.extractionStatus,
        capturedAt: aggregate.createdAt.toISOString(),
        tags: aggregate.memoryTags.map((entry) => entry.tag.name),
        categories: aggregate.memoryCategories.map((entry) => entry.category.name),
        snippet: match.snippet,
        rank: match.rank,
      });
    }
    return { items, totalReturned: items.length };
  }

  const page = await input.connection.repositories.memories.listForBrowsePage({
    ...(lane === undefined ? {} : { lane }),
    includeArchive: filterTriageState === "archive",
    categoryId,
    tagId,
    flashbackId: "",
    readState,
    searchFields: [],
    searchTerms: [],
    cursor: null,
    limit,
  });
  const rows =
    filterTriageState === "archive"
      ? page.rows.filter((row) => row.triageState === "archive")
      : page.rows;
  const items: AgentMemorySummaryItem[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    url: row.url,
    domain: extractDomain(row.url),
    description: row.description.length > 0 ? row.description : null,
    triageState: row.triageState,
    read: row.read,
    wordCount: row.wordCount,
    lengthBucket: getLengthBucket(row.wordCount),
    extractionStatus: row.extractionStatus,
    capturedAt: row.capturedAt,
    tags: row.tags.map((entry) => entry.name),
    categories: row.categories.map((entry) => entry.name),
  }));
  return { items, totalReturned: items.length };
}
