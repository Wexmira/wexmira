/**
 * MCP over Streamable HTTP (stateless: one server per request), for agents
 * that connect to a running Wexmira over the network instead of starting
 * the stdio server. The API server mounts it at /mcp behind an MCP access
 * token; `allow` limits the tools to the token's role.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Ctx } from "./context.js";
import type { ToolDef } from "./registry.js";
import { createServer } from "./server.js";

export async function handleMcpHttp(ctx: Ctx, req: IncomingMessage, res: ServerResponse, body: unknown, allow: (t: ToolDef) => boolean): Promise<void> {
  const server = createServer(ctx, undefined, allow);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
