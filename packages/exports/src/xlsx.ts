import ExcelJS from "exceljs";
import type { Survey } from "@wexmira/schema";
import { buildColumns, displayCell, safeText, type ExportOptions, type ExportResponse } from "./columns.js";

/**
 * Excel workbook: "Responses" (one row per response, codes or labels),
 * "Variables" (name, label, type) and "Value labels" (codebook).
 */
export async function toXlsx(survey: Survey, responses: ExportResponse[], opts: ExportOptions = {}): Promise<Buffer> {
  const cols = buildColumns(survey, opts);
  const wb = new ExcelJS.Workbook();
  wb.creator = "Wexmira";
  wb.created = new Date();

  const data = wb.addWorksheet("Responses", { views: [{ state: "frozen", ySplit: 1 }] });
  data.columns = cols.map((c) => ({ header: c.name, key: c.name, width: Math.min(Math.max(c.name.length + 2, 10), 40) }));
  data.getRow(1).font = { bold: true };
  for (const r of responses) {
    data.addRow(
      cols.map((c) => {
        const v = displayCell(c, r, opts.labels ?? false);
        return (c.type === "datetime" || c.type === "date") && typeof v === "string" ? new Date(c.type === "date" ? `${v}T00:00:00Z` : v) : v;
      }),
    );
  }
  cols.forEach((c, i) => {
    if (c.type === "datetime") data.getColumn(i + 1).numFmt = "yyyy-mm-dd hh:mm:ss";
    if (c.type === "date") data.getColumn(i + 1).numFmt = "yyyy-mm-dd";
  });

  const vars = wb.addWorksheet("Variables");
  vars.columns = [
    { header: "Name", key: "name", width: 28 },
    { header: "Label", key: "label", width: 70 },
    { header: "Type", key: "type", width: 10 },
    { header: "Measure", key: "measure", width: 10 },
  ];
  vars.getRow(1).font = { bold: true };
  for (const c of cols) vars.addRow({ name: c.name, label: safeText(c.label), type: c.type, measure: c.measure });

  const labels = wb.addWorksheet("Value labels");
  labels.columns = [
    { header: "Variable", key: "name", width: 28 },
    { header: "Value", key: "value", width: 8 },
    { header: "Label", key: "label", width: 60 },
  ];
  labels.getRow(1).font = { bold: true };
  for (const c of cols) for (const l of c.valueLabels ?? []) labels.addRow({ name: c.name, value: l.value, label: safeText(l.label) });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
