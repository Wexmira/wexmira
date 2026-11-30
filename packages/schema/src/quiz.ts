/**
 * Quiz scoring: questions with a correctAnswer earn their points (default 1)
 * when answered correctly. Only questions the respondent actually saw count.
 */
import { isEmptyValue } from "./expression.js";
import type { AnswerValue, Question } from "./survey.js";

export interface QuizResult {
  score: number;
  maxScore: number;
  correct: number;
  total: number;
  /** score / maxScore * 100, rounded to one decimal. */
  percent: number;
  /** Set when settings.quiz.passPercent is set. */
  passed?: boolean;
  questions: { id: string; correct: boolean; points: number }[];
}

/** Names usable as {quiz.name} in expressions and {{quiz.name}} in texts. */
export const QUIZ_FIELDS = ["score", "maxScore", "correct", "total", "percent", "passed"] as const;

const norm = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : v);

function same(a: unknown, b: unknown): boolean {
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b) && !Number.isNaN(Number(a));
  return norm(a) === norm(b);
}

/** Lists match in any order (multiple choice), except when ordered (ranking). Objects match key by key. */
export function isCorrect(answer: AnswerValue | undefined, expected: AnswerValue, ordered = false): boolean {
  if (isEmptyValue(answer)) return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(answer) || answer.length !== expected.length) return false;
    if (ordered) return expected.every((e, i) => isCorrect(answer[i], e));
    return expected.every((e) => answer.some((a) => isCorrect(a, e))) && answer.every((a) => expected.some((e) => isCorrect(a, e)));
  }
  if (expected !== null && typeof expected === "object") {
    if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return false;
    const keys = new Set([...Object.keys(expected), ...Object.keys(answer)]);
    return [...keys].every((k) => expected[k] !== undefined && isCorrect(answer[k], expected[k]!));
  }
  return same(answer, expected);
}

/** Score the given questions; undefined when none of them has a correctAnswer. */
export function scoreQuiz(questions: Question[], answers: Record<string, AnswerValue>, passPercent?: number): QuizResult | undefined {
  const items = questions.flatMap((q) => ("correctAnswer" in q && q.correctAnswer !== undefined ? [{ q, expected: q.correctAnswer }] : []));
  if (!items.length) return undefined;
  const scored = items.map(({ q, expected }) => {
    const points = ("points" in q ? q.points : undefined) ?? 1;
    const ok = isCorrect(answers[q.id], expected, q.type === "ranking");
    return { id: q.id, correct: ok, points: ok ? points : 0, max: points };
  });
  const score = scored.reduce((n, x) => n + x.points, 0);
  const maxScore = scored.reduce((n, x) => n + x.max, 0);
  const percent = maxScore ? Math.round((score / maxScore) * 1000) / 10 : 0;
  return {
    score,
    maxScore,
    correct: scored.filter((x) => x.correct).length,
    total: scored.length,
    percent,
    ...(passPercent !== undefined ? { passed: percent >= passPercent } : {}),
    questions: scored.map(({ id, correct, points }) => ({ id, correct, points })),
  };
}
