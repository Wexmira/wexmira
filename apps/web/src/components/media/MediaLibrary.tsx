/**
 * The media library: pictures for logos, backgrounds, welcome and end pages,
 * question headers and image-picker answers. Upload from this computer
 * (several at once) or from a URL, search, edit alt text, copy the URL, see
 * which surveys use a picture, delete. The same library agents fill with
 * upload_image. In picker mode a click chooses a picture.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText, type ApiError } from "../../api";
import { useCan } from "../../auth";
import { TextBox } from "../creator/FieldGrid";
import { Image as ImageIcon } from "lucide-react";
import { EmptyState } from "../ui";

export interface MediaItem {
  id: string;
  name: string;
  url: string;
  absoluteUrl: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  alt: string | null;
  createdAt: string;
  createdBy: string | null;
  usedBy?: { surveyId: string; title: string; draft: boolean; versions: number[] }[];
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(file);
  });
}

export function MediaLibrary({ onPick, surveyId }: { onPick?: (m: MediaItem) => void; surveyId?: string }) {
  const canEdit = useCan("editor");
  const [items, setItems] = useState<MediaItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ total: number; items: MediaItem[] }>("GET", `/api/media?usage=1&limit=200${search ? `&search=${encodeURIComponent(search)}` : ""}`);
      setItems(r.items);
      setTotal(r.total);
    } catch (e) {
      setError(errorText(e));
    }
  }, [search]);
  useEffect(() => void load(), [load]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setError("");
    const done: string[] = [];
    try {
      for (const f of [...files]) {
        const base64 = await readAsDataUrl(f);
        const m = await api<MediaItem & { duplicate: boolean }>("POST", "/api/media", { base64, name: f.name, alt: "", ...(surveyId ? { surveyId } : {}) });
        done.push(m.duplicate ? `${f.name} (already in the library)` : f.name);
        setSelected(m.id);
      }
      setNotice(`Uploaded ${done.join(", ")}. Add alt text so screen readers can describe it.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
      await load();
    }
  };

  const fromUrl = async () => {
    if (!url.trim()) return;
    setBusy(true);
    setError("");
    try {
      const m = await api<MediaItem>("POST", "/api/media", { url: url.trim(), alt: "", ...(surveyId ? { surveyId } : {}) });
      setUrl("");
      setSelected(m.id);
      setNotice(`Added ${m.name}.`);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (m: MediaItem) => {
    const live = m.usedBy?.some((u) => u.versions?.length) ? " Published versions use it too: respondents will see the broken picture until you publish a new version." : "";
    const used = m.usedBy?.length ? `\n\nStill used by: ${m.usedBy.map((u) => u.title).join(", ")}. Those surveys will show a broken picture.${live}` : "";
    if (!confirm(`Delete ${m.name}?${used}`)) return;
    try {
      await api("DELETE", `/api/media/${encodeURIComponent(m.id)}${m.usedBy?.length ? "?force=1" : ""}`);
      setNotice(`Deleted ${m.name}.`);
      if (selected === m.id) setSelected(null);
      await load();
    } catch (e) {
      setError(errorText(e as ApiError));
    }
  };

  const current = items?.find((m) => m.id === selected) ?? null;

  return (
    <div className="media-library">
      <div className="row wrap media-tools">
        <input type="search" placeholder="Search name or alt text" aria-label="Search pictures" value={search} onChange={(e) => setSearch(e.target.value)} />
        {canEdit && (
          <>
            <button type="button" className="primary" disabled={busy} onClick={() => file.current?.click()}>
              {busy ? "Uploading…" : "Upload pictures"}
            </button>
            <input ref={file} type="file" hidden multiple accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml" aria-label="Picture files" onChange={(e) => void upload(e.target.files)} />
            <span className="row">
              <input type="url" placeholder="https://… picture URL" aria-label="Picture URL" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void fromUrl()} />
              <button type="button" disabled={busy || !url.trim()} onClick={() => void fromUrl()}>
                Add from URL
              </button>
            </span>
          </>
        )}
        <span className="muted small">{total} picture{total === 1 ? "" : "s"}</span>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="success">{notice}</p>}
      <div className="media-body">
        <ul className="media-grid" aria-label="Pictures">
          {items?.map((m) => (
            <li key={m.id} className={m.id === selected ? "on" : ""}>
              <button type="button" className="media-thumb" aria-label={`${m.name}${m.alt ? `: ${m.alt}` : ""}`} aria-pressed={m.id === selected} onClick={() => setSelected(m.id)} onDoubleClick={() => onPick?.(m)}>
                <img src={m.url} alt="" loading="lazy" />
              </button>
              <span className="small media-name" title={m.name}>
                {m.name}
              </span>
              {!m.alt && <span className="small warn">no alt text</span>}
            </li>
          ))}
          {items && !items.length && (
            <li className="empty">
              <EmptyState icon={ImageIcon} title="No pictures yet.">
                {canEdit ? "Upload one, or let an agent call upload_image." : "Pictures your team uploads show up here."}
              </EmptyState>
            </li>
          )}
        </ul>
        {current && (
          <aside className="card media-detail" aria-label="Picture details">
            <img src={current.url} alt={current.alt ?? ""} />
            <dl className="small">
              <dt>File</dt>
              <dd>{current.name}</dd>
              <dt>Size</dt>
              <dd>
                {current.width && current.height ? `${current.width} × ${current.height} px, ` : ""}
                {kb(current.size)}, {current.mime.replace("image/", "").toUpperCase()}
              </dd>
              <dt>URL</dt>
              <dd className="mono">{current.url}</dd>
              <dt>Used by</dt>
              <dd>{current.usedBy?.length ? current.usedBy.map((u) => `${u.title} (${[u.draft ? "draft" : "", ...u.versions.map((v) => `v${v}`)].filter(Boolean).join(", ")})`).join("; ") : "No survey yet"}</dd>
            </dl>
            <label className="field">
              <span className="field-label">Alt text</span>
              <TextBox
                value={current.alt ?? ""}
                label="Alt text"
                disabled={!canEdit}
                placeholder="What the picture shows"
                onSave={async (alt) => {
                  try {
                    await api("PATCH", `/api/media/${encodeURIComponent(current.id)}`, { alt: alt || null });
                    await load();
                  } catch (e) {
                    setError(errorText(e));
                  }
                }}
              />
            </label>
            <div className="row wrap">
              {onPick && (
                <button type="button" className="primary" onClick={() => onPick(current)}>
                  Use this picture
                </button>
              )}
              <button type="button" onClick={() => void navigator.clipboard?.writeText(current.url).then(() => setNotice("URL copied."))}>
                Copy URL
              </button>
              {canEdit && (
                <button type="button" className="danger" onClick={() => void remove(current)}>
                  Delete
                </button>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

/** A dialog with the library: pick() resolves to the chosen picture's URL, or null when closed. */
export function useMediaPicker(surveyId?: string) {
  const [resolver, setResolver] = useState<((url: string | null) => void) | null>(null);
  const pick = useCallback(() => new Promise<string | null>((ok) => setResolver(() => ok)), []);
  const close = (url: string | null) => {
    resolver?.(url);
    setResolver(null);
  };
  const dialog = resolver ? (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && close(null)}>
      <div className="modal card" role="dialog" aria-modal="true" aria-label="Choose a picture">
        <div className="row">
          <h3>Choose a picture</h3>
          <button type="button" className="ghost" style={{ marginLeft: "auto" }} onClick={() => close(null)}>
            Close
          </button>
        </div>
        <MediaLibrary onPick={(m) => close(m.url)} {...(surveyId ? { surveyId } : {})} />
      </div>
    </div>
  ) : null;
  return { pick, dialog };
}
