/**
 * Full survey validation: the Zod shape check plus the cross-reference checks
 * Zod cannot express (unique ids, logic targets, piping refs, forward-only
 * jumps). Messages are written for agents: each has a JSON path and says
 * how to fix it.
 */
import { choiceOptions, isAnswerable, isInput, pipingRefs, validateAnswer } from "./engine.js";
import { ExprError, exprRefs, parseExpr } from "./expression.js";
import { lowButtonContrast, themeMode } from "./look.js";
import { QUIZ_FIELDS } from "./quiz.js";
import { Survey, type Condition, type Question } from "./survey.js";

export interface Issue {
  path: string;
  message: string;
}

export type ValidationResult =
  | { ok: true; survey: Survey; errors: []; warnings: Issue[] }
  | { ok: false; survey?: undefined; errors: Issue[]; warnings: Issue[] };

function jsonPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((acc, p) => (typeof p === "number" ? `${acc}[${p}]` : `${acc}.${String(p)}`), "$");
}

function texts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object" && !Array.isArray(value)) return Object.values(value).filter((v): v is string => typeof v === "string");
  return [];
}

export function validateSurvey(input: unknown): ValidationResult {
  const parsed = Survey.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({ path: jsonPath(i.path), message: i.message })),
      warnings: [],
    };
  }
  const survey = parsed.data;
  const errors: Issue[] = [];
  const warnings: Issue[] = [];

  // ---- unique ids -------------------------------------------------------
  const owner = new Map<string, string>();
  const claim = (id: string, path: string) => {
    const prev = owner.get(id);
    if (prev) errors.push({ path, message: `Duplicate id '${id}' (already used at ${prev}). Ids must be unique across pages, questions, endings, variables, hidden fields and quotas.` });
    else owner.set(id, path);
  };

  /** Where a question sits: page, position in the page with panels opened up, and its dynamic panel for template questions. */
  interface Place {
    q: Question;
    path: string;
    page: number;
    index: number;
    dp?: string;
    ti?: number;
  }
  const pageIndex = new Map<string, number>();
  const questions = new Map<string, Question>();
  const places = new Map<string, Place>();
  const register = (place: Place) => {
    claim(place.q.id, place.path);
    places.set(place.q.id, place);
    questions.set(place.q.id, place.q);
    checkQuestion(survey, place.q, place.path, errors, warnings);
  };
  survey.pages.forEach((page, pi) => {
    claim(page.id, `$.pages[${pi}]`);
    pageIndex.set(page.id, pi);
    let index = 0;
    page.questions.forEach((q, qi) => {
      const path = `$.pages[${pi}].questions[${qi}]`;
      register({ q, path, page: pi, index: index++ });
      if (q.type === "panel") q.questions.forEach((c, ci) => register({ q: c as Question, path: `${path}.questions[${ci}]`, page: pi, index: index++ }));
      if (q.type === "dynamic_panel") {
        q.template.forEach((c, ti) => {
          register({ q: c as Question, path: `${path}.template[${ti}]`, page: pi, index: index - 1, dp: q.id, ti });
          if ("allowOther" in c && c.allowOther) errors.push({ path: `${path}.template[${ti}]`, message: "allowOther is not supported inside dynamic panels yet; add an 'Other' option and a text question instead." });
          if ("allowComment" in c && c.allowComment) errors.push({ path: `${path}.template[${ti}]`, message: "allowComment is not supported inside dynamic panels yet; add an open_text question to the template instead." });
        });
      }
    });
  });
  const endings = new Set<string>();
  survey.endings?.forEach((e, i) => {
    claim(e.id, `$.endings[${i}]`);
    endings.add(e.id);
  });
  const variables = new Set<string>();
  survey.variables?.forEach((v, i) => {
    claim(v.id, `$.variables[${i}]`);
    variables.add(v.id);
  });
  const hidden = new Set<string>();
  survey.hiddenFields?.forEach((h, i) => {
    claim(h.id, `$.hiddenFields[${i}]`);
    hidden.add(h.id);
  });
  survey.quotas?.forEach((q, i) => claim(q.id, `$.quotas[${i}]`));

  // ---- reference scope --------------------------------------------------
  /**
   * The point a reference is made from. upto: on the same page, questions up
   * to this position may be used (-1: none, e.g. a page's own showIf;
   * Infinity: the whole page, e.g. rules that run after the page).
   * dp: inside a dynamic panel entry, its template questions up to dp.upto.
   */
  interface At {
    page: number;
    upto: number;
    dp?: { id: string; upto: number };
  }
  const before = (p: Place, self = false): At => ({
    page: p.page,
    upto: p.dp ? p.index - 1 : p.index - (self ? 0 : 1),
    ...(p.dp ? { dp: { id: p.dp, upto: p.ti! - (self ? 0 : 1) } } : {}),
  });
  const where = (upto: number) => (upto < 0 ? "earlier pages" : upto === Infinity ? "earlier pages or this page" : "earlier pages or above this question");
  /** Why a question can't be referenced from here (the end of a sentence about it), or null. */
  const refProblem = (id: string, at: At): string | null => {
    const p = places.get(id)!;
    if (p.dp !== undefined) {
      if (at.dp?.id !== p.dp) return `is inside dynamic panel '${p.dp}'; outside its entries use the panel's answer, e.g. count({q.${p.dp}}) or pluck({q.${p.dp}}, '${id}').`;
      return p.ti! > at.dp.upto ? "comes later in the dynamic panel entry." : null;
    }
    if (p.page > at.page || (p.page === at.page && p.index > at.upto)) return `is not answered yet at this point. Use questions from ${where(at.upto)}.`;
    return null;
  };

  // ---- quiz -------------------------------------------------------------
  const isQuiz = [...places.values()].some((p) => "correctAnswer" in p.q && p.q.correctAnswer !== undefined);
  const checkQuizRef = (id: string, path: string) => {
    if (!(QUIZ_FIELDS as readonly string[]).includes(id)) errors.push({ path, message: `Unknown quiz field '${id}'. Use ${QUIZ_FIELDS.join(", ")}.` });
    else if (!isQuiz) warnings.push({ path, message: `quiz.${id} is used but no question has a correctAnswer, so it stays empty.` });
    else if (id === "passed" && survey.settings?.quiz?.passPercent === undefined) warnings.push({ path, message: "quiz.passed needs settings.quiz.passPercent." });
  };

  // ---- expressions ------------------------------------------------------
  const calculated = new Map((survey.variables ?? []).flatMap((v, i) => (v.expression !== undefined ? [[v.id, i] as const] : [])));
  const checkExpr = (src: string, path: string, at: At, inVariable?: number) => {
    let refs: ReturnType<typeof exprRefs>;
    try {
      refs = exprRefs(parseExpr(src));
    } catch (e) {
      if (e instanceof ExprError) return errors.push({ path, message: `Expression error: ${e.message}.` });
      throw e;
    }
    for (const ref of refs) {
      const kind = ref.kind === "auto" ? (questions.has(ref.id) ? "q" : variables.has(ref.id) ? "var" : hidden.has(ref.id) ? "hidden" : "auto") : ref.kind;
      if (kind === "auto") errors.push({ path, message: `Expression uses {${ref.id}}, which is not a question, variable or hidden field.` });
      else if (kind === "q") {
        const q = questions.get(ref.id);
        if (!q) errors.push({ path, message: `Expression uses unknown question {q.${ref.id}}.` });
        else if (!isAnswerable(q)) errors.push({ path, message: `'${ref.id}' is a ${q.type} block and has no answer.` });
        else {
          const problem = refProblem(ref.id, at);
          if (problem) errors.push({ path, message: `Expression uses {q.${ref.id}}, which ${problem}` });
        }
      } else if (kind === "var") {
        if (!variables.has(ref.id)) errors.push({ path, message: `Expression uses unknown variable {var.${ref.id}}. Declare it in $.variables.` });
        else if (inVariable !== undefined && (calculated.get(ref.id) ?? -1) >= inVariable) {
          warnings.push({ path, message: `Calculated values are computed in declaration order; move '${ref.id}' above this variable or it will use the previous value.` });
        }
      } else if (kind === "hidden" && !hidden.has(ref.id)) errors.push({ path, message: `Expression uses unknown hidden field {hidden.${ref.id}}.` });
      else if (kind === "quiz") checkQuizRef(ref.id, path);
    }
  };
  const end: At = { page: survey.pages.length, upto: Infinity };
  survey.variables?.forEach((v, i) => {
    if (v.expression !== undefined) checkExpr(v.expression, `$.variables[${i}].expression`, end, i);
  });

  // ---- conditions -------------------------------------------------------
  const checkCondition = (cond: Condition, path: string, at: At) => {
    if ("expr" in cond) return checkExpr(cond.expr, `${path}.expr`, at);
    if ("all" in cond) return cond.all.forEach((c, i) => checkCondition(c, `${path}.all[${i}]`, at));
    if ("any" in cond) return cond.any.forEach((c, i) => checkCondition(c, `${path}.any[${i}]`, at));
    if ("not" in cond) return checkCondition(cond.not, `${path}.not`, at);
    const needsValue = cond.op !== "answered" && cond.op !== "notAnswered";
    if (needsValue && cond.value === undefined) errors.push({ path, message: `Operator '${cond.op}' needs a value.` });
    if (cond.op === "between" && !(Array.isArray(cond.value) && cond.value.length === 2)) {
      errors.push({ path, message: "'between' needs value [min, max]." });
    }
    if ("question" in cond) {
      const q = questions.get(cond.question);
      if (!q) return errors.push({ path, message: `Unknown question '${cond.question}'.` });
      if (!isAnswerable(q)) errors.push({ path, message: `'${q.id}' is a ${q.type} block and has no answer.` });
      const problem = refProblem(cond.question, at);
      if (problem) errors.push({ path, message: `'${cond.question}' ${problem.replace("Use questions", "Conditions can only use questions")}` });
      if ("options" in q && typeof cond.value === "string" && needsValue && !["contains", "notContains"].includes(cond.op)) {
        const options = choiceOptions(survey, q);
        if (!options.some((o) => o.id === cond.value) && cond.value !== "other") {
          errors.push({ path, message: `'${cond.value}' is not an option id of '${q.id}' (options: ${options.map((o) => o.id).join(", ")}).` });
        }
      }
      if (cond.row !== undefined) {
        const rows = q.type === "matrix" ? q.rows : q.type === "multiple_text" ? q.items : null;
        if (!rows) errors.push({ path, message: `row only works with matrix and multiple_text questions; for '${q.id}' use an expression such as {q.${q.id}.rowId.columnId}.` });
        else if (!rows.some((r) => r.id === cond.row)) errors.push({ path, message: `'${cond.row}' is not a row/item of '${q.id}' (${rows.map((r) => r.id).join(", ")}).` });
      }
    } else if ("variable" in cond) {
      if (!variables.has(cond.variable)) errors.push({ path, message: `Unknown variable '${cond.variable}'. Declare it in $.variables.` });
    } else if (!hidden.has(cond.hidden)) {
      errors.push({ path, message: `Unknown hidden field '${cond.hidden}'. Declare it in $.hiddenFields.` });
    }
  };

  for (const p of places.values()) {
    const q = p.q;
    const at = before(p);
    if (q.showIf) checkCondition(q.showIf, `${p.path}.showIf`, at);
    if (q.type === "expression") checkExpr(q.expression, `${p.path}.expression`, at);
    if ("validators" in q) q.validators?.forEach((v, vi) => checkExpr(v.expr, `${p.path}.validators[${vi}].expr`, before(p, true)));
    if ("requiredIf" in q && q.requiredIf) checkCondition(q.requiredIf, `${p.path}.requiredIf`, at);
    if ("enableIf" in q && q.enableIf) checkCondition(q.enableIf, `${p.path}.enableIf`, at);
    if ("options" in q) {
      q.options.forEach((o, oi) => {
        if (o.showIf) checkCondition(o.showIf, `${p.path}.options[${oi}].showIf`, at);
        if (o.enableIf) checkCondition(o.enableIf, `${p.path}.options[${oi}].enableIf`, at);
      });
    }
    if ("optionsFrom" in q && q.optionsFrom) {
      const src = questions.get(q.optionsFrom.question);
      const path = `${p.path}.optionsFrom`;
      if (!src) errors.push({ path, message: `Unknown question '${q.optionsFrom.question}'.` });
      else if (!("options" in src)) errors.push({ path, message: `'${src.id}' has no options to carry forward (use a choice question).` });
      else if (src.id === q.id) errors.push({ path, message: "A question can't carry forward its own options." });
      else if (refProblem(src.id, at)) errors.push({ path, message: `'${src.id}' comes after this question; carry forward from an earlier one.` });
    }
  }

  survey.pages.forEach((page, pi) => {
    if (page.showIf) checkCondition(page.showIf, `$.pages[${pi}].showIf`, { page: pi, upto: -1 });
    page.logic?.forEach((rule, ri) => {
      const path = `$.pages[${pi}].logic[${ri}]`;
      checkCondition(rule.if, `${path}.if`, { page: pi, upto: Infinity });
      rule.then.forEach((a, ai) => {
        const ap = `${path}.then[${ai}]`;
        if (a.type === "jumpTo") {
          const to = pageIndex.get(a.page);
          if (to === undefined) errors.push({ path: ap, message: `Unknown page '${a.page}'.` });
          else if (to <= pi) errors.push({ path: ap, message: `jumpTo must go to a later page ('${a.page}' is not after '${page.id}'). Backward jumps could loop.` });
        } else if (a.type === "end") {
          if (a.ending !== undefined && !endings.has(a.ending)) errors.push({ path: ap, message: `Unknown ending '${a.ending}'.` });
        } else if (a.type === "setAnswer") {
          const target = places.get(a.question);
          if (!target || target.dp !== undefined) errors.push({ path: ap, message: `Unknown question '${a.question}' (dynamic panel questions can't be pre-filled).` });
          else if (!isInput(target.q)) errors.push({ path: ap, message: `'${a.question}' is a ${target.q.type} and takes no answer.` });
          else if (target.page <= pi) errors.push({ path: ap, message: `setAnswer must fill a question on a later page ('${a.question}' is not after '${page.id}').` });
          if ((a.value === undefined) === (a.expr === undefined)) errors.push({ path: ap, message: "setAnswer needs exactly one of value or expr." });
          if (a.expr !== undefined) checkExpr(a.expr, `${ap}.expr`, { page: pi, upto: Infinity });
        } else {
          if (!variables.has(a.variable)) errors.push({ path: ap, message: `Unknown variable '${a.variable}'.` });
          if (calculated.has(a.variable)) errors.push({ path: ap, message: `'${a.variable}' is calculated from its expression and can't be set by a rule.` });
          if ([a.value, a.add, a.expr].filter((x) => x !== undefined).length !== 1) errors.push({ path: ap, message: "setVariable needs exactly one of value, add or expr." });
          if (a.expr !== undefined) checkExpr(a.expr, `${ap}.expr`, { page: pi, upto: Infinity });
        }
      });
    });
  });

  // ---- random page groups ----------------------------------------------
  const groupSpan = new Map<string, { first: number; last: number }>();
  survey.pages.forEach((page, pi) => {
    if (!page.randomGroup) return;
    const span = groupSpan.get(page.randomGroup);
    if (span && span.last !== pi - 1) {
      errors.push({ path: `$.pages[${pi}].randomGroup`, message: `Pages in random group '${page.randomGroup}' must be next to each other (page '${page.id}' is separated from the others).` });
    }
    groupSpan.set(page.randomGroup, { first: span?.first ?? pi, last: pi });
  });
  survey.pages.forEach((page, pi) =>
    page.logic?.forEach((rule, ri) =>
      rule.then.forEach((a, ai) => {
        if (a.type !== "jumpTo") return;
        const to = pageIndex.get(a.page);
        if (to === undefined) return;
        const at = `$.pages[${pi}].logic[${ri}].then[${ai}]`;
        const own = page.randomGroup ? groupSpan.get(page.randomGroup)! : undefined;
        if (own && to <= own.last) {
          errors.push({ path: at, message: `Page '${page.id}' is in random group '${page.randomGroup}', so its rules can only jump past the group's last page (the order inside the group differs per respondent).` });
          return;
        }
        const group = survey.pages[to]!.randomGroup;
        if (group && groupSpan.get(group)!.first !== to) {
          warnings.push({ path: at, message: `'${a.page}' is in random group '${group}'; the jump goes to the start of the group.` });
        }
      }),
    ),
  );

  const ruleIds = new Set<string>();
  survey.pages.forEach((page, pi) =>
    page.logic?.forEach((rule, ri) => {
      if (rule.id === undefined) return;
      if (ruleIds.has(rule.id)) errors.push({ path: `$.pages[${pi}].logic[${ri}].id`, message: `Duplicate logic rule id '${rule.id}'.` });
      ruleIds.add(rule.id);
    }),
  );

  survey.quotas?.forEach((quota, i) => {
    let at = survey.pages.length;
    if (quota.checkAfterPage !== undefined) {
      const pi = pageIndex.get(quota.checkAfterPage);
      if (pi === undefined) errors.push({ path: `$.quotas[${i}].checkAfterPage`, message: `Unknown page '${quota.checkAfterPage}'.` });
      else at = pi;
    }
    checkCondition(quota.when, `$.quotas[${i}].when`, { page: at, upto: Infinity });
    if (quota.ending !== undefined && !endings.has(quota.ending)) errors.push({ path: `$.quotas[${i}].ending`, message: `Unknown ending '${quota.ending}'.` });
    if (quota.ending === undefined && !survey.endings?.some((e) => e.kind === "screenout" || e.kind === "quota_full")) {
      warnings.push({ path: `$.quotas[${i}]`, message: "No quota_full or screenout ending: full quotas will end without a message. Add an ending with kind 'quota_full'." });
    }
  });

  // ---- piping -----------------------------------------------------------
  const checkPiping = (value: unknown, path: string, atPage: number) => {
    for (const s of texts(value)) {
      for (const ref of pipingRefs(s)) {
        if (ref.kind === "q") {
          const qp = places.get(ref.id)?.page;
          if (qp === undefined) errors.push({ path, message: `Piping {{q.${ref.id}}}: unknown question.` });
          else if (qp >= atPage) warnings.push({ path, message: `Piping {{q.${ref.id}}} uses a question that is not answered before this page; it will show empty.` });
        } else if (ref.kind === "var" && !variables.has(ref.id)) {
          errors.push({ path, message: `Piping {{var.${ref.id}}}: unknown variable.` });
        } else if (ref.kind === "hidden" && !hidden.has(ref.id)) {
          errors.push({ path, message: `Piping {{hidden.${ref.id}}}: unknown hidden field.` });
        } else if (ref.kind === "quiz") {
          checkQuizRef(ref.id, path);
        }
      }
    }
  };
  if (survey.welcome) {
    checkPiping(survey.welcome.title, "$.welcome.title", 0);
    checkPiping(survey.welcome.message, "$.welcome.message", 0);
  }
  survey.pages.forEach((page, pi) => {
    checkPiping(page.title, `$.pages[${pi}].title`, pi);
    checkPiping(page.description, `$.pages[${pi}].description`, pi);
  });
  for (const p of places.values()) {
    if ("title" in p.q) checkPiping(p.q.title, `${p.path}.title`, p.page);
    if ("description" in p.q) checkPiping(p.q.description, `${p.path}.description`, p.page);
  }
  survey.endings?.forEach((e, i) => {
    checkPiping(e.title, `$.endings[${i}].title`, survey.pages.length);
    checkPiping(e.message, `$.endings[${i}].message`, survey.pages.length);
    e.blocks?.forEach((b, bi) => "text" in b && checkPiping(b.text, `$.endings[${i}].blocks[${bi}].text`, survey.pages.length));
    if ((e.redirectDelaySeconds !== undefined || e.showCountdown) && !e.redirectUrl) warnings.push({ path: `$.endings[${i}]`, message: "redirectDelaySeconds/showCountdown do nothing without a redirectUrl." });
  });
  survey.welcome?.blocks?.forEach((b, bi) => "text" in b && checkPiping(b.text, `$.welcome.blocks[${bi}].text`, 0));

  // ---- look: pictures need alt text; plain http pictures are blocked on https sites --------
  const lookText = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" ? Object.values(v as Record<string, string>).join("") : "");
  const picture = (url: string | undefined, alt: unknown, path: string, needsAlt = true) => {
    if (!url) return;
    if (/^http:\/\//i.test(url)) warnings.push({ path, message: "Plain http picture: browsers block it on https survey pages. Use https or upload_image." });
    if (needsAlt && alt === undefined) warnings.push({ path, message: "Picture without alt text (screen readers): add alt (\"\" for a purely decorative picture)." });
  };
  const screen = (x: { image?: { url: string; alt: unknown }; blocks?: { type: string; url?: string; alt?: unknown }[] } | undefined, path: string) => {
    if (!x) return;
    if (x.image) picture(x.image.url, x.image.alt, `${path}.image`);
    x.blocks?.forEach((b, bi) => b.type === "image" && picture(b.url, b.alt, `${path}.blocks[${bi}]`));
  };
  screen(survey.welcome, "$.welcome");
  if (survey.welcome?.imageUrl) picture(survey.welcome.imageUrl, survey.welcome.image?.alt, "$.welcome.imageUrl");
  survey.endings?.forEach((e, i) => screen(e, `$.endings[${i}]`));
  screen(survey.closedPage, "$.closedPage");
  picture(survey.theme?.logoUrl, survey.theme?.logoAlt, "$.theme.logoUrl");
  picture(survey.theme?.background?.image?.url, "", "$.theme.background.image", false);
  for (const low of lowButtonContrast(survey.theme))
    warnings.push({ path: low.mode === "dark" && themeMode(survey.theme) !== "dark" ? "$.theme.dark.buttonTextColor" : "$.theme.buttonTextColor", message: `Button text on the primary colour has contrast ${low.ratio}:1 in ${low.mode} mode (AA needs 4.5:1): remove buttonTextColor to have it picked automatically, or choose a darker/lighter one.` });
  for (const p of places.values()) {
    const q = p.q as { image?: { url: string; alt: unknown }; options?: { imageUrl?: string; label: unknown }[] };
    if (q.image) picture(q.image.url, q.image.alt, `${p.path}.image`);
    q.options?.forEach((o, oi) => picture(o.imageUrl, lookText(o.label) ? o.label : undefined, `${p.path}.options[${oi}]`));
  }

  // ---- languages --------------------------------------------------------
  const def = survey.defaultLanguage ?? "en";
  const langs = survey.languages ?? [def];
  if (!langs.includes(def)) errors.push({ path: "$.languages", message: `languages must include defaultLanguage '${def}'.` });
  if (langs.length > 1) {
    const missing = new Set<string>();
    const visit = (value: unknown, path: string) => {
      if (value === undefined) return;
      if (typeof value === "string") return langs.filter((l) => l !== def).forEach((l) => missing.add(`${path} (${l})`));
      if (typeof value === "object" && value) for (const l of langs) if (!(l in value)) missing.add(`${path} (${l})`);
    };
    visit(survey.title, "$.title");
    for (const p of places.values()) if ("title" in p.q) visit(p.q.title, `${p.path}.title`);
    if (missing.size) {
      const list = [...missing];
      warnings.push({ path: "$", message: `${list.length} texts lack a translation and will fall back to '${def}', e.g. ${list.slice(0, 3).join("; ")}.` });
    }
  }

  return errors.length ? { ok: false, errors, warnings } : { ok: true, survey, errors: [], warnings };
}

function checkQuestion(survey: Survey, q: Question, path: string, errors: Issue[], warnings: Issue[]) {
  const uniq = (ids: string[], what: string) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) errors.push({ path, message: `Duplicate ${what} id '${id}' in '${q.id}'.` });
      seen.add(id);
    }
  };
  const options = "options" in q ? choiceOptions(survey, q) : [];
  if ("options" in q) {
    uniq(options.map((o) => o.id), "option");
    const need = q.type === "dropdown" ? 1 : 2;
    if (options.length < need) errors.push({ path: `${path}.options`, message: `'${q.id}' needs at least ${need} options${q.optionsFrom ? " (counting carried-forward ones)" : ""}.` });
    if ("allowOther" in q && q.allowOther && q.options.some((o) => o.id === "other")) {
      errors.push({ path, message: "Option id 'other' is reserved when allowOther is true." });
    }
  }
  switch (q.type) {
    case "multiple_choice":
    case "tagbox":
    case "image_picker":
      if (q.type === "image_picker" && !q.multiple && ((q.minSelect ?? 0) > 1 || (q.maxSelect ?? 0) > 1)) {
        // An agent that sets maxSelect 3 but forgets multiple would get a single-pick question without noticing.
        errors.push({ path, message: `'${q.id}' allows only one picture: set multiple: true to let respondents pick several (minSelect/maxSelect only apply then).` });
      } else if (q.type === "image_picker" && !q.multiple && (q.minSelect !== undefined || q.maxSelect !== undefined)) {
        warnings.push({ path, message: "minSelect/maxSelect only apply when multiple is true." });
      }
      if (q.maxSelect !== undefined && q.maxSelect > options.length + ("allowOther" in q && q.allowOther ? 1 : 0)) {
        errors.push({ path, message: "maxSelect is larger than the number of options." });
      }
      if (q.minSelect !== undefined && q.maxSelect !== undefined && q.minSelect > q.maxSelect) {
        errors.push({ path, message: "minSelect is larger than maxSelect." });
      }
      break;
    case "multiple_text":
      uniq(q.items.map((i) => i.id), "item");
      break;
    case "slider": {
      const [min, max, step] = [q.min ?? 0, q.max ?? 100, q.step ?? 1];
      if (min >= max) errors.push({ path, message: "slider min must be below max." });
      else if ((max - min) / step > 10_000) errors.push({ path, message: "slider has more than 10,000 steps; use a bigger step." });
      break;
    }
    case "dynamic_panel":
      if (q.minPanels !== undefined && q.minPanels > (q.maxPanels ?? 10)) errors.push({ path, message: "minPanels is larger than maxPanels." });
      break;
    case "matrix_dropdown":
    case "matrix_dynamic":
      if (q.type === "matrix_dropdown") uniq(q.rows.map((r) => r.id), "row");
      uniq(q.columns.map((c) => c.id), "column");
      if (q.type === "matrix_dynamic" && q.minRows !== undefined && q.minRows > (q.maxRows ?? 10)) errors.push({ path, message: "minRows is larger than maxRows." });
      q.columns.forEach((c, ci) => {
        if (!["dropdown", "single_choice", "multiple_choice"].includes(c.cellType)) return;
        const opts = c.options ?? q.cellOptions;
        if (!opts?.length) errors.push({ path: `${path}.columns[${ci}]`, message: `Column '${c.id}' (${c.cellType}) needs options, or set cellOptions on the question.` });
        else uniq(opts.map((o) => o.id), `option (column ${c.id})`);
      });
      break;
    case "rating":
      if ((q.min ?? 1) >= (q.max ?? 5)) errors.push({ path, message: "rating min must be below max." });
      break;
    case "matrix":
      uniq(q.rows.map((r) => r.id), "row");
      uniq(q.columns.map((c) => c.id), "column");
      break;
    case "ranking":
      if (q.rankTop !== undefined && q.rankTop > options.length) errors.push({ path, message: "rankTop is larger than the number of options." });
      if (q.rankMin !== undefined && q.rankTop !== undefined && q.rankMin > q.rankTop) errors.push({ path, message: "rankMin is larger than rankTop." });
      if (q.rankMode === "all" && (q.rankTop !== undefined || q.rankMin !== undefined)) {
        warnings.push({ path, message: "rankTop/rankMin only apply when rankMode is 'top'; every item is ranked now." });
      }
      if (q.rankMode === "top" && q.rankTop === undefined) warnings.push({ path, message: "rankMode 'top' without rankTop ranks every item; set rankTop (top N)." });
      break;
    case "open_text":
      if (q.validation?.pattern !== undefined) {
        try {
          new RegExp(q.validation.pattern);
        } catch {
          errors.push({ path: `${path}.validation.pattern`, message: "Not a valid regular expression." });
        }
      }
      break;
    case "date":
      if (q.minDate && q.maxDate && q.minDate > q.maxDate) errors.push({ path, message: "minDate is after maxDate." });
      break;
  }
  if ("correctAnswer" in q && q.correctAnswer !== undefined) {
    const msg = validateAnswer({ ...q, required: false } as Question, q.correctAnswer, "x", undefined, survey);
    if (msg) errors.push({ path: `${path}.correctAnswer`, message: `correctAnswer doesn't fit '${q.id}': ${msg}.` });
  }
  if ("defaultValue" in q && q.defaultValue !== undefined) {
    const msg = validateAnswer(q, q.defaultValue, undefined, undefined, survey);
    if (msg) errors.push({ path: `${path}.defaultValue`, message: `defaultValue doesn't fit '${q.id}': ${msg}.` });
  }
  if (q.type === "nps" && q.required === undefined) {
    warnings.push({ path, message: "NPS is usually required; set required: true or false explicitly." });
  }
}
