/** Writes packages/schema/survey.schema.json from the Zod types. Run: npm run schema:json */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { surveyJsonSchema } from "../json-schema.js";

const out = fileURLToPath(new URL("../../survey.schema.json", import.meta.url));
const schema = { $id: "https://wexmira.com/schema/survey-v1.json", title: "Wexmira survey v1", ...surveyJsonSchema() };
writeFileSync(out, JSON.stringify(schema, null, 2) + "\n");
console.log(`Wrote ${out}`);
