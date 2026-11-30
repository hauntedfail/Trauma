import { createAgentMemoryHandler } from "~/server/agent-api/memory-route";
import {
  createAgentMemoryDeleteHandler,
  createAgentMemoryPatchHandler,
} from "~/server/agent-api/memory-mutation-routes";

export const GET = createAgentMemoryHandler();
export const PATCH = createAgentMemoryPatchHandler();
export const DELETE = createAgentMemoryDeleteHandler();
