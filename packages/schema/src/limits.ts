/**
 * How many answers a question takes, worked out once from its settings so the
 * engine's checks, the respondent's instruction text, the editor, exports and
 * the PDF all use the same numbers (nothing hard-coded per screen).
 */
import type { Question } from "./survey.js";
import { uiText } from "./ui-strings.js";

type Ranking = Extract<Question, { type: "ranking" }>;

export interface RankLimits {
  /** all: every item gets a rank. top: only the top items are picked and ordered. */
  mode: "all" | "top";
  /** Fewest items a complete answer ranks. */
  min: number;
  /** Most items a respondent can rank. */
  max: number;
  /** Items offered (after carry-forward and option conditions). */
  of: number;
}

/** The real "rank how many" setting of a ranking question with `optionCount` items on offer. */
export function rankingLimits(q: Pick<Ranking, "rankMode" | "rankTop" | "rankMin">, optionCount: number): RankLimits {
  const of = Math.max(0, optionCount);
  const mode = q.rankMode ?? (q.rankTop !== undefined ? "top" : "all");
  if (mode === "all") return { mode, min: of, max: of, of };
  const max = Math.min(q.rankTop ?? of, of);
  return { mode, min: Math.min(q.rankMin ?? max, max), max, of };
}

/** The engine's (English) message when a ranking has the wrong number of items. */
export function rankingMessage(l: RankLimits): string {
  if (l.mode === "all") return `Rank all ${l.of} options`;
  return l.min === l.max ? `Rank ${l.max} options` : `Rank ${l.min} to ${l.max} options`;
}

/** The results line above a ranking table ("Top 3 ranking. Score: rank 1 earns 3 points, ..."), in the survey's language and singular for 1. */
export function rankingResultSummary(lang: string, mode: "all" | "top", positions: number): string {
  const what = uiText(lang, mode === "top" ? "rankResultTop" : "rankResultAll", { n: positions });
  return `${what}. ${positions === 1 ? uiText(lang, "rankScore1") : uiText(lang, "rankScore", { n: positions })}`;
}

/** What the respondent is asked to do, in their language. */
export function rankingInstruction(lang: string, l: RankLimits): string {
  if (l.mode === "all") return uiText(lang, "rankAll", { n: l.of });
  if (l.min === l.max) return uiText(lang, "rankTopN", { n: l.max });
  if (l.min <= 1) return uiText(lang, "rankUpTo", { n: l.max });
  return uiText(lang, "rankBetween", { min: l.min, max: l.max });
}

/**
 * Hint for a multi-select (multiple_choice, tagbox, image_picker with multiple)
 * from its minSelect/maxSelect, or null when any number is fine. `of` caps the
 * numbers at the choices on offer.
 */
export function choiceInstruction(lang: string, min: number | undefined, max: number | undefined, of: number): string | null {
  const hi = max === undefined ? undefined : Math.min(max, of);
  const lo = min === undefined || min <= 0 ? undefined : Math.min(min, of);
  if (lo !== undefined && hi !== undefined) return lo === hi ? uiText(lang, "chooseExactly", { n: hi }) : uiText(lang, "chooseBetween", { min: lo, max: hi });
  if (hi !== undefined) return hi >= of ? null : uiText(lang, "chooseUpTo", { n: hi });
  if (lo !== undefined && lo > 1) return uiText(lang, "chooseAtLeast", { n: lo });
  return null;
}
