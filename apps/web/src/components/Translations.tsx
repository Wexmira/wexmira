/**
 * Translations: the survey's languages and a side-by-side table of every text
 * (source in the default language, translation in the chosen one), with a
 * missing-only filter and CSV export/import for translators. Uses
 * get_translations / set_translation, the same tools agents use.
 */
import { useEffect, useMemo, useState } from "react";
import { errorText, tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { TextBox } from "./creator/FieldGrid";

interface Row {
  key: string;
  source: string;
  translation: string | null;
}

export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  si: "සිංහල Sinhala",
  ta: "தமிழ் Tamil",
  hi: "हिन्दी Hindi",
  bn: "বাংলা Bengali",
  ur: "اردو Urdu",
  ar: "العربية Arabic",
  fr: "Français",
  de: "Deutsch",
  es: "Español",
  pt: "Português",
  it: "Italiano",
  nl: "Nederlands",
  ru: "Русский",
  zh: "中文 Chinese",
  ja: "日本語 Japanese",
  ko: "한국어 Korean",
  ms: "Bahasa Melayu",
  id: "Bahasa Indonesia",
  th: "ไทย Thai",
  vi: "Tiếng Việt",
};

export function Translations() {
  const { detail, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const def = s.defaultLanguage ?? "en";
  const langs = s.languages?.length ? s.languages : [def];
  const others = langs.filter((l) => l !== def);
  const [target, setTarget] = useState(others[0] ?? "si");
  const [rows, setRows] = useState<Row[]>([]);
  const [missingOnly, setMissingOnly] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [adding, setAdding] = useState("");

  useEffect(() => {
    tool<{ texts: Row[] }>("get_translations", { surveyId: detail.id, language: target })
      .then((r) => setRows(r.texts))
      .catch((e) => setError(errorText(e)));
  }, [detail.id, detail.revision, target]);

  const shown = useMemo(() => rows.filter((r) => !missingOnly || !r.translation), [rows, missingOnly]);
  const done = rows.filter((r) => r.translation).length;

  const setLanguages = (next: string[]) => edit("update_survey_settings", { languages: next.length > 1 ? next : null });
  const save = (texts: Record<string, string>) => edit("set_translation", { language: target, texts });

  const exportCsv = () => {
    const csv = "﻿key,source,translation\r\n" + rows.map((r) => [r.key, r.source, r.translation ?? ""].map(csvCell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `${detail.id}-${target}.csv`;
    a.click();
  };
  const importCsv = async (file: File) => {
    setError("");
    setNotice("");
    const table = parseCsv((await file.text()).replace(/^﻿/, ""));
    const head = table[0]?.map((h) => h.trim().toLowerCase()) ?? [];
    const k = head.indexOf("key");
    const t = head.indexOf("translation");
    if (k < 0 || t < 0) return setError("The CSV needs the columns key and translation (export one to see the layout).");
    const known = new Set(rows.map((r) => r.key));
    const texts: Record<string, string> = {};
    let unknown = 0;
    for (const line of table.slice(1)) {
      const key = line[k]?.trim();
      const text = line[t]?.trim();
      if (!key || !text) continue;
      if (known.has(key)) texts[key] = text;
      else unknown++;
    }
    if (!Object.keys(texts).length) return setError("No translations found in the file.");
    if (await save(texts)) setNotice(`Imported ${Object.keys(texts).length} translations${unknown ? ` (${unknown} unknown keys skipped)` : ""}.`);
  };

  return (
    <div className="translations">
      <section className="card" aria-label="Languages">
        <div className="card-head">
          <h3>Languages</h3>
        </div>
        <div className="row wrap">
          {langs.map((l) => (
            <span key={l} className={`lang-chip ${l === target ? "on" : ""}`}>
              <button type="button" className="ghost small" onClick={() => l !== def && setTarget(l)} disabled={l === def} aria-label={`Translate to ${l}`}>
                {LANGUAGE_NAMES[l] ?? l} {l === def && <span className="badge">default</span>}
              </button>
              {canEdit && l !== def && (
                <button type="button" className="ghost tiny danger" aria-label={`Remove language ${l}`} onClick={() => confirm(`Stop offering ${LANGUAGE_NAMES[l] ?? l}? The translations stay in the survey.`) && setLanguages(langs.filter((x) => x !== l))}>
                  ×
                </button>
              )}
            </span>
          ))}
          {canEdit && (
            <form
              className="row"
              onSubmit={async (e) => {
                e.preventDefault();
                const code = adding;
                if (!code || langs.includes(code)) return;
                // Clear the box now (not after the save), so typing the next language isn't wiped by a late reset.
                setAdding("");
                if (await setLanguages([...langs, code])) setTarget(code);
                else setAdding(code);
              }}
            >
              <input list="lang-codes" aria-label="Add language" placeholder="si, ta, fr…" className="w-num" value={adding} onChange={(e) => setAdding(e.target.value.trim())} />
              <datalist id="lang-codes">
                {Object.entries(LANGUAGE_NAMES).map(([c, n]) => (
                  <option key={c} value={c}>
                    {n}
                  </option>
                ))}
              </datalist>
              <button disabled={!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(adding)}>Add language</button>
            </form>
          )}
        </div>
        <p className="small muted">Respondents pick a language on the survey page (or open the link with ?lang=si). Buttons and messages come in English, Sinhala and Tamil; other languages show English buttons.</p>
      </section>

      {error && <p className="error">{error}</p>}
      {notice && <p className="success">{notice}</p>}

      <section className="card" aria-label={`Translation to ${target}`}>
        <div className="card-head">
          <h3>
            {LANGUAGE_NAMES[def] ?? def} → {LANGUAGE_NAMES[target] ?? target}
          </h3>
          <span className="pill">
            {done} / {rows.length} translated
          </span>
          <span className="spacer" />
          <label className="check small">
            <input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} /> missing only
          </label>
          <button type="button" className="small" onClick={exportCsv}>
            Export CSV
          </button>
          {canEdit && (
            <label className="button small file-button">
              Import CSV
              <input type="file" accept=".csv,text/csv" aria-label="Import translations CSV" onChange={(e) => e.target.files?.[0] && void importCsv(e.target.files[0])} />
            </label>
          )}
        </div>
        <div className="bar" aria-hidden>
          <div style={{ width: `${rows.length ? (done / rows.length) * 100 : 0}%` }} />
        </div>
        <table className="table compact translation-table">
          <thead>
            <tr>
              <th>Key</th>
              <th>{def}</th>
              <th>{target}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.key} className={r.translation ? "" : "missing"}>
                <td className="mono small">{r.key}</td>
                <td>{r.source}</td>
                <td lang={target}>
                  {canEdit ? <TextBox value={r.translation ?? ""} label={`${target} for ${r.key}`} multiline={r.source.length > 60} onSave={(t) => t && save({ [r.key]: t })} placeholder="Add translation" /> : (r.translation ?? <span className="muted">–</span>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    out.push(row);
  }
  return out;
}
