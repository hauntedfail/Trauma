import {
  createAgentMemoriesCreateHandler,
  createAgentMemoriesListHandler,
} from "~/server/agent-api/memory-mutation-routes";

export const GET = createAgentMemoriesListHandler();
export const POST = createAgentMemoriesCreateHandler();
