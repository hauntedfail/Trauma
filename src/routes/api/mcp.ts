import {
  createMcpGetHandler,
  createMcpPostHandler,
} from "~/server/mcp/http-route";

export const GET = createMcpGetHandler();
export const POST = createMcpPostHandler();
