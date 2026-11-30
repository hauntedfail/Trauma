import { MEMORY_TRIAGE_STATES } from "../db/repositories";
import type { McpToolDefinition } from "./protocol";

export const TRAUMA_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "trauma_get_context",
    description:
      "Read active Trauma lanes (today, shelf) and the most recently opened non-archived memory.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        shelf_limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum number of shelf items to return (default 50).",
        },
        today_limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum number of today items to return (default 50).",
        },
      },
    },
  },
  {
    name: "trauma_list_memories",
    description:
      "List or full-text search memories and reports stored in Trauma with optional tag, category, triage lane, and read filters.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        q: {
          type: "string",
          description: "Optional SQLite FTS5 full-text search query.",
        },
        tag: {
          type: "string",
          description: "Optional tag ID or name filter.",
        },
        category: {
          type: "string",
          description: "Optional category ID or name filter.",
        },
        triage_state: {
          type: "string",
          enum: [...MEMORY_TRIAGE_STATES],
          description: "Optional triage lane filter: shelf, today, library, or archive.",
        },
        read: {
          type: "string",
          enum: ["all", "read", "unread"],
          description: "Filter by read status (default all).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum number of results to return (default 20).",
        },
      },
    },
  },
  {
    name: "trauma_get_memory",
    description:
      "Read a Trauma memory or report including full Markdown body, metadata, tags, categories, TOC, Flashbacks, and Moments.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["memory_id"],
      properties: {
        memory_id: {
          type: "string",
          description: "UUID v7 memory ID.",
        },
        lang: {
          type: "string",
          description: "Optional translation language code (e.g. ja-JP) instead of source.",
        },
      },
    },
  },
  {
    name: "trauma_publish_report",
    description:
      "Create and publish a lossless Markdown report or note directly in Trauma without HTML scraping. Updates CONTENT.md, SQLite metadata, word count, FTS5 search index, tags, categories, and git backup atomically.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "markdown"],
      properties: {
        title: {
          type: "string",
          description: "Report or memory title.",
        },
        markdown: {
          type: "string",
          description: "Full Markdown body (stored verbatim without HTML re-extraction).",
        },
        url: {
          type: "string",
          description:
            "Optional canonical http(s) source URL (defaults to https://trauma.local/reports/<id>).",
        },
        description: {
          type: ["string", "null"],
          description: "Optional short summary or description.",
        },
        triage_state: {
          type: "string",
          enum: [...MEMORY_TRIAGE_STATES],
          description: "Initial triage lane (default shelf; use today to surface immediately).",
        },
        read: {
          type: "boolean",
          description: "Initial read status (default false).",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Tag names to create/attach.",
        },
        categories: {
          type: "array",
          items: { type: "string" },
          description: "Category names to create/attach.",
        },
      },
    },
  },
  {
    name: "trauma_edit_memory",
    description:
      "Edit an existing Trauma memory or report in place. Supports surgical find-and-replace edits (edits) or full markdown replacement, plus title, description, url, triage_state, read status, tags, and categories. Atomically updates CONTENT.md, SQLite, word count, FTS5 search index, and git backup.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["memory_id"],
      properties: {
        memory_id: {
          type: "string",
          description: "UUID v7 memory ID to edit.",
        },
        title: {
          type: "string",
          description: "Updated title.",
        },
        description: {
          type: ["string", "null"],
          description: "Updated summary/description (pass null to clear).",
        },
        url: {
          type: "string",
          description: "Updated canonical http(s) URL.",
        },
        markdown: {
          type: "string",
          description: "Full replacement Markdown body. Mutually exclusive with edits.",
        },
        edits: {
          type: "array",
          description:
            "Ordered surgical find-and-replace patches applied to current Markdown body. Mutually exclusive with markdown.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["old_text", "new_text"],
            properties: {
              old_text: {
                type: "string",
                description: "Exact substring to find in the current Markdown body.",
              },
              new_text: {
                type: "string",
                description: "Replacement text (empty string deletes the match).",
              },
              replace_all: {
                type: "boolean",
                description: "Replace all occurrences instead of requiring a unique match.",
              },
            },
          },
        },
        triage_state: {
          type: "string",
          enum: [...MEMORY_TRIAGE_STATES],
          description: "Optional new triage lane.",
        },
        today_cap: {
          type: ["integer", "null"],
          minimum: 0,
          description: "Optional Today lane cap override.",
        },
        read: {
          type: "boolean",
          description: "Optional updated read flag.",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Exact tag list to set (mutually exclusive with add_tags/remove_tags).",
        },
        add_tags: {
          type: "array",
          items: { type: "string" },
          description: "Tags to attach.",
        },
        remove_tags: {
          type: "array",
          items: { type: "string" },
          description: "Tags to detach.",
        },
        categories: {
          type: "array",
          items: { type: "string" },
          description:
            "Exact category list to set (mutually exclusive with add_categories/remove_categories).",
        },
        add_categories: {
          type: "array",
          items: { type: "string" },
          description: "Categories to attach.",
        },
        remove_categories: {
          type: "array",
          items: { type: "string" },
          description: "Categories to detach.",
        },
      },
    },
  },
  {
    name: "trauma_import_url",
    description:
      "Import a public http(s) web URL into Trauma using Trauma's built-in content extractor.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["url"],
      properties: {
        url: {
          type: "string",
          description: "Public http(s) URL to import.",
        },
      },
    },
  },
  {
    name: "trauma_set_triage",
    description:
      "Move a Trauma memory between triage lanes (shelf, today, library, archive).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["memory_id", "triage_state"],
      properties: {
        memory_id: {
          type: "string",
          description: "UUID v7 memory ID.",
        },
        triage_state: {
          type: "string",
          enum: [...MEMORY_TRIAGE_STATES],
          description: "Target triage lane.",
        },
        today_cap: {
          type: ["integer", "null"],
          minimum: 0,
          description: "Optional Today cap check.",
        },
      },
    },
  },
  {
    name: "trauma_delete_memory",
    description: "Permanently delete a memory and its stored artifacts from Trauma.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["memory_id"],
      properties: {
        memory_id: {
          type: "string",
          description: "UUID v7 memory ID to delete.",
        },
      },
    },
  },
  {
    name: "trauma_list_taxonomy",
    description: "List existing Trauma tags and categories with usage counts.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
];
