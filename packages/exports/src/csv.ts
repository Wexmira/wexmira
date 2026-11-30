import type { Survey } from "@wexmira/schema";
import { buildColumns, displayCell, safeText, type ExportOptions, type ExportResponse } from "./columns.js";

function cell(v: string | number | null): string {
  if (v === null) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * RFC 4180 CSV. With bom (default true) Excel opens UTF-8 text correctly,
 * which matters for Sinhala, Tamil and other non-Latin answers.
 */
export function toCsv(survey: Survey, responses: ExportResponse[], opts: ExportOptions & { bom?: boolean; header?: "names" | "labels" } = {}): string {
  const cols = buildColumns(survey, opts);
  const lines = [cols.map((c) => cell(safeText(opts.header === "labels" ? c.label : c.name))).join(",")];
  for (const r of responses) lines.push(cols.map((c) => cell(displayCell(c, r, opts.labels ?? false))).join(","));
  return (opts.bom === false ? "" : "﻿") + lines.join("\r\n") + "\r\n";
}
