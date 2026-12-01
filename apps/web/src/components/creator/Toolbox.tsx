/**
 * Toolbox: every question type, grouped. Click adds to the selected page or
 * panel (or the last page); drag drops it at a position. New questions come
 * from ops.questionTemplate, the same template convert_question uses.
 */
import type { QuestionType } from "@wexmira/schema";

export const TYPE_LABELS: Record<QuestionType, string> = {
  single_choice: "Single choice",
  multiple_choice: "Checkboxes",
  dropdown: "Dropdown",
  tagbox: "Tag box (multi-select)",
  ranking: "Ranking",
  image_picker: "Image picker",
  boolean: "Yes / No",
  open_text: "Text",
  multiple_text: "Multiple text boxes",
  date: "Date",
  file_upload: "File upload",
  signature: "Signature",
  rating: "Rating",
  nps: "NPS (0-10)",
  csat: "CSAT",
  ces: "Customer effort (CES)",
  slider: "Slider / range",
  matrix: "Matrix (single choice)",
  matrix_dropdown: "Matrix (dropdowns)",
  matrix_dynamic: "Dynamic matrix (add rows)",
  panel: "Panel (group)",
  dynamic_panel: "Dynamic panel (repeat)",
  statement: "Statement (text)",
  image: "Image",
  expression: "Calculated value",
};

export const TOOL_GROUPS: { name: string; types: QuestionType[] }[] = [
  { name: "Choice", types: ["single_choice", "multiple_choice", "dropdown", "tagbox", "ranking", "image_picker", "boolean"] },
  { name: "Text and input", types: ["open_text", "multiple_text", "date", "file_upload", "signature"] },
  { name: "Scales and CX", types: ["rating", "nps", "csat", "ces", "slider"] },
  { name: "Matrices", types: ["matrix", "matrix_dropdown", "matrix_dynamic"] },
  { name: "Layout", types: ["panel", "dynamic_panel", "statement", "image", "expression"] },
];

export const DRAG_TYPE = "application/x-wexmira-type";
export const DRAG_QUESTION = "application/x-wexmira-question";

export function Toolbox({ onAdd, target }: { onAdd: (type: QuestionType) => void; target: string }) {
  return (
    <aside className="toolbox card" aria-label="Toolbox">
      <h3>Add a question</h3>
      <p className="small muted">
        Click to add to <span className="mono">{target}</span>, or drag onto a page.
      </p>
      {TOOL_GROUPS.map((g) => (
        <div key={g.name} className="tool-group">
          <h4>{g.name}</h4>
          {g.types.map((t) => (
            <button
              key={t}
              type="button"
              className={`tool type-${t}`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, t);
                e.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() => onAdd(t)}
              aria-label={`Add ${TYPE_LABELS[t]}`}
            >
              {TYPE_LABELS[t]}
            </button>
          ))}
        </div>
      ))}
    </aside>
  );
}
