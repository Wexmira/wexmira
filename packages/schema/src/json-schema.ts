import { z } from "zod";
import { Survey } from "./survey.js";

/** JSON Schema (draft 2020-12) for the survey format, for editors and MCP tool inputs. */
export function surveyJsonSchema(schema: z.ZodType = Survey): Record<string, unknown> {
  return z.toJSONSchema(schema, { target: "draft-2020-12", unrepresentable: "any" }) as Record<string, unknown>;
}
