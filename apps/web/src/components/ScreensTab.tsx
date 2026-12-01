/**
 * Screens designer: the welcome page, every end page (thank-you, screenout,
 * quota-full) and the closed page, with their pictures, rich content blocks
 * (headings, text, images, buttons, dividers, spacers, countdowns), link
 * buttons, backgrounds and redirects, next to a live preview. Pages and
 * questions get their pictures and backgrounds here too. Saves through
 * design_welcome_page / design_end_page / design_closed_page / set_background /
 * set_question_image, like an agent, as draft edits.
 */
import { useState } from "react";
import { ClosedPage, Ending, Page, QuestionImage, Welcome, surveyJsonSchema, type Survey } from "@wexmira/schema";
import { useSurvey } from "../pages/SurveyDetail";
import { lt } from "../util";
import { FieldGrid, type JsonSchema } from "./creator/FieldGrid";
import { LookPreview, type LookScreen } from "./LookPreview";
import { useMediaPicker } from "./media/MediaLibrary";

const welcomeSchema = surveyJsonSchema(Welcome) as JsonSchema;
const endingSchema = surveyJsonSchema(Ending) as JsonSchema;
const closedSchema = surveyJsonSchema(ClosedPage) as JsonSchema;
const pageBgSchema = { properties: { background: (surveyJsonSchema(Page) as JsonSchema).properties!.background! } } as JsonSchema;
const imageSchema = { properties: { image: surveyJsonSchema(QuestionImage) as JsonSchema } } as JsonSchema;

const WELCOME_ORDER = ["title", "message", "buttonLabel", "estimatedMinutes", "layout", "align", "image", "blocks", "buttons", "background", "enabled"];
const ENDING_ORDER = ["kind", "title", "message", "image", "blocks", "buttons", "redirectUrl", "redirectDelaySeconds", "showCountdown", "background", "align"];
const CLOSED_ORDER = ["title", "message", "image", "blocks", "buttons", "background", "align"];

type Sel = { kind: "welcome" } | { kind: "ending"; id: string } | { kind: "closed" } | { kind: "page"; id: string };

export function ScreensTab() {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const picker = useMediaPicker(detail.id);
  const ctx = { survey: s, lang, defaultLang: s.defaultLanguage ?? "en", disabled: !canEdit, pickImage: picker.pick };
  const [sel, setSel] = useState<Sel>(s.welcome ? { kind: "welcome" } : { kind: "ending", id: s.endings?.[0]?.id ?? "thanks" });
  const [newEnd, setNewEnd] = useState({ id: "", kind: "complete" });
  const key = sel.kind === "ending" || sel.kind === "page" ? `${sel.kind}:${sel.id}` : sel.kind;

  const preview: LookScreen = sel.kind === "welcome" ? (s.welcome ? { kind: "welcome" } : { kind: "page" }) : sel.kind === "ending" ? { kind: "ending", endingId: sel.id } : sel.kind === "page" ? { kind: "page", pageId: sel.id } : { kind: "closed" };

  return (
    <div className="theme-layout screens-layout">
      <div>
        {picker.dialog}
        <section className="card" aria-label="Screens">
          <h3>Screens</h3>
          <div className="screen-list" role="tablist" aria-label="Screen to design">
            <ScreenButton on={key === "welcome"} onClick={() => setSel({ kind: "welcome" })} label="Welcome page" note={s.welcome ? (s.welcome.enabled === false ? "off" : "") : "none yet"} />
            {(s.endings ?? []).map((e) => (
              <ScreenButton key={e.id} on={key === `ending:${e.id}`} onClick={() => setSel({ kind: "ending", id: e.id })} label={`End: ${lt(e.title, lang) || e.id}`} note={(e.kind ?? "complete").replace("_", " ")} />
            ))}
            <ScreenButton on={key === "closed"} onClick={() => setSel({ kind: "closed" })} label="Closed page" note={s.closedPage ? "" : "default"} />
            {s.pages.map((p, i) => (
              <ScreenButton key={p.id} on={key === `page:${p.id}`} onClick={() => setSel({ kind: "page", id: p.id })} label={`Page ${i + 1}: ${lt(p.title, lang) || p.id}`} note="pictures, background" />
            ))}
          </div>
          {canEdit && (
            <div className="row wrap">
              <input aria-label="New end page id" placeholder="new end page id, e.g. full" value={newEnd.id} onChange={(e) => setNewEnd({ ...newEnd, id: e.target.value })} />
              <select aria-label="New end page kind" value={newEnd.kind} onChange={(e) => setNewEnd({ ...newEnd, kind: e.target.value })}>
                <option value="complete">thank-you</option>
                <option value="screenout">screenout</option>
                <option value="quota_full">quota full</option>
              </select>
              <button
                type="button"
                disabled={!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(newEnd.id)}
                onClick={async () => {
                  const title = newEnd.kind === "quota_full" ? "We have enough answers from people like you" : newEnd.kind === "screenout" ? "Thank you for your interest" : "Thank you!";
                  if (await edit("design_end_page", { endingId: newEnd.id, kind: newEnd.kind, title })) {
                    setSel({ kind: "ending", id: newEnd.id });
                    setNewEnd({ id: "", kind: "complete" });
                  }
                }}
              >
                Add end page
              </button>
            </div>
          )}
        </section>

        <section className="card" aria-label="Screen design">
          {sel.kind === "welcome" && <WelcomeForm s={s} ctx={ctx} edit={edit} />}
          {sel.kind === "ending" && <EndingForm s={s} id={sel.id} ctx={ctx} edit={edit} />}
          {sel.kind === "closed" && (
            <>
              <h3>Closed page</h3>
              <p className="small muted">Shown instead of the survey when it is closed, past its close date or at its response limit.</p>
              <FieldGrid schema={closedSchema} value={(s.closedPage ?? {}) as Record<string, unknown>} ctx={ctx} order={CLOSED_ORDER} onPatch={(k, v) => saveWhole(edit, "design_closed_page", {}, s.closedPage, k, v)} />
            </>
          )}
          {sel.kind === "page" && <PageForm s={s} id={sel.id} ctx={ctx} edit={edit} lang={lang} />}
        </section>
      </div>
      <div className="theme-preview">
        <LookPreview survey={s} screen={preview} embedded rootLabel="Screen preview" />
      </div>
    </div>
  );
}

type Edit = (name: string, args: Record<string, unknown>) => Promise<boolean>;
type Ctx = Parameters<typeof FieldGrid>[0]["ctx"];

/** Save a whole screen object with one field changed (replace: nested removals stick). */
function saveWhole(edit: Edit, tool: string, args: Record<string, unknown>, current: object | undefined, k: string, v: unknown) {
  if (k === "image") v = withAlt(v);
  const next = { ...((current ?? {}) as Record<string, unknown>) };
  if (v === null) delete next[k];
  else next[k] = v;
  delete next.id;
  if (tool === "design_closed_page" && !Object.keys(next).length) return edit(tool, { remove: true });
  return edit(tool, { ...args, ...next, replace: true });
}

/** A picture object needs alt text: start it empty (decorative) until someone writes one. */
const withAlt = (v: unknown) => (v && typeof v === "object" && !("alt" in v) ? { ...(v as object), alt: "" } : v);

function ScreenButton({ on, onClick, label, note }: { on: boolean; onClick: () => void; label: string; note?: string }) {
  return (
    <button type="button" role="tab" aria-selected={on} className={on ? "screen-item on" : "screen-item"} onClick={onClick}>
      <span>{label}</span>
      {note && <span className="small muted">{note}</span>}
    </button>
  );
}

function WelcomeForm({ s, ctx, edit }: { s: Survey; ctx: Ctx; edit: Edit }) {
  if (!s.welcome)
    return (
      <>
        <h3>Welcome page</h3>
        <p className="muted">This survey starts straight with its first page.</p>
        {!ctx.disabled && (
          <button type="button" className="primary" onClick={() => void edit("design_welcome_page", { title: "Welcome", message: "It takes about two minutes.", buttonLabel: "Start" })}>
            Add a welcome page
          </button>
        )}
      </>
    );
  return (
    <>
      <div className="row">
        <h3>Welcome page</h3>
        {!ctx.disabled && (
          <button type="button" className="ghost small danger" style={{ marginLeft: "auto" }} onClick={() => confirm("Remove the welcome page?") && void edit("set_welcome_page", { welcome: null })}>
            Remove
          </button>
        )}
      </div>
      <FieldGrid schema={welcomeSchema} value={s.welcome as Record<string, unknown>} ctx={ctx} order={WELCOME_ORDER} skip={["imageUrl"]} onPatch={(k, v) => saveWhole(edit, "design_welcome_page", {}, s.welcome, k, v)} />
    </>
  );
}

function EndingForm({ s, id, ctx, edit }: { s: Survey; id: string; ctx: Ctx; edit: Edit }) {
  const e = s.endings?.find((x) => x.id === id);
  if (!e) return <p className="muted">No end page '{id}' yet: add one on the left.</p>;
  return (
    <>
      <div className="row">
        <h3>
          End page <code>{e.id}</code>
        </h3>
        {!ctx.disabled && (
          <button type="button" className="ghost small danger" style={{ marginLeft: "auto" }} onClick={() => confirm(`Remove the end page '${e.id}'? Rules and quotas that end there will show as problems.`) && void edit("remove_ending", { endingId: e.id })}>
            Remove
          </button>
        )}
      </div>
      <p className="small muted">Logic rules end here with "end at {e.id}"; quotas show it when their group is full.</p>
      <FieldGrid schema={endingSchema} value={e as Record<string, unknown>} ctx={ctx} order={ENDING_ORDER} skip={["id"]} onPatch={(k, v) => saveWhole(edit, "design_end_page", { endingId: e.id }, e, k, v)} />
    </>
  );
}

function PageForm({ s, id, ctx, edit, lang }: { s: Survey; id: string; ctx: Ctx; edit: Edit; lang: string }) {
  const p = s.pages.find((x) => x.id === id);
  if (!p) return null;
  const questions = p.questions.flatMap((q) => [q, ...(q.type === "panel" ? q.questions : [])]).filter((q) => q.type !== "panel" && q.type !== "image");
  return (
    <>
      <h3>
        Page <code>{p.id}</code>
      </h3>
      <FieldGrid schema={pageBgSchema} value={p as Record<string, unknown>} ctx={ctx} onPatch={(_k, v) => edit("set_background", { target: "page", targetId: p.id, background: v })} />
      <h4>Question pictures</h4>
      {questions.map((q) => (
        <div key={q.id} className="sub-card">
          <div className="small">
            <code>{q.id}</code> {"title" in q ? lt(q.title, lang) : ""}
          </div>
          <FieldGrid schema={imageSchema} value={q as Record<string, unknown>} ctx={ctx} onPatch={(_k, v) => edit("set_question_image", { questionId: q.id, image: withAlt(v) })} />
        </div>
      ))}
    </>
  );
}
