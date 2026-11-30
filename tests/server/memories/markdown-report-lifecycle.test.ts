import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { createGitMemoryBackupQueue } from "../../../src/server/backup";
import { loadTraumaConfig } from "../../../src/server/config";
import { initializeDatabase } from "../../../src/server/db";
import {
  createMarkdownMemory,
  MarkdownMemoryValidationError,
} from "../../../src/server/memories/create-markdown-memory";
import { updateMemory } from "../../../src/server/memories/update-memory";
import { ensureRuntimeProcessLease } from "../../../src/server/runtime/process-lease";
import { searchMemoryFts } from "../../../src/server/search";
import { readMemoryContent } from "../../../src/server/store/memory-content";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];
const leaseDisposers: Array<() => void> = [];

afterEach(async () => {
  for (const dispose of leaseDisposers.splice(0)) {
    dispose();
  }
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function setupGitBackedWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "trauma-md-lifecycle-"));
  tempDirs.push(root);
  const projectPath = join(root, "data");
  const storePath = join(projectPath, "storage");
  const databasePath = join(projectPath, "trauma.sqlite");

  const configPath = join(root, "trauma.config.json");
  await writeFile(
    configPath,
    JSON.stringify(
      {
        databasePath,
        projectPath,
        storePath,
        backup: {
          git: {
            enabled: true,
            remote: "origin",
            branch: "main",
            push: false,
            commitMessageTemplate: "backup {action} {memoryId}",
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  const config = loadTraumaConfig({ configPath });

  const lease = ensureRuntimeProcessLease(config);
  leaseDisposers.push(() => lease.release());

  await execFileAsync("git", ["init", "-b", "main", projectPath]);
  await execFileAsync("git", ["-C", projectPath, "config", "user.name", "Trauma Test"]);
  await execFileAsync("git", [
    "-C",
    projectPath,
    "config",
    "user.email",
    "trauma-test@example.com",
  ]);
  await execFileAsync("git", ["-C", projectPath, "config", "commit.gpgsign", "false"]);

  const connection = initializeDatabase(config);
  const backupQueue = createGitMemoryBackupQueue({ config });
  return { root, projectPath, config, connection, backupQueue };
}

describe("Markdown report creation and editing lifecycle", () => {
  it("publishes lossless Markdown, edits surgically and in full, updates FTS5, and commits git backups", async () => {
    const { projectPath, config, connection, backupQueue } =
      await setupGitBackedWorkspace();
    try {
      const initialMarkdown = [
        "# Architecture Audit Report",
        "",
        "| Layer | Owner |",
        "|---|---|",
        "| MCP | Trauma Server |",
        "",
        "Initial phrase: alpha_unique_marker.",
        "Repeated token: beta beta.",
      ].join("\n");

      const created = await createMarkdownMemory({
        config,
        db: connection.db,
        backupQueue,
        title: "Architecture Audit Report",
        markdown: initialMarkdown,
        description: "Initial audit summary",
        triageState: "today",
        tags: ["architecture", "mcp"],
        categories: ["research"],
      });

      await backupQueue.drain();

      expect(created.memory.triageState).toBe("today");
      expect(created.memory.extractionStatus).toBe("success");
      expect(created.memory.url).toBe(
        `https://trauma.local/reports/${created.memory.id}`,
      );
      expect(created.memory.wordCount).toBeGreaterThan(10);
      expect(created.tags.map((t) => t.name).sort()).toEqual(["architecture", "mcp"]);
      expect(created.categories.map((c) => c.name)).toEqual(["research"]);

      const storedAfterCreate = await readMemoryContent({
        config,
        memoryId: created.memory.id,
      });
      expect(storedAfterCreate.markdown).toBe(initialMarkdown);
      expect(storedAfterCreate.frontmatter.title).toBe("Architecture Audit Report");

      const ftsBefore = searchMemoryFts(connection.sqlite, "alpha_unique_marker");
      expect(ftsBefore.map((row) => row.memoryId)).toContain(created.memory.id);

      // Surgical edit + metadata/taxonomy update
      const edited = await updateMemory({
        config,
        db: connection.db,
        backupQueue,
        memoryId: created.memory.id,
        title: "Architecture Audit Report v2",
        description: "Updated audit summary",
        edits: [
          {
            oldText: "alpha_unique_marker",
            newText: "gamma_updated_marker",
          },
          {
            oldText: "beta",
            newText: "delta",
            replaceAll: true,
          },
        ],
        addTags: ["verified"],
        removeTags: ["mcp"],
        addCategories: ["ops"],
        read: true,
      });

      await backupQueue.drain();

      expect(edited.memory.title).toBe("Architecture Audit Report v2");
      expect(edited.memory.description).toBe("Updated audit summary");
      expect(edited.memory.read).toBe(true);
      expect(edited.changedFields).toEqual(
        expect.arrayContaining(["title", "description", "markdown", "read", "tags", "categories"]),
      );
      expect(edited.tags.map((t) => t.name).sort()).toEqual([
        "architecture",
        "verified",
      ]);
      expect(edited.categories.map((c) => c.name).sort()).toEqual([
        "ops",
        "research",
      ]);

      const storedAfterEdit = await readMemoryContent({
        config,
        memoryId: created.memory.id,
      });
      expect(storedAfterEdit.frontmatter.capturedAt).toBe(
        storedAfterCreate.frontmatter.capturedAt,
      );
      expect(storedAfterEdit.frontmatter.title).toBe("Architecture Audit Report v2");
      expect(storedAfterEdit.markdown).toContain("gamma_updated_marker");
      expect(storedAfterEdit.markdown).toContain("Repeated token: delta delta.");
      expect(storedAfterEdit.markdown).not.toContain("alpha_unique_marker");

      // FTS5 reflects updated content
      expect(
        searchMemoryFts(connection.sqlite, "gamma_updated_marker").map(
          (row) => row.memoryId,
        ),
      ).toContain(created.memory.id);
      expect(
        searchMemoryFts(connection.sqlite, "alpha_unique_marker").map(
          (row) => row.memoryId,
        ),
      ).not.toContain(created.memory.id);

      // Verify git backup commits for both creation and update
      const { stdout: gitLog } = await execFileAsync("git", [
        "-C",
        projectPath,
        "log",
        "--format=%s",
      ]);
      const messages = gitLog.trim().split("\n");
      expect(messages[0]).toBe(`backup updated memory ${created.memory.id}`);
      expect(messages[1]).toBe(`backup created memory ${created.memory.id}`);

      // Exact tag & category replacement + full markdown replacement
      const replaced = await updateMemory({
        config,
        db: connection.db,
        backupQueue,
        memoryId: created.memory.id,
        markdown: "# Replaced Report\n\nCompletely replaced body: omega_final_token.",
        tags: ["final"],
        categories: ["archive-notes"],
      });
      await backupQueue.drain();

      expect(replaced.tags.map((t) => t.name)).toEqual(["final"]);
      expect(replaced.categories.map((c) => c.name)).toEqual(["archive-notes"]);
      expect(
        searchMemoryFts(connection.sqlite, "omega_final_token").map((r) => r.memoryId),
      ).toContain(created.memory.id);
    } finally {
      connection.close();
    }
  });

  it("rejects ambiguous or missing edits without mutating disk or database", async () => {
    const { config, connection, backupQueue } = await setupGitBackedWorkspace();
    try {
      const created = await createMarkdownMemory({
        config,
        db: connection.db,
        backupQueue,
        title: "Guardrail Test",
        markdown: "Line one\ndup\ndup\n",
      });
      await backupQueue.drain();

      await expect(
        updateMemory({
          config,
          db: connection.db,
          backupQueue,
          memoryId: created.memory.id,
          edits: [{ oldText: "not_present", newText: "x" }],
        }),
      ).rejects.toMatchObject({
        name: MarkdownMemoryValidationError.name,
        code: "edit_not_found",
      });

      await expect(
        updateMemory({
          config,
          db: connection.db,
          backupQueue,
          memoryId: created.memory.id,
          edits: [{ oldText: "dup", newText: "unique" }],
        }),
      ).rejects.toMatchObject({
        name: MarkdownMemoryValidationError.name,
        code: "edit_ambiguous",
      });

      await expect(
        updateMemory({
          config,
          db: connection.db,
          backupQueue,
          memoryId: created.memory.id,
          markdown: "# Both",
          edits: [{ oldText: "Line one", newText: "Line two" }],
        }),
      ).rejects.toBeInstanceOf(MarkdownMemoryValidationError);

      const stored = await readMemoryContent({
        config,
        memoryId: created.memory.id,
      });
      expect(stored.markdown).toBe("Line one\ndup\ndup\n");
    } finally {
      connection.close();
    }
  });
});
