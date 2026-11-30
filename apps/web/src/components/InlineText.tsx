import { useEffect, useRef, useState } from "react";

/** Text that turns into an input on click; Enter or leaving the field saves, Escape cancels. */
export function InlineText({
  value,
  onSave,
  label,
  disabled,
  multiline,
  placeholder,
}: {
  value: string;
  onSave: (v: string) => Promise<unknown> | void;
  label: string;
  disabled?: boolean;
  multiline?: boolean;
  placeholder?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (editing) ref.current?.select();
  }, [editing]);

  if (disabled) return <span>{value || <span className="muted">{placeholder ?? "–"}</span>}</span>;
  if (!editing)
    return (
      <button type="button" className="inline-text" aria-label={`Edit ${label}`} title="Click to edit" onClick={() => setEditing(true)}>
        {value || <span className="muted">{placeholder ?? "Add text"}</span>}
      </button>
    );

  const save = async () => {
    setEditing(false);
    if (draft.trim() !== value && draft.trim()) await onSave(draft.trim());
    else setDraft(value);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setDraft(value);
      setEditing(false);
    }
    if (e.key === "Enter" && !(multiline && e.shiftKey)) {
      e.preventDefault();
      void save();
    }
  };
  const common = { ref, value: draft, "aria-label": label, className: "inline-input", onChange: (e: React.ChangeEvent<HTMLInputElement & HTMLTextAreaElement>) => setDraft(e.target.value), onBlur: () => void save(), onKeyDown: keys };
  return multiline ? <textarea rows={2} {...common} /> : <input {...common} />;
}
