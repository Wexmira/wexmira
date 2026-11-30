#!/usr/bin/env node
/**
 * stdio entry point. Configure with environment variables:
 * WEXMIRA_DB          SQLite file (default ./wexmira.db)
 * WEXMIRA_SECRET      key for encrypting mail credentials (16+ chars)
 * WEXMIRA_BASE_URL    public URL of the API server, used in survey and unsubscribe links
 * WEXMIRA_EXPORT_DIR  where export_responses writes files (default ./exports)
 * stdout carries MCP messages only; logs go to stderr.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { openContext } from "./context.js";
import { createServer } from "./server.js";

const ctx = openContext();
const server = createServer(ctx);
await server.connect(new StdioServerTransport());
console.error(`[wexmira] MCP server ready (db: ${process.env.WEXMIRA_DB ?? "wexmira.db"})`);
