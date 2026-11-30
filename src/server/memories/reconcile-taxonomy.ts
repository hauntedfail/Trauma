import type { createRepositories } from "../db/repositories";
import { generateTaxonomyId } from "../taxonomy/id";
import {
  normalizeTaxonomyName,
  normalizeTaxonomyNameForLookup,
  validateTagName,
} from "../../taxonomy/name-policy";
import { MarkdownMemoryValidationError } from "./create-markdown-memory";

export function normalizeDistinctTaxonomyNames(
  names: readonly string[] | undefined,
): string[] {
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
    const key = normalizeTaxonomyNameForLookup(normalized);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(normalized);
    }
  }
  return result;
}

export async function validateCandidateTagNames(
  repositories: ReturnType<typeof createRepositories>,
  names: readonly string[],
): Promise<void> {
  for (const tagName of names) {
    const existingTag = await repositories.taxonomy.findTagByName(tagName);
    if (existingTag === undefined) {
      const validation = validateTagName(tagName);
      if (!validation.ok) {
        throw new MarkdownMemoryValidationError(validation.error);
      }
    }
  }
}

export async function reconcileMemoryTags(input: {
  repositories: ReturnType<typeof createRepositories>;
  memoryId: string;
  currentTags: ReadonlyArray<{ id: string; name: string }>;
  tags?: readonly string[];
  addTags?: readonly string[];
  removeTags?: readonly string[];
  now: Date;
}): Promise<boolean> {
  if (
    input.tags === undefined &&
    input.addTags === undefined &&
    input.removeTags === undefined
  ) {
    return false;
  }

  const currentByLookup = new Map(
    input.currentTags.map((tag) => [normalizeTaxonomyNameForLookup(tag.name), tag]),
  );
  let changed = false;

  if (input.tags !== undefined) {
    const desired = normalizeDistinctTaxonomyNames(input.tags);
    const desiredLookup = new Set(
      desired.map((name) => normalizeTaxonomyNameForLookup(name)),
    );
    for (const [lookup, tag] of currentByLookup) {
      if (!desiredLookup.has(lookup)) {
        await input.repositories.taxonomy.detachTagFromMemory({
          memoryId: input.memoryId,
          tagId: tag.id,
        });
        changed = true;
      }
    }
    for (const name of desired) {
      if (!currentByLookup.has(normalizeTaxonomyNameForLookup(name))) {
        await input.repositories.taxonomy.createAndAttachTagToMemory({
          id: generateTaxonomyId(),
          memoryId: input.memoryId,
          name,
          now: input.now,
        });
        changed = true;
      }
    }
    return changed;
  }

  for (const name of normalizeDistinctTaxonomyNames(input.removeTags)) {
    const existing = currentByLookup.get(normalizeTaxonomyNameForLookup(name));
    if (existing !== undefined) {
      await input.repositories.taxonomy.detachTagFromMemory({
        memoryId: input.memoryId,
        tagId: existing.id,
      });
      changed = true;
    }
  }
  for (const name of normalizeDistinctTaxonomyNames(input.addTags)) {
    if (!currentByLookup.has(normalizeTaxonomyNameForLookup(name))) {
      await input.repositories.taxonomy.createAndAttachTagToMemory({
        id: generateTaxonomyId(),
        memoryId: input.memoryId,
        name,
        now: input.now,
      });
      changed = true;
    }
  }
  return changed;
}

export async function reconcileMemoryCategories(input: {
  repositories: ReturnType<typeof createRepositories>;
  memoryId: string;
  currentCategories: ReadonlyArray<{ id: string; name: string }>;
  categories?: readonly string[];
  addCategories?: readonly string[];
  removeCategories?: readonly string[];
  now: Date;
}): Promise<boolean> {
  if (
    input.categories === undefined &&
    input.addCategories === undefined &&
    input.removeCategories === undefined
  ) {
    return false;
  }

  const currentByLookup = new Map(
    input.currentCategories.map((cat) => [
      normalizeTaxonomyNameForLookup(cat.name),
      cat,
    ]),
  );
  let changed = false;

  if (input.categories !== undefined) {
    const desired = normalizeDistinctTaxonomyNames(input.categories);
    const desiredLookup = new Set(
      desired.map((name) => normalizeTaxonomyNameForLookup(name)),
    );
    for (const [lookup, category] of currentByLookup) {
      if (!desiredLookup.has(lookup)) {
        await input.repositories.taxonomy.detachCategoryFromMemory({
          memoryId: input.memoryId,
          categoryId: category.id,
        });
        changed = true;
      }
    }
    for (const name of desired) {
      if (!currentByLookup.has(normalizeTaxonomyNameForLookup(name))) {
        await input.repositories.taxonomy.createAndAttachCategoryToMemory({
          id: generateTaxonomyId(),
          memoryId: input.memoryId,
          name,
          now: input.now,
        });
        changed = true;
      }
    }
    return changed;
  }

  for (const name of normalizeDistinctTaxonomyNames(input.removeCategories)) {
    const existing = currentByLookup.get(normalizeTaxonomyNameForLookup(name));
    if (existing !== undefined) {
      await input.repositories.taxonomy.detachCategoryFromMemory({
        memoryId: input.memoryId,
        categoryId: existing.id,
      });
      changed = true;
    }
  }
  for (const name of normalizeDistinctTaxonomyNames(input.addCategories)) {
    if (!currentByLookup.has(normalizeTaxonomyNameForLookup(name))) {
      await input.repositories.taxonomy.createAndAttachCategoryToMemory({
        id: generateTaxonomyId(),
        memoryId: input.memoryId,
        name,
        now: input.now,
      });
      changed = true;
    }
  }
  return changed;
}
