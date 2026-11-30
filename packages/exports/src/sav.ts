/**
 * SPSS system file (.sav) writer, our own implementation from the public
 * format description in the GNU PSPP manual ("System File Format").
 * Writes an uncompressed little-endian file with UTF-8 encoding, variable
 * labels, value labels, measurement levels and long variable names. Opens in
 * SPSS Statistics, PSPP, R (haven), Python (pyreadstat) and Stata imports.
 *
 * Limits of this first version (see docs/PLAN.md, milestone M4):
 * strings are capped at 255 bytes (longer open text is truncated and
 * reported in `warnings`); no compression; no missing-value definitions.
 */
import type { Survey } from "@wexmira/schema";
import { buildColumns, type Column, type ExportOptions, type ExportResponse } from "./columns.js";

const SYSMIS = -Number.MAX_VALUE;
const SPSS_EPOCH_OFFSET = 12_219_379_200; // seconds from 1582-10-14 to 1970-01-01
const MAX_STRING = 255;
const RESERVED = new Set(["ALL", "AND", "BY", "EQ", "GE", "GT", "LE", "LT", "NE", "NOT", "OR", "TO", "WITH"]);

class Writer {
  private chunks: Buffer[] = [];
  int32(n: number) {
    const b = Buffer.alloc(4);
    b.writeInt32LE(n);
    this.chunks.push(b);
  }
  float64(n: number) {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(n);
    this.chunks.push(b);
  }
  bytes(b: Buffer) {
    this.chunks.push(b);
  }
  /** Fixed-width text, space padded (or truncated at a UTF-8 boundary). */
  text(s: string, width: number, pad = 0x20) {
    const b = Buffer.alloc(width, pad);
    truncateUtf8(s, width).copy(b);
    this.chunks.push(b);
  }
  done(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

function truncateUtf8(s: string, maxBytes: number): Buffer {
  const b = Buffer.from(s, "utf8");
  if (b.length <= maxBytes) return b;
  let end = maxBytes;
  while (end > 0 && (b[end]! & 0xc0) === 0x80) end--; // don't cut inside a character
  return b.subarray(0, end);
}

const fmt = (type: number, width: number, decimals: number) => (type << 16) | (width << 8) | decimals;

interface SavVar {
  col: Column;
  name: string;
  short: string;
  width: number; // 0 = numeric, else string bytes
  segments: number;
  index: number; // 1-based dictionary index of the first segment
}

/** SPSS variable name: letter first, letters/digits/._@#$, max 64 bytes, unique ignoring case. */
function spssNames(cols: Column[]): { name: string; short: string }[] {
  const longSeen = new Set<string>();
  const shortSeen = new Set<string>();
  return cols.map((c, i) => {
    let name = c.name.replace(/[^A-Za-z0-9._@#$]/g, "_");
    if (!/^[A-Za-z@]/.test(name)) name = `v_${name}`;
    name = name.replace(/\.$/, "_").slice(0, 64);
    if (RESERVED.has(name.toUpperCase())) name = `${name}_`;
    let unique = name;
    for (let n = 2; longSeen.has(unique.toUpperCase()); n++) unique = `${name.slice(0, 60)}_${n}`;
    longSeen.add(unique.toUpperCase());

    let short = unique.toUpperCase().slice(0, 8);
    if (shortSeen.has(short) || Buffer.byteLength(short) > 8) short = `V${i + 1}`.slice(0, 8);
    for (let n = 1; shortSeen.has(short); n++) short = `V${i + 1}_${n}`.slice(0, 8);
    shortSeen.add(short);
    return { name: unique, short };
  });
}

function toSpssDate(iso: string | null): number {
  if (!iso) return SYSMIS;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? SYSMIS : ms / 1000 + SPSS_EPOCH_OFFSET;
}

export interface SavResult {
  buffer: Buffer;
  warnings: string[];
}

export function toSav(survey: Survey, responses: ExportResponse[], opts: ExportOptions & { fileLabel?: string } = {}): SavResult {
  const cols = buildColumns(survey, opts);
  const names = spssNames(cols);
  const warnings: string[] = [];

  // Size every string column to its longest value (bytes), 1..255.
  let index = 1;
  const vars: SavVar[] = cols.map((col, i) => {
    let width = 0;
    if (col.type === "string") {
      let max = 1;
      for (const r of responses) {
        const v = col.get(r);
        if (v !== null) max = Math.max(max, Buffer.byteLength(String(v)));
      }
      if (max > MAX_STRING) warnings.push(`${names[i]!.name}: text longer than ${MAX_STRING} bytes was truncated (longest ${max}).`);
      width = Math.min(max, MAX_STRING);
    }
    const segments = width === 0 ? 1 : Math.ceil(width / 8);
    const v: SavVar = { col, ...names[i]!, width, segments, index };
    index += segments;
    return v;
  });
  const caseSize = index - 1;

  const w = new Writer();
  // ---- file header record (176 bytes) ------------------------------------
  const d = new Date();
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]!;
  const p2 = (n: number) => String(n).padStart(2, "0");
  w.text("$FL2", 4);
  w.text("@(#) SPSS DATA FILE Wexmira (open source)", 60);
  w.int32(2); // layout code
  w.int32(caseSize);
  w.int32(0); // no compression
  w.int32(0); // no weight variable
  w.int32(responses.length);
  w.float64(100); // compression bias
  w.text(`${p2(d.getDate())} ${mon} ${p2(d.getFullYear() % 100)}`, 9);
  w.text(`${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`, 8);
  const title = typeof survey.title === "string" ? survey.title : (Object.values(survey.title)[0] ?? "");
  w.text(opts.fileLabel ?? title, 64);
  w.text("", 3, 0);

  // ---- variable records --------------------------------------------------
  for (const v of vars) {
    const f =
      v.width > 0 ? fmt(1, v.width, 0) : v.col.type === "datetime" ? fmt(22, 20, 0) : v.col.measure === "scale" ? fmt(5, 8, 2) : fmt(5, 8, 0);
    const label = truncateUtf8(v.col.label, 255);
    w.int32(2);
    w.int32(v.width);
    w.int32(label.length > 0 ? 1 : 0);
    w.int32(0); // no missing values
    w.int32(f);
    w.int32(f);
    w.text(v.short, 8);
    if (label.length > 0) {
      w.int32(label.length);
      const padded = Buffer.alloc(Math.ceil(label.length / 4) * 4, 0x20);
      label.copy(padded);
      w.bytes(padded);
    }
    for (let s = 1; s < v.segments; s++) {
      w.int32(2);
      w.int32(-1);
      w.int32(0);
      w.int32(0);
      w.int32(0);
      w.int32(0);
      w.text("", 8);
    }
  }

  // ---- value labels (type 3 + type 4 per numeric variable) ---------------
  for (const v of vars) {
    if (v.width > 0 || !v.col.valueLabels?.length) continue;
    w.int32(3);
    w.int32(v.col.valueLabels.length);
    for (const l of v.col.valueLabels) {
      w.float64(l.value);
      const lb = truncateUtf8(l.label, 120);
      const total = Math.ceil((lb.length + 1) / 8) * 8;
      const rec = Buffer.alloc(total, 0x20);
      rec[0] = lb.length;
      lb.copy(rec, 1);
      w.bytes(rec);
    }
    w.int32(4);
    w.int32(1);
    w.int32(v.index);
  }

  // ---- extension records -------------------------------------------------
  // 7.3 machine integer info
  w.int32(7);
  w.int32(3);
  w.int32(4);
  w.int32(8);
  for (const n of [1, 0, 0, -1, 1, 1, 2, 65001]) w.int32(n);
  // 7.4 machine floating-point info
  w.int32(7);
  w.int32(4);
  w.int32(8);
  w.int32(3);
  w.float64(SYSMIS);
  w.float64(Number.MAX_VALUE);
  w.bytes(Buffer.from([0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xef, 0xff])); // LOWEST
  // 7.11 display parameters: measure, width, alignment per variable
  w.int32(7);
  w.int32(11);
  w.int32(4);
  w.int32(vars.length * 3);
  for (const v of vars) {
    w.int32(v.col.measure === "scale" ? 3 : v.col.measure === "ordinal" ? 2 : 1);
    w.int32(v.width > 0 ? Math.min(Math.max(v.width, 8), 40) : v.col.type === "datetime" ? 20 : 8);
    w.int32(v.width > 0 ? 0 : 1);
  }
  // 7.13 long variable names
  const longNames = Buffer.from(vars.map((v) => `${v.short}=${v.name}`).join("\t"), "utf8");
  w.int32(7);
  w.int32(13);
  w.int32(1);
  w.int32(longNames.length);
  w.bytes(longNames);
  // 7.20 character encoding
  const enc = Buffer.from("UTF-8", "ascii");
  w.int32(7);
  w.int32(20);
  w.int32(1);
  w.int32(enc.length);
  w.bytes(enc);
  // dictionary termination
  w.int32(999);
  w.int32(0);

  // ---- data --------------------------------------------------------------
  for (const r of responses) {
    for (const v of vars) {
      const value = v.col.get(r);
      if (v.width > 0) {
        w.text(value === null ? "" : String(value), v.segments * 8);
      } else if (v.col.type === "datetime") {
        w.float64(toSpssDate(value === null ? null : String(value)));
      } else {
        w.float64(typeof value === "number" && Number.isFinite(value) ? value : SYSMIS);
      }
    }
  }
  return { buffer: w.done(), warnings };
}
