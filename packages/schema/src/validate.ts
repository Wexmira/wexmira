/**
 * Full survey validation: the Zod shape check plus the cross-reference checks
 * Zod cannot express (unique ids, logic targets, piping refs, forward-only
 * jumps). Messages are written for agents: each has a JSON path and says
 * how to fix it.
 */
import { choiceOptions, isAnswerable, pipingRefs, validateAnswer } from "./engine.js";
import { ExprError, exprRefs, parseExpr } from "./expression.js";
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

  const pageIndex = new Map<string, number>();
  const questionPage = new Map<string, number>();
  const questionIndex = new Map<string, number>();
  const questions = new Map<string, Question>();
  survey.pages.forEach((page, pi) => {
    claim(page.id, `$.pages[${pi}]`);
    pageIndex.set(page.id, pi);
    page.questions.forEach((q, qi) => {
      const path = `$.pages[${pi}].questions[${qi}]`;
      claim(q.id, path);
      questionPage.set(q.id, pi);
      questionIndex.set(q.id, qi);
      questions.set(q.id, q);
      checkQuestion(survey, q, path, errors, warnings);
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

  // ---- expressions ------------------------------------------------------
  const calculated = new Map((survey.variables ?? []).flatMap((v, i) => (v.expression !== undefined ? [[v.id, i] as const] : [])));
  /**
   * upto: on the same page, references may use questions up to this index
   * (-1: none, e.g. a page's own showIf; Infinity: the whole page, e.g. rules run after the page).
   */
  const notYet = (id: string, atPage: number, upto: number) => {
    const qp = questionPage.get(id)!;
    return qp > atPage || (qp === atPage && questionIndex.get(id)! > upto);
  };
  const where = (upto: number) => (upto < 0 ? "earlier pages" : upto === Infinity ? "earlier pages or this page" : "earlier pages or above this question");
  const checkExpr = (src: string, path: string, atPage: number, upto: number, inVariable?: number) => {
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
        const qp = questionPage.get(ref.id);
        if (qp === undefined) errors.push({ path, message: `Expression uses unknown question {q.${ref.id}}.` });
        else if (!isAnswerable(questions.get(ref.id)!)) errors.push({ path, message: `'${ref.id}' is a ${questions.get(ref.id)!.type} block and has no answer.` });
        else if (notYet(ref.id, atPage, upto)) {
          errors.push({ path, message: `Expression uses {q.${ref.id}}, which is not answered yet at this point. Use questions from ${where(upto)}.` });
        }
      } else if (kind === "var") {
        if (!variables.has(ref.id)) errors.push({ path, message: `Expression uses unknown variable {var.${ref.id}}. Declare it in $.variables.` });
        else if (inVariable !== undefined && (calculated.get(ref.id) ?? -1) >= inVariable) {
          warnings.push({ path, message: `Calculated values are computed in declaration order; move '${ref.id}' above this variable or it will use the previous value.` });
        }
      } else if (kind === "hidden" && !hidden.has(ref.id)) errors.push({ path, message: `Expression uses unknown hidden field {hidden.${ref.id}}.` });
    }
  };
  survey.variables?.forEach((v, i) => {
    if (v.expression !== undefined) checkExpr(v.expression, `$.variables[${i}].expression`, survey.pages.length, Infinity, i);
  });

  // ---- conditions -------------------------------------------------------
  const checkCondition = (cond: Condition, path: string, atPage: number, upto: number) => {
    if ("expr" in cond) return checkExpr(cond.expr, `${path}.expr`, atPage, upto);
    if ("all" in cond) return cond.all.forEach((c, i) => checkCondition(c, `${path}.all[${i}]`, atPage, upto));
    if ("any" in cond) return cond.any.forEach((c, i) => checkCondition(c, `${path}.any[${i}]`, atPage, upto));
    if ("not" in cond) return checkCondition(cond.not, `${path}.not`, atPage, upto);
    const needsValue = cond.op !== "answered" && cond.op !== "notAnswered";
    if (needsValue && cond.value === undefined) errors.push({ path, message: `Operator '${cond.op}' needs a value.` });
    if (cond.op === "between" && !(Array.isArray(cond.value) && cond.value.length === 2)) {
      errors.push({ path, message: "'between' needs value [min, max]." });
    }
    if ("question" in cond) {
      const q = questions.get(cond.question);
      if (!q) return errors.push({ path, message: `Unknown question '${cond.question}'.` });
      if (!isAnswerable(q)) errors.push({ path, message: `'${q.id}' is a ${q.type} block and has no answer.` });
      if (notYet(cond.question, atPage, upto)) {
        errors.push({ path, message: `'${cond.question}' is not answered yet at this point. Conditions can only use questions from ${where(upto)}.` });
      }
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

  survey.pages.forEach((page, pi) => {
    if (page.showIf) checkCondition(page.showIf, `$.pages[${pi}].showIf`, pi, -1);
    page.questions.forEach((q, qi) => {
      if (q.showIf) checkCondition(q.showIf, `$.pages[${pi}].questions[${qi}].showIf`, pi, qi - 1);
      const qPath = `$.pages[${pi}].questions[${qi}]`;
      if (q.type === "expression") checkExpr(q.expression, `${qPath}.expression`, pi, qi - 1);
      if ("validators" in q) q.validators?.forEach((v, vi) => checkExpr(v.expr, `${qPath}.validators[${vi}].expr`, pi, qi));
      if ("requiredIf" in q && q.requiredIf) checkCondition(q.requiredIf, `${qPath}.requiredIf`, pi, qi - 1);
      if ("enableIf" in q && q.enableIf) checkCondition(q.enableIf, `${qPath}.enableIf`, pi, qi - 1);
      if ("options" in q) q.options.forEach((o, oi) => o.showIf && checkCondition(o.showIf, `${qPath}.options[${oi}].showIf`, pi, qi - 1));
      if ("optionsFrom" in q && q.optionsFrom) {
        const src = questions.get(q.optionsFrom.question);
        const at = `${qPath}.optionsFrom`;
        if (!src) errors.push({ path: at, message: `Unknown question '${q.optionsFrom.question}'.` });
        else if (!("options" in src)) errors.push({ path: at, message: `'${src.id}' has no options to carry forward (use a choice question).` });
        else if (src.id === q.id) errors.push({ path: at, message: "A question can't carry forward its own options." });
        else if (notYet(src.id, pi, qi - 1)) errors.push({ path: at, message: `'${src.id}' comes after this question; carry forward from an earlier one.` });
      }
      // Same-page display logic must point backwards within the page.
    });
    page.logic?.forEach((rule, ri) => {
      const path = `$.pages[${pi}].logic[${ri}]`;
      checkCondition(rule.if, `${path}.if`, pi, Infinity);
      rule.then.forEach((a, ai) => {
        const ap = `${path}.then[${ai}]`;
        if (a.type === "jumpTo") {
          const to = pageIndex.get(a.page);
          if (to === undefined) errors.push({ path: ap, message: `Unknown page '${a.page}'.` });
          else if (to <= pi) errors.push({ path: ap, message: `jumpTo must go to a later page ('${a.page}' is not after '${page.id}'). Backward jumps could loop.` });
        } else if (a.type === "end") {
          if (a.ending !== undefined && !endings.has(a.ending)) errors.push({ path: ap, message: `Unknown ending '${a.ending}'.` });
        } else {
          if (!variables.has(a.variable)) errors.push({ path: ap, message: `Unknown variable '${a.variable}'.` });
          if (calculated.has(a.variable)) errors.push({ path: ap, message: `'${a.variable}' is calculated from its expression and can't be set by a rule.` });
          if ([a.value, a.add, a.expr].filter((x) => x !== undefined).length !== 1) errors.push({ path: ap, message: "setVariable needs exactly one of value, add or expr." });
          if (a.expr !== undefined) checkExpr(a.expr, `${ap}.expr`, pi, Infinity);
        }
      });
    });
  });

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
    checkCondition(quota.when, `$.quotas[${i}].when`, at, Infinity);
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
          const qp = questionPage.get(ref.id);
          if (qp === undefined) errors.push({ path, message: `Piping {{q.${ref.id}}}: unknown question.` });
          else if (qp >= atPage) warnings.push({ path, message: `Piping {{q.${ref.id}}} uses a question that is not answered before this page; it will show empty.` });
        } else if (ref.kind === "var" && !variables.has(ref.id)) {
          errors.push({ path, message: `Piping {{var.${ref.id}}}: unknown variable.` });
        } else if (ref.kind === "hidden" && !hidden.has(ref.id)) {
          errors.push({ path, message: `Piping {{hidden.${ref.id}}}: unknown hidden field.` });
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
    page.questions.forEach((q, qi) => {
      checkPiping(q.title, `$.pages[${pi}].questions[${qi}].title`, pi);
      checkPiping(q.description, `$.pages[${pi}].questions[${qi}].description`, pi);
    });
  });
  survey.endings?.forEach((e, i) => {
    checkPiping(e.title, `$.endings[${i}].title`, survey.pages.length);
    checkPiping(e.message, `$.endings[${i}].message`, survey.pages.length);
  });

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
    survey.pages.forEach((p, pi) => p.questions.forEach((q, qi) => visit(q.title, `$.pages[${pi}].questions[${qi}].title`)));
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
      if (q.type === "image_picker" && !q.multiple && (q.minSelect !== undefined || q.maxSelect !== undefined)) {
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
  if ("defaultValue" in q && q.defaultValue !== undefined) {
    const msg = validateAnswer(q, q.defaultValue, undefined, undefined, survey);
    if (msg) errors.push({ path: `${path}.defaultValue`, message: `defaultValue doesn't fit '${q.id}': ${msg}.` });
  }
  if (q.type === "nps" && q.required === undefined) {
    warnings.push({ path, message: "NPS is usually required; set required: true or false explicitly." });
  }
}
