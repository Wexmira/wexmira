import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  DashboardLayout,
  LAYOUT_MAX_SPAN,
  addLayoutItem,
  compactLayout,
  dashboardLayout,
  duplicateLayoutItem,
  editDashboardLayout,
  findLayoutItem,
  layoutOutline,
  listDashboards,
  moveLayoutItem,
  normalizeLayout,
  ops,
  removeLayoutItem,
  resizeLayoutItem,
  resolveLayout,
  setDashboard,
  setLayoutOptions,
  updateLayoutItem,
  type LayoutItem,
  type ResolvedItem,
  type Survey,
} from "./index.js";

const example = JSON.parse(readFileSync(new URL("../examples/cx-nps.json", import.meta.url), "utf8")) as Survey;
const w = (id: string, extra: Partial<LayoutItem> = {}): LayoutItem => ({ id, kind: "widget", type: "chart", question: "role", ...extra }) as LayoutItem;
const at = (r: { items: ResolvedItem[] }, id: string): ResolvedItem => {
  let hit: ResolvedItem | undefined;
  const walk = (items: ResolvedItem[]) => items.forEach((i) => (i.item.id === id ? (hit = i) : i.inner && walk(i.inner.items)));
  walk(r.items);
  assert.ok(hit, `no ${id}`);
  return hit!;
};
const rect = (i: ResolvedItem) => [i.x, i.y, i.w, i.h];
const noOverlap = (items: ResolvedItem[]) => {
  for (const a of items)
    for (const b of items) if (a !== b) assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), `${a.item.id} overlaps ${b.item.id}`);
};

test("layout: new items take the first free spot, sizes default by type, no overlaps", () => {
  let l: DashboardLayout = { items: [] };
  for (const id of ["k1", "k2", "k3", "k4"]) l = addLayoutItem(l, { id, kind: "widget", type: "kpi", metric: "responses" });
  l = addLayoutItem(l, w("c1"));
  l = addLayoutItem(l, w("c2"));
  const r = resolveLayout(l);
  assert.deepEqual([rect(at(r, "k1")), rect(at(r, "k4"))], [[0, 0, 3, 3], [9, 0, 3, 3]], "four KPI cards fill a row");
  assert.deepEqual([rect(at(r, "c1")), rect(at(r, "c2"))], [[0, 3, 6, 8], [6, 3, 6, 8]], "two charts a row below");
  assert.equal(r.rows, 11);
  assert.throws(() => addLayoutItem(l, w("c1")), /id 'c1' is taken/);
  noOverlap(r.items);
});

test("layout: moving and resizing snap to the grid, push others down and clamp to the columns", () => {
  let l: DashboardLayout = normalizeLayout({ items: [w("a"), w("b"), w("c")] });
  // c (row 8) moves to the top-left: a and b are pushed below it.
  l = moveLayoutItem(l, "c", { x: 0, y: 0 });
  let r = resolveLayout(l);
  assert.deepEqual(rect(at(r, "c")), [0, 0, 6, 8]);
  assert.equal(at(r, "a").y, 8);
  noOverlap(r.items);
  // Too wide or too far right: clamped into the 12 columns.
  l = resizeLayoutItem(l, "a", { w: 40, h: 5 });
  l = moveLayoutItem(l, "b", { x: 11, y: 0 });
  r = resolveLayout(l);
  assert.deepEqual(rect(at(r, "a")).slice(2), [12, 5]);
  assert.equal(at(r, "b").x + at(r, "b").w, 12);
  noOverlap(r.items);
  l = resizeLayoutItem(l, "b", { fullWidth: true });
  assert.deepEqual([at(resolveLayout(l), "b").x, at(resolveLayout(l), "b").w], [0, 12]);
  // Compact closes the gaps.
  l = moveLayoutItem(l, "c", { x: 0, y: 30 });
  const before = resolveLayout(l).rows;
  const after = resolveLayout(compactLayout(l));
  assert.ok(after.rows < before);
  noOverlap(after.items);
});

test("layout: containers nest, grow to fit, collapse; rows, columns and tabs place their items", () => {
  let l: DashboardLayout = { items: [] };
  l = addLayoutItem(l, { id: "sec", kind: "container", type: "section", title: "Loyalty", items: [] });
  l = addLayoutItem(l, w("n1", { type: "nps", question: "nps", w: 6, h: 6 }), { parent: "sec" });
  l = addLayoutItem(l, w("n2", { w: 6, h: 6 }), { parent: "sec" });
  l = addLayoutItem(l, { id: "card", kind: "container", type: "card", items: [], w: 6 }, { parent: "sec" });
  l = addLayoutItem(l, w("deep", { w: 12, h: 4 }), { parent: "card" });
  let r = resolveLayout(l);
  const sec = at(r, "sec");
  assert.equal(sec.w, 12);
  assert.ok(sec.h >= 1 + 6 + 4, `section grows to fit (got ${sec.h})`);
  assert.deepEqual(rect(at(r, "n2")), [6, 0, 6, 6], "inner grid coordinates");
  assert.equal(at(r, "card").y, 6);
  // Collapsed: only the header row.
  r = resolveLayout(updateLayoutItem(l, "sec", { collapsible: true, collapsed: true }));
  assert.equal(at(r, "sec").h, 1);
  // Can't nest a container into itself; nesting depth is limited.
  assert.throws(() => moveLayoutItem(l, "sec", { parent: "card" }), /into itself/);
  let deep = l;
  deep = addLayoutItem(deep, { id: "c3", kind: "container", type: "section", items: [] }, { parent: "card" });
  assert.throws(() => addLayoutItem(deep, { id: "c4", kind: "container", type: "section", items: [] }, { parent: "c3" }), /nest at most/);

  // Row: left to right, wrapping; column: stacked; tabs: every tab fills the container.
  let m: DashboardLayout = { items: [] };
  m = addLayoutItem(m, { id: "row", kind: "container", type: "row", items: [w("r1", { w: 4, h: 3 }), w("r2", { w: 4, h: 5 }), w("r3", { w: 6, h: 3 })] });
  m = addLayoutItem(m, { id: "col", kind: "container", type: "column", items: [w("s1", { h: 3 }), w("s2", { h: 4 })] });
  m = addLayoutItem(m, { id: "tabs", kind: "container", type: "tabs", items: [w("t1", { title: "One", h: 4 }), w("t2", { title: "Two", h: 7 })] });
  r = resolveLayout(m);
  assert.deepEqual([rect(at(r, "r1")), rect(at(r, "r2")), rect(at(r, "r3"))], [[0, 0, 4, 3], [4, 0, 4, 5], [0, 5, 6, 3]]);
  assert.deepEqual([rect(at(r, "s1")), rect(at(r, "s2"))], [[0, 0, 12, 3], [0, 3, 12, 4]]);
  assert.deepEqual([at(r, "t2").y, at(r, "t2").w, at(r, "tabs").inner!.rows], [0, 12, 7]);
  noOverlap(r.items);
  // Reorder within a row, and move out of a container to the top level.
  m = moveLayoutItem(m, "r3", { index: 0 });
  assert.equal(at(resolveLayout(m), "r3").x, 0);
  assert.equal(at(resolveLayout(m), "r1").x, 6);
  m = moveLayoutItem(m, "r3", { parent: null });
  assert.equal(findLayoutItem(m, "r3")!.parent, null);
  // Removing a container keeps its items when asked.
  const kept = removeLayoutItem(m, "col", { keepChildren: true });
  assert.ok(findLayoutItem(kept, "s1") && !findLayoutItem(kept, "col"));
  assert.ok(!findLayoutItem(removeLayoutItem(m, "col"), "s1"));
});

test("layout: tablet and phone flow in reading order unless an item has its own place there", () => {
  let l = normalizeLayout({ items: [w("k1", { type: "kpi", metric: "responses" }), w("k2", { type: "kpi", metric: "responses" }), w("k3", { type: "kpi", metric: "responses" }), w("a"), w("b"), w("wide", { w: 12, h: 4 })] });
  const tab = resolveLayout(l, "tablet");
  assert.equal(tab.columns, 6);
  assert.deepEqual([at(tab, "k1").w, at(tab, "a").w, at(tab, "wide").w], [3, 3, 6], "at most two a row, full stays full");
  noOverlap(tab.items);
  const phone = resolveLayout(l, "phone");
  assert.equal(phone.columns, 1);
  const order = [...phone.items].sort((p, q) => p.y - q.y).map((i) => i.item.id);
  assert.deepEqual(order, ["k1", "k2", "k3", "a", "b", "wide"], "stacked in reading order");
  noOverlap(phone.items);
  // Own place and size on phone, hidden on tablet; desktop unchanged.
  l = moveLayoutItem(l, "wide", { x: 0, y: 0, breakpoint: "phone" });
  l = resizeLayoutItem(l, "wide", { h: 2, breakpoint: "phone" });
  l = updateLayoutItem(l, "b", { at: { tablet: { hidden: true } } });
  const p2 = resolveLayout(l, "phone");
  assert.deepEqual(rect(at(p2, "wide")), [0, 0, 1, 2]);
  assert.ok(at(p2, "k1").y >= 2);
  noOverlap(p2.items);
  assert.ok(!resolveLayout(l, "tablet").items.some((i) => i.item.id === "b"));
  assert.deepEqual(rect(at(resolveLayout(l), "wide")), [0, 11, 12, 4]);
  // Own column counts per breakpoint.
  assert.equal(resolveLayout(setLayoutOptions(l, { breakpoints: { tablet: { columns: 4 } } }), "tablet").columns, 4);
});

test("layout: duplicate gives fresh ids inside containers; options rescale; outline for agents", () => {
  let l: DashboardLayout = { items: [{ id: "box", kind: "container", type: "card", title: "Box", items: [w("in1"), w("in2")] }] };
  const d = duplicateLayoutItem(l, "box");
  l = d.layout;
  assert.equal(d.id, "box_copy");
  assert.ok(findLayoutItem(l, "in1_copy") && findLayoutItem(l, "in2_copy"));
  noOverlap(resolveLayout(l).items);
  const six = setLayoutOptions(normalizeLayout({ items: [w("x", { w: 6 })] }), { columns: 24, rowHeight: 20, width: "fixed", maxWidth: 1000 });
  assert.deepEqual([six.items[0]!.w, six.rowHeight, six.width], [12, 20, "fixed"]);
  const text = layoutOutline(resolveLayout(l));
  assert.match(text, /desktop: 12 columns/);
  assert.match(text, /- box \[card container\] x0 y0 w12/);
  assert.match(text, /\n {4}- in1 \[chart question=role\]/);
});

test("dashboards: a default layout from the saved questions, layout checks, renames reach the layout", () => {
  const s0 = setDashboard(example, { id: "v", name: "View", questions: ["role", "nps", "attributes"], charts: { role: "pie" }, crosstabs: [{ row: "nps", column: "role" }], npsSegments: [{ nps: "nps", segment: "role" }] });
  const gen = dashboardLayout(s0, listDashboards(s0)[0]!);
  const ids = gen.items.map((i) => i.id);
  assert.deepEqual(ids, ["kpi_responses", "kpi_completion", "kpi_nps", "q_role", "q_nps", "q_attributes", "crosstab1", "nps_segment1"]);
  assert.equal((gen.items[3] as { chart?: string }).chart, "pie");
  assert.equal(gen.items[5]!.w, 12, "matrices full width");
  // Edits start from the generated layout and are saved into the definition.
  let s = editDashboardLayout(s0, "v", (l) => addLayoutItem(l, { id: "note", kind: "widget", type: "text", text: "# Notes", x: 0, y: 0, w: 12, h: 2 }));
  const saved = listDashboards(s)[0]!.layout!;
  assert.equal(saved.items.length, 9);
  assert.deepEqual([findLayoutItem(saved, "note")!.item.y, findLayoutItem(saved, "kpi_responses")!.item.y], [0, 2]);
  // Widgets are checked against the survey.
  assert.throws(() => editDashboardLayout(s, "v", (l) => addLayoutItem(l, { id: "bad", kind: "widget", type: "nps", question: "role" })), /'role' is a single_choice question; an NPS question must be nps/);
  assert.throws(() => editDashboardLayout(s, "v", (l) => addLayoutItem(l, { id: "bad", kind: "widget", type: "chart", question: "ghost" })), /no answerable question 'ghost'/);
  assert.throws(() => editDashboardLayout(s, "v", (l) => addLayoutItem(l, { id: "bad", kind: "widget", type: "text" })), /text widget needs text/);
  assert.throws(() => editDashboardLayout(s, "nope", (l) => l), /No dashboard 'nope'/);
  // The zod shape: kinds, sizes and unknown fields.
  assert.equal(DashboardLayout.safeParse({ items: [{ id: "a", kind: "widget", type: "chart", w: 0 }] }).success, false);
  assert.equal(DashboardLayout.safeParse({ items: [{ id: "a", kind: "widget", type: "chart", colour: "red" }] }).success, false);
  assert.equal(DashboardLayout.safeParse({ items: [{ id: "c", kind: "container", type: "tabs", items: [{ id: "a", kind: "widget", type: "kpi" }] }] }).success, true);
  // renameId follows question, row, column and segment inside the layout, nested too.
  s = editDashboardLayout(s, "v", (l) => addLayoutItem(l, { id: "sec", kind: "container", type: "section", items: [{ id: "x", kind: "widget", type: "crosstab", row: "role", column: "role" }, { id: "y", kind: "widget", type: "nps_segment", question: "nps", segment: "role" }] }));
  const r = listDashboards(ops.renameId(s, "role", "position"))[0]!.layout!;
  assert.equal(JSON.stringify(r).includes('"role"'), false);
  assert.equal((findLayoutItem(r, "x")!.item as { column?: string }).column, "position");
  assert.equal((findLayoutItem(r, "y")!.item as { segment?: string }).segment, "position");
});

test("layout: a typed height above the 200-row cap is clamped (QA final pass bug 4), so the layout still saves", () => {
  let l: DashboardLayout = normalizeLayout({ items: [w("a")] });
  l = resizeLayoutItem(l, "a", { h: 500 });
  assert.equal(at(resolveLayout(l), "a").h, LAYOUT_MAX_SPAN);
  l = resizeLayoutItem(l, "a", { h: 900, breakpoint: "tablet" });
  assert.equal(findLayoutItem(l, "a")!.item.at?.tablet?.h, LAYOUT_MAX_SPAN);
  assert.ok(DashboardLayout.safeParse(l).success, "the clamped layout passes the schema");
});
