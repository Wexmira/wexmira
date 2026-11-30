// Writes sample CSV/XLSX/SAV exports of the example survey with made-up
// responses, for checking the files in Excel, SPSS, PSPP, R or pyreadstat.
// Usage: npm run build && node scripts/sample-exports.mjs [outDir]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { toCsv, toSav, toXlsx } from "../packages/exports/dist/index.js";

const out = process.argv[2] ?? "exports/sample";
mkdirSync(out, { recursive: true });
const survey = JSON.parse(readFileSync(new URL("../packages/schema/examples/cx-nps.json", import.meta.url), "utf8"));
const responses = [
  {
    id: "r1",
    status: "complete",
    startedAt: "2027-01-05T09:00:00Z",
    completedAt: "2027-01-05T09:02:10Z",
    language: "en",
    answers: { role: "buyer", nps: 9, promoter_why: "Fast, friendly support. ඉතා හොඳයි", attributes: { ease: "c5", speed: "c4", support: "c5" }, contact_ok: true },
    hidden: { segment: "smb", customer_id: "C1" },
    variables: { detractor_score: 0 },
  },
  {
    id: "r2",
    status: "complete",
    startedAt: "2027-01-05T10:00:00Z",
    completedAt: "2027-01-05T10:03:00Z",
    language: "en",
    answers: { role: "user", nps: 4, detractor_why: ["price", "other"], attributes: { ease: "c2", speed: "c1", support: "c3" }, contact_ok: false },
    otherText: { detractor_why: "Billing errors" },
    hidden: { segment: "enterprise", customer_id: "C2" },
    variables: { detractor_score: 1 },
  },
];
writeFileSync(join(out, "sample.csv"), toCsv(survey, responses));
writeFileSync(join(out, "sample.xlsx"), await toXlsx(survey, responses));
const sav = toSav(survey, responses);
writeFileSync(join(out, "sample.sav"), sav.buffer);
console.log(`Wrote ${out}/sample.{csv,xlsx,sav}`, sav.warnings.length ? sav.warnings : "");
