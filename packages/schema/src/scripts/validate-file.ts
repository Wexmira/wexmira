/** Validate survey JSON files. Run: npm run validate -- path/to/survey.json */
import { readFileSync } from "node:fs";
import { validateSurvey } from "../validate.js";

const files = process.argv.slice(2);
if (!files.length) {
  console.error("Usage: npm run validate -- survey.json [more.json]");
  process.exit(2);
}
let failed = false;
for (const file of files) {
  const result = validateSurvey(JSON.parse(readFileSync(file, "utf8")));
  console.log(`${result.ok ? "OK  " : "FAIL"} ${file}`);
  for (const e of result.errors) console.log(`  error   ${e.path}: ${e.message}`);
  for (const w of result.warnings) console.log(`  warning ${w.path}: ${w.message}`);
  failed ||= !result.ok;
}
process.exit(failed ? 1 : 0);
