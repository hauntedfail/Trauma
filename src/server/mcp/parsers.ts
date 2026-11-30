import { isRecord } from "../agent-api/helpers";
import {
  isMemoryTriageState,
  MEMORY_TRIAGE_STATES,
  type MemoryTriageState,
} from "../db/repositories";
import { MarkdownMemoryValidationError } from "../memories/create-markdown-memory";
import type { MemoryMarkdownEdit } from "../memories/update-memory";

export function requireNonEmptyString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new MarkdownMemoryValidationError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

export function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new MarkdownMemoryValidationError(`${name} must be a string`);
  }
  return value;
}

export function optionalNullableString(
  value: unknown,
  name: string,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new MarkdownMemoryValidationError(`${name} must be a string or null`);
  }
  return value;
}

export function optionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new MarkdownMemoryValidationError(`${name} must be a boolean`);
  }
  return value;
}

export function optionalStringArray(
  value: unknown,
  name: string,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new MarkdownMemoryValidationError(`${name} must be an array of strings`);
  }
  return value as string[];
}

export function optionalTriageState(
  value: unknown,
  name = "triage_state",
): MemoryTriageState | undefined {
  if (value === undefined) return undefined;
  if (!isMemoryTriageState(value)) {
    throw new MarkdownMemoryValidationError(
      `${name} must be one of: ${MEMORY_TRIAGE_STATES.join(", ")}`,
    );
  }
  return value;
}

export function optionalNullableNonNegativeInt(
  value: unknown,
  name: string,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new MarkdownMemoryValidationError(
      `${name} must be a non-negative integer or null`,
    );
  }
  return value;
}

export function parseBoundedInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new MarkdownMemoryValidationError(
      `${name} must be an integer between ${min} and ${max}`,
    );
  }
  return value;
}

export function parseMarkdownEditsArg(value: unknown): MemoryMarkdownEdit[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new MarkdownMemoryValidationError("edits must be an array");
  }
  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new MarkdownMemoryValidationError(`edits[${index}] must be an object`);
    }
    const oldText = entry.old_text ?? entry.oldText;
    const newText = entry.new_text ?? entry.newText;
    const replaceAll = entry.replace_all ?? entry.replaceAll;
    if (typeof oldText !== "string" || oldText.length === 0) {
      throw new MarkdownMemoryValidationError(
        `edits[${index}].old_text must be a non-empty string`,
      );
    }
    if (typeof newText !== "string") {
      throw new MarkdownMemoryValidationError(
        `edits[${index}].new_text must be a string`,
      );
    }
    if (replaceAll !== undefined && typeof replaceAll !== "boolean") {
      throw new MarkdownMemoryValidationError(
        `edits[${index}].replace_all must be a boolean`,
      );
    }
    return {
      oldText,
      newText,
      ...(replaceAll === undefined ? {} : { replaceAll }),
    };
  });
}
