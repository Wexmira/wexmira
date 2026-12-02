/**
 * Tiny tool registry: each tool has a Zod input schema (turned into JSON
 * Schema for the MCP client) and a handler. Handlers return plain data;
 * the server wraps it as MCP text content.
 */
import { z } from "zod";

export interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  input: S;
  readOnly?: boolean;
  destructive?: boolean;
  /** Returns personal data: every call is written to the audit log (read_personal_data) with the caller. */
  personal?: boolean;
  /** GDPR administration (requests, erasure, retention, breaches, records): admins and privacy officers only. */
  privacy?: boolean;
  handler: (args: z.infer<S>) => unknown | Promise<unknown>;
}

export function tool<S extends z.ZodObject>(def: ToolDef<S>): ToolDef {
  return def as unknown as ToolDef;
}

export function jsonSchemaFor(def: ToolDef): Record<string, unknown> {
  const schema = z.toJSONSchema(def.input, { target: "draft-2020-12", unrepresentable: "any", io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}
