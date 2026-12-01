/**
 * Property grid driven by the survey format's JSON Schema (generated from the
 * Zod types in @wexmira/schema), so every field of every question type, page,
 * setting and theme can be edited without a hand-written form per type.
 * Text in several languages edits the current language; conditions open the
 * condition builder; lists of options/rows/columns/items get a list editor;
 * anything else (answer-shaped values) gets a small JSON box.
 */
import { useEffect, useState } from "react";
import type { Condition, Survey } from "@wexmira/schema";
import { lt, setLt, type LText } from "../../util";
import { ConditionEditor } from "./ConditionEditor";

export type JsonSchema = {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: JsonSchema | boolean;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  pattern?: string;
  format?: string;
  $ref?: string;
  default?: unknown;
};

const CONDITION_KEYS = new Set(["showIf", "enableIf", "requiredIf", "if", "when"]);

export type FieldKind = "localized" | "condition" | "bool" | "number" | "enum" | "text" | "color" | "image" | "list" | "blocks" | "strings" | "object" | "json";

/** Picture fields (ImageUrl): imageUrl, logoUrl, and url inside a picture object (not link buttons). */
const isImageField = (key: string, s: JsonSchema) => key === "imageUrl" || key === "logoUrl" || (key === "url" && !/link/i.test(s.description ?? ""));

const variants = (s: JsonSchema) => s.anyOf ?? s.oneOf ?? [];

/** What editor a property gets. */
export function fieldKind(key: string, s: JsonSchema): FieldKind {
  if (CONDITION_KEYS.has(key)) return "condition";
  const v = variants(s);
  if (v.length === 2 && v.some((x) => x.type === "string") && v.some((x) => x.type === "object")) return "localized";
  if (v.length && v.every((x) => x.const !== undefined)) return "enum";
  if (s.enum) return "enum";
  if (s.type === "boolean") return "bool";
  if (s.type === "number" || s.type === "integer") return "number";
  if (s.type === "string") return s.pattern?.includes("0-9a-fA-F") ? "color" : isImageField(key, s) ? "image" : "text";
  if (s.type === "array" && s.items?.type === "string") return "strings";
  if (s.type === "array" && s.items && variants(s.items).length && variants(s.items).every((x) => x.properties?.type?.const !== undefined)) return "blocks";
  if (s.type === "array" && s.items?.type === "object" && s.items.properties) return "list";
  if (s.type === "object" && s.properties) return "object";
  return "json";
}

export const humanize = (key: string) =>
  key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/\bIf\b/, "if")
    .replace(/\bUrl\b/, "URL");

export interface GridCtx {
  survey: Survey;
  lang: string;
  defaultLang: string;
  disabled?: boolean;
  /** The element being edited, so its conditions can't refer to itself. */
  selfId?: string;
  /** Choose a picture from the media library (picture fields get a "Choose…" button). */
  pickImage?: () => Promise<string | null>;
  /** Put in front of every label, e.g. "Dark " for the dark-mode colours. */
  labelPrefix?: string;
}

export function FieldGrid({ schema, value, onPatch, skip = [], ctx, order }: { schema: JsonSchema; value: Record<string, unknown>; onPatch: (key: string, v: unknown | null) => void; skip?: string[]; ctx: GridCtx; order?: string[] }) {
  const keys = Object.keys(schema.properties ?? {}).filter((k) => !skip.includes(k));
  if (order) keys.sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999));
  return (
    <div className="fields">
      {keys.map((k) => (
        <Field key={k} name={k} schema={schema.properties![k]!} value={value[k]} required={schema.required?.includes(k) ?? false} onChange={(v) => onPatch(k, v)} ctx={ctx} />
      ))}
    </div>
  );
}

function Field({ name, schema, value, required, onChange, ctx }: { name: string; schema: JsonSchema; value: unknown; required: boolean; onChange: (v: unknown | null) => void; ctx: GridCtx }) {
  const kind = fieldKind(name, schema);
  const label = `${ctx.labelPrefix ?? ""}${humanize(name)}`;
  const help = schema.description;
  const head = (
    <span className="field-label">
      {label}
      {required && <span className="req" title="Required">*</span>}
      {help && (
        <span className="help" title={help} aria-label={help}>
          ?
        </span>
      )}
    </span>
  );
  switch (kind) {
    case "bool":
      return (
        <label className="check field field-bool">
          <input type="checkbox" disabled={ctx.disabled} checked={value === true} onChange={(e) => onChange(e.target.checked ? true : null)} aria-label={label} />
          {head}
        </label>
      );
    case "localized":
      return (
        <label className="field">
          {head}
          <TextBox
            value={lt(value as LText, ctx.lang)}
            multiline={/description|message|html|^text$/i.test(name)}
            disabled={ctx.disabled}
            label={label}
            onSave={(t) => onChange(t === "" && !required ? null : setLt(value as LText, ctx.lang, t, ctx.defaultLang))}
          />
          {ctx.lang !== ctx.defaultLang && <span className="small muted">{ctx.defaultLang}: {lt(value as LText, ctx.defaultLang) || "–"}</span>}
        </label>
      );
    case "text":
      return (
        <label className="field">
          {head}
          <TextBox value={value === undefined ? "" : String(value)} disabled={ctx.disabled} label={label} onSave={(t) => onChange(t === "" ? null : t)} />
        </label>
      );
    case "color":
      return (
        <label className="field field-color">
          {head}
          <span className="row">
            <input type="color" disabled={ctx.disabled} aria-label={`${label} colour`} value={typeof value === "string" && value.length === 7 ? value : "#000000"} onChange={(e) => onChange(e.target.value)} />
            <TextBox value={value === undefined ? "" : String(value)} disabled={ctx.disabled} label={label} onSave={(t) => onChange(t === "" ? null : t)} />
          </span>
        </label>
      );
    case "image":
      return (
        <div className="field field-image">
          {head}
          <span className="row">
            {typeof value === "string" && value && <img className="field-thumb" src={value} alt="" />}
            <TextBox value={value === undefined ? "" : String(value)} disabled={ctx.disabled} label={label} placeholder="/media/… or https://…" onSave={(t) => onChange(t === "" ? null : t)} />
            {ctx.pickImage && !ctx.disabled && (
              <button type="button" className="small" aria-label={`Choose ${label.toLowerCase()} from the media library`} onClick={() => void ctx.pickImage!().then((u) => u && onChange(u))}>
                Choose…
              </button>
            )}
          </span>
        </div>
      );
    case "blocks":
      return (
        <div className="field field-wide">
          {head}
          <BlocksEditor schema={schema.items!} value={Array.isArray(value) ? (value as Record<string, unknown>[]) : []} onChange={(v) => onChange(v.length ? v : null)} ctx={ctx} />
        </div>
      );
    case "number":
      return (
        <label className="field">
          {head}
          <TextBox
            type="number"
            value={value === undefined ? "" : String(value)}
            disabled={ctx.disabled}
            label={label}
            onSave={(t) => onChange(t === "" ? null : schema.type === "integer" ? Math.round(Number(t)) : Number(t))}
            min={schema.minimum}
            max={schema.maximum}
          />
        </label>
      );
    case "enum": {
      const options = schema.enum ?? variants(schema).map((x) => x.const);
      return (
        <label className="field">
          {head}
          <select disabled={ctx.disabled} aria-label={label} value={value === undefined ? "" : JSON.stringify(value)} onChange={(e) => onChange(e.target.value === "" ? null : JSON.parse(e.target.value))}>
            <option value="">{required ? "(choose)" : "(default)"}</option>
            {options.map((o) => (
              <option key={JSON.stringify(o)} value={JSON.stringify(o)}>
                {String(o).replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </label>
      );
    }
    case "strings":
      return (
        <label className="field">
          {head}
          <TextBox value={Array.isArray(value) ? value.join(", ") : ""} disabled={ctx.disabled} label={label} placeholder="comma separated" onSave={(t) => onChange(t.trim() ? t.split(",").map((x) => x.trim()).filter(Boolean) : null)} />
        </label>
      );
    case "condition":
      return (
        <div className="field field-wide">
          {head}
          <StagedCondition value={value as Condition | undefined} onSave={onChange} ctx={ctx} label={label} />
        </div>
      );
    case "list":
      return (
        <div className="field field-wide">
          {head}
          <ListEditor schema={schema.items!} value={Array.isArray(value) ? (value as Record<string, unknown>[]) : []} name={name} onChange={(v) => onChange(v.length || required ? v : null)} ctx={ctx} />
        </div>
      );
    case "object":
      return (
        <details className="field field-wide sub" open={value !== undefined}>
          <summary>{head}</summary>
          <FieldGrid
            schema={schema}
            value={(value as Record<string, unknown>) ?? {}}
            ctx={ctx}
            onPatch={(k, v) => {
              const next = { ...((value as Record<string, unknown>) ?? {}) };
              if (v === null) delete next[k];
              else next[k] = v;
              onChange(Object.keys(next).length ? next : null);
            }}
          />
        </details>
      );
    default:
      return (
        <div className="field field-wide">
          {head}
          <JsonBox value={value} label={label} disabled={ctx.disabled} onSave={onChange} />
        </div>
      );
  }
}

/** Input that saves on Enter or when it loses focus (not on every key). */
export function TextBox({ value, onSave, label, multiline, disabled, type, placeholder, min, max }: { value: string; onSave: (v: string) => void; label: string; multiline?: boolean; disabled?: boolean; type?: string; placeholder?: string; min?: number; max?: number }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = () => {
    if (draft !== value) onSave(draft.trim());
  };
  const common = {
    value: draft,
    disabled,
    placeholder,
    "aria-label": label,
    onChange: (e: React.ChangeEvent<HTMLInputElement & HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: save,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && !(multiline && e.shiftKey)) {
        e.preventDefault();
        save();
      }
      if (e.key === "Escape") setDraft(value);
    },
  };
  return multiline ? <textarea rows={2} {...common} /> : <input type={type ?? "text"} min={min} max={max} {...common} />;
}

function JsonBox({ value, onSave, label, disabled }: { value: unknown; onSave: (v: unknown | null) => void; label: string; disabled?: boolean }) {
  const text = value === undefined ? "" : JSON.stringify(value);
  const [draft, setDraft] = useState(text);
  const [bad, setBad] = useState(false);
  useEffect(() => setDraft(text), [text]);
  return (
    <span className="stack-tight">
      <input
        className={`mono ${bad ? "invalid" : ""}`}
        aria-label={label}
        disabled={disabled}
        value={draft}
        placeholder="JSON, e.g. 3 or &quot;opt1&quot; or [&quot;a&quot;,&quot;b&quot;]"
        onChange={(e) => {
          setDraft(e.target.value);
          setBad(false);
        }}
        onBlur={() => {
          if (draft === text) return;
          if (draft.trim() === "") return onSave(null);
          try {
            onSave(JSON.parse(draft));
          } catch {
            setBad(true);
          }
        }}
      />
      {bad && <span className="small bad">Not valid JSON.</span>}
    </span>
  );
}

function StagedCondition({ value, onSave, ctx, label }: { value: Condition | undefined; onSave: (c: Condition | null) => void; ctx: GridCtx; label: string }) {
  const [draft, setDraft] = useState<Condition | undefined>(value);
  const key = JSON.stringify(value ?? null);
  useEffect(() => setDraft(value), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(draft ?? null) !== key;
  if (ctx.disabled) return <span className="small">{value ? <code>{JSON.stringify(value)}</code> : "Always"}</span>;
  return (
    <div>
      <ConditionEditor value={draft} onChange={(c) => setDraft(c ?? undefined)} survey={ctx.survey} lang={ctx.lang} label={label} exclude={ctx.selfId} />
      {dirty && (
        <div className="row">
          <button type="button" className="primary small" onClick={() => onSave(draft ?? null)}>
            Save condition
          </button>
          <button type="button" className="ghost small" onClick={() => setDraft(value)}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

/** Options, rows, columns, items, validators: one row per entry, simple fields inline, the rest under "more". */
export function ListEditor({ schema, value, onChange, ctx, name }: { schema: JsonSchema; value: Record<string, unknown>[]; onChange: (v: Record<string, unknown>[]) => void; ctx: GridCtx; name: string }) {
  const props = schema.properties ?? {};
  const inline = Object.keys(props).filter((k) => ["id", "label", "value", "cellType", "imageUrl", "expr", "message", "inputType", "color", "at", "url", "style"].includes(k));
  const more = Object.keys(props).filter((k) => !inline.includes(k));
  const [open, setOpen] = useState<number | null>(null);
  const [bulk, setBulk] = useState<string | null>(null);
  const set = (i: number, k: string, v: unknown) =>
    onChange(
      value.map((x, j) => {
        if (j !== i) return x;
        const next = { ...x };
        if (v === null || v === undefined) delete next[k];
        else next[k] = v;
        return next;
      }),
    );
  const freshId = () => {
    const prefix = name === "rows" ? "row" : name === "columns" ? "col" : name === "items" ? "item" : "opt";
    let n = value.length + 1;
    while (value.some((x) => x.id === `${prefix}${n}`)) n++;
    return `${prefix}${n}`;
  };
  const blank = (): Record<string, unknown> => {
    const id = "id" in props ? { id: freshId() } : {};
    const o: Record<string, unknown> = { ...id };
    for (const r of schema.required ?? []) {
      if (r === "id") continue;
      const k = fieldKind(r, props[r]!);
      o[r] = k === "localized" || k === "text" ? (r === "label" ? `${humanize(name).replace(/s$/, "")} ${value.length + 1}` : r === "imageUrl" ? "https://" : r === "expr" ? "true" : "") : k === "enum" ? (props[r]!.enum ?? [])[0] : "";
    }
    return o;
  };
  const move = (i: number, d: number) => {
    const next = [...value];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <div className="list-editor">
      <table className="table compact">
        <thead>
          <tr>
            {inline.map((k) => (
              <th key={k}>{humanize(k)}</th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {value.map((row, i) => (
            <ListRow key={i} row={row} i={i} count={value.length} inline={inline} more={more} props={props} open={open === i} setOpen={(o) => setOpen(o ? i : null)} set={set} move={move} remove={() => onChange(value.filter((_, j) => j !== i))} ctx={ctx} name={name} />
          ))}
        </tbody>
      </table>
      {!ctx.disabled && (
        <div className="row">
          <button type="button" className="ghost small" onClick={() => onChange([...value, blank()])}>
            + Add {humanize(name).toLowerCase().replace(/s$/, "")}
          </button>
          {"label" in props && "id" in props && (
            <button type="button" className="ghost small" onClick={() => setBulk(bulk === null ? value.map((x) => lt(x.label as LText, ctx.lang)).join("\n") : null)}>
              Bulk edit
            </button>
          )}
        </div>
      )}
      {bulk !== null && (
        <div className="stack-tight">
          <textarea rows={6} aria-label={`Bulk edit ${name}`} value={bulk} onChange={(e) => setBulk(e.target.value)} />
          <span className="small muted">One per line. Existing entries keep their ids (and codes) by position; new lines get new ids.</span>
          <div className="row">
            <button
              type="button"
              className="primary small"
              onClick={() => {
                const lines = bulk.split("\n").map((l) => l.trim()).filter(Boolean);
                const next: Record<string, unknown>[] = [];
                lines.forEach((l, i) => {
                  const old = value[i];
                  if (old) next.push({ ...old, label: setLt(old.label as LText, ctx.lang, l, ctx.defaultLang) });
                  else {
                    const prefix = name === "rows" ? "row" : name === "columns" ? "col" : name === "items" ? "item" : "opt";
                    let n = i + 1;
                    while ([...value, ...next].some((x) => x.id === `${prefix}${n}`)) n++;
                    next.push({ ...blank(), id: `${prefix}${n}`, label: l });
                  }
                });
                onChange(next);
                setBulk(null);
              }}
            >
              Apply
            </button>
            <button type="button" className="ghost small" onClick={() => setBulk(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ListRow({ row, i, count, inline, more, props, open, setOpen, set, move, remove, ctx, name }: { row: Record<string, unknown>; i: number; count: number; inline: string[]; more: string[]; props: Record<string, JsonSchema>; open: boolean; setOpen: (o: boolean) => void; set: (i: number, k: string, v: unknown) => void; move: (i: number, d: number) => void; remove: () => void; ctx: GridCtx; name: string }) {
  const what = `${humanize(name).replace(/s$/, "").toLowerCase()} ${i + 1}`;
  return (
    <>
      <tr>
        {inline.map((k) => {
          const kind = fieldKind(k, props[k]!);
          const v = row[k];
          return (
            <td key={k}>
              {kind === "enum" ? (
                <select disabled={ctx.disabled} aria-label={`${humanize(k)} of ${what}`} value={v === undefined ? "" : String(v)} onChange={(e) => set(i, k, e.target.value || null)}>
                  {!(props[k]!.enum ?? []).includes(v) && <option value="">(default)</option>}
                  {(props[k]!.enum ?? []).map((o) => (
                    <option key={String(o)} value={String(o)}>
                      {String(o).replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              ) : (
                <TextBox
                  value={kind === "localized" ? lt(v as LText, ctx.lang) : v === undefined ? "" : String(v)}
                  disabled={ctx.disabled}
                  label={`${humanize(k)} of ${what}`}
                  onSave={(t) =>
                    set(i, k, kind === "localized" ? setLt(v as LText, ctx.lang, t, ctx.defaultLang) : t === "" ? null : k === "value" && t.trim() !== "" && !Number.isNaN(Number(t)) ? Number(t) : t)
                  }
                />
              )}
            </td>
          );
        })}
        <td className="actions">
          {!ctx.disabled && (
            <>
              <button type="button" className="ghost tiny" disabled={i === 0} aria-label={`Move ${what} up`} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button type="button" className="ghost tiny" disabled={i === count - 1} aria-label={`Move ${what} down`} onClick={() => move(i, 1)}>
                ↓
              </button>
              {more.length > 0 && (
                <button type="button" className={`ghost tiny ${open ? "on" : ""}`} aria-expanded={open} aria-label={`More settings for ${what}`} onClick={() => setOpen(!open)}>
                  ⋯
                </button>
              )}
              <button type="button" className="ghost tiny danger" aria-label={`Remove ${what}`} onClick={remove}>
                ×
              </button>
            </>
          )}
        </td>
      </tr>
      {open && (
        <tr className="more-row">
          <td colSpan={inline.length + 1}>
            <FieldGrid schema={{ properties: Object.fromEntries(more.map((k) => [k, props[k]!])) }} value={row} ctx={ctx} onPatch={(k, v) => set(i, k, v)} />
          </td>
        </tr>
      )}
    </>
  );
}

/** Content blocks (welcome, end and closed pages): one card per block, its fields from that block type's schema. */
export function BlocksEditor({ schema, value, onChange, ctx }: { schema: JsonSchema; value: Record<string, unknown>[]; onChange: (v: Record<string, unknown>[]) => void; ctx: GridCtx }) {
  const types = variants(schema).map((v) => ({ type: String(v.properties!.type!.const), schema: v }));
  const [adding, setAdding] = useState("");
  const schemaOf = (t: unknown) => types.find((x) => x.type === t)?.schema;
  const set = (i: number, k: string, v: unknown) =>
    onChange(
      value.map((b, j) => {
        if (j !== i) return b;
        const next = { ...b };
        if (v === null || v === undefined) delete next[k];
        else next[k] = v;
        return next;
      }),
    );
  const blank = (t: string): Record<string, unknown> => {
    const s = schemaOf(t)!;
    const o: Record<string, unknown> = { type: t };
    for (const r of s.required ?? []) {
      if (r === "type") continue;
      const k = fieldKind(r, s.properties![r]!);
      o[r] = r === "until" ? new Date(Date.now() + 7 * 86400_000).toISOString().replace(/\.\d+Z$/, "Z") : r === "height" ? 24 : r === "url" ? "https://" : k === "localized" || k === "text" ? (r === "alt" ? "" : `New ${t}`) : "";
    }
    return o;
  };
  const move = (i: number, d: number) => {
    const next = [...value];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <div className="blocks-editor">
      {value.map((b, i) => {
        const s = schemaOf(b.type);
        const what = `${String(b.type)} block ${i + 1}`;
        return (
          <div key={i} className="block-card" aria-label={what} role="group">
            <div className="row">
              <span className="pill">{String(b.type)}</span>
              {!ctx.disabled && (
                <span className="actions" style={{ marginLeft: "auto" }}>
                  <button type="button" className="ghost tiny" disabled={i === 0} aria-label={`Move ${what} up`} onClick={() => move(i, -1)}>
                    ↑
                  </button>
                  <button type="button" className="ghost tiny" disabled={i === value.length - 1} aria-label={`Move ${what} down`} onClick={() => move(i, 1)}>
                    ↓
                  </button>
                  <button type="button" className="ghost tiny danger" aria-label={`Remove ${what}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </span>
              )}
            </div>
            {s ? <FieldGrid schema={s} value={b} skip={["type"]} ctx={ctx} onPatch={(k, v) => set(i, k, v)} /> : <code className="small">{JSON.stringify(b)}</code>}
          </div>
        );
      })}
      {!ctx.disabled && (
        <div className="row">
          <select aria-label="Block type to add" value={adding} onChange={(e) => setAdding(e.target.value)}>
            <option value="">Add a block…</option>
            {types.map((t) => (
              <option key={t.type} value={t.type}>
                {t.type}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="ghost small"
            disabled={!adding}
            onClick={() => {
              onChange([...value, blank(adding)]);
              setAdding("");
            }}
          >
            + Add block
          </button>
        </div>
      )}
    </div>
  );
}
