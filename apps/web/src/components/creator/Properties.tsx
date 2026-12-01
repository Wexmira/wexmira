/**
 * Property panel for the selected question or page. Every field of the type
 * is editable (FieldGrid over the format's JSON Schema); changing the type uses
 * convert_question and changing the id uses rename_id, exactly like an agent.
 */
import { useMemo, useState } from "react";
import { Page as PageSchema, Question as QuestionSchema, QUESTION_TYPES, allQuestions, surveyJsonSchema, type Question, type QuestionType } from "@wexmira/schema";
import { useSurvey } from "../../pages/SurveyDetail";
import { FieldGrid, TextBox, type GridCtx, type JsonSchema } from "./FieldGrid";
import { TYPE_LABELS } from "./Toolbox";

export type Selection = { kind: "question" | "page"; id: string } | null;

const schemaCache = new Map<string, JsonSchema>();
export function schemaFor(type: QuestionType | "page"): JsonSchema {
  let s = schemaCache.get(type);
  if (!s) {
    const zod = type === "page" ? PageSchema : QuestionSchema.options.find((o) => o.shape.type.value === type)!;
    s = surveyJsonSchema(zod) as JsonSchema;
    schemaCache.set(type, s);
  }
  return s;
}

/** The order fields appear in: the common ones first. */
const ORDER = ["title", "description", "required", "placeholder", "inputType", "multiline", "options", "rows", "columns", "cellOptions", "items", "showIf", "enableIf", "requiredIf"];

export function Properties({ selected, onSelect }: { selected: Selection; onSelect: (s: Selection) => void }) {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const def = s.defaultLanguage ?? "en";
  const q = useMemo(() => (selected?.kind === "question" ? allQuestions(s).find((x) => x.id === selected.id) : undefined), [s, selected]);
  const page = selected?.kind === "page" ? s.pages.find((p) => p.id === selected.id) : undefined;
  const ctx: GridCtx = { survey: s, lang, defaultLang: def, disabled: !canEdit, selfId: selected?.id };

  if (!q && !page)
    return (
      <aside className="props card" aria-label="Properties">
        <h3>Properties</h3>
        <p className="muted small">Select a question or a page to edit all of its settings: texts, options, validation, conditions, defaults and quiz answers.</p>
      </aside>
    );

  if (page)
    return (
      <aside className="props card" aria-label="Properties">
        <div className="card-head">
          <span className="kind kind-page">Page</span>
          <IdField id={page.id} disabled={!canEdit} onRename={async (to) => (await edit("rename_id", { from: page.id, to })) && onSelect({ kind: "page", id: to })} />
        </div>
        <FieldGrid
          schema={schemaFor("page")}
          value={page as unknown as Record<string, unknown>}
          skip={["id", "questions", "logic"]}
          order={ORDER}
          ctx={ctx}
          onPatch={(k, v) => (k === "showIf" ? edit("set_display_condition", { targetId: page.id, condition: v }) : edit("update_page", { pageId: page.id, [k]: v }))}
        />
      </aside>
    );

  const question = q as Question;
  const isPanel = question.type === "panel" || question.type === "dynamic_panel";
  return (
    <aside className="props card" aria-label="Properties">
      <div className="card-head">
        <IdField id={question.id} disabled={!canEdit} onRename={async (to) => (await edit("rename_id", { from: question.id, to })) && onSelect({ kind: "question", id: to })} />
        <span className="spacer" />
        <label className="row small">
          Type
          <select
            aria-label="Question type"
            disabled={!canEdit}
            value={question.type}
            onChange={(e) => {
              const to = e.target.value;
              if (confirm(`Change ${question.id} to ${TYPE_LABELS[to as QuestionType] ?? to}? Settings that don't fit the new type are dropped.`)) void edit("convert_question", { questionId: question.id, type: to });
            }}
          >
            {QUESTION_TYPES.filter((t) => isPanel === (t === "panel" || t === "dynamic_panel")).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t] ?? t}
              </option>
            ))}
          </select>
        </label>
      </div>
      <FieldGrid
        schema={schemaFor(question.type)}
        value={question as unknown as Record<string, unknown>}
        skip={["id", "type", "questions", "template"]}
        order={ORDER}
        ctx={ctx}
        onPatch={(k, v) => edit("update_question", { questionId: question.id, patch: { [k]: v } })}
      />
    </aside>
  );
}

function IdField({ id, onRename, disabled }: { id: string; onRename: (to: string) => void; disabled: boolean }) {
  const [editing, setEditing] = useState(false);
  if (!editing || disabled)
    return (
      <span className="row">
        <span className="mono">{id}</span>
        {!disabled && (
          <button type="button" className="ghost tiny" title="Rename (updates every condition, jump and piping token)" aria-label={`Rename ${id}`} onClick={() => setEditing(true)}>
            rename
          </button>
        )}
      </span>
    );
  return (
    <TextBox
      value={id}
      label={`New id for ${id}`}
      onSave={(to) => {
        setEditing(false);
        if (to && to !== id) onRename(to);
      }}
    />
  );
}
