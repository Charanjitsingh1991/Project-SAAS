/** Pure survey helpers (no server-only imports) so they can be unit-tested. Dates are "YYYY-MM-DD". */

export const ANON_THRESHOLD = 3;

export type QuestionType = "rating" | "enps" | "choice" | "text";
export type QuestionDraft = { type: QuestionType; text: string; options: string[]; required: boolean };

export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  rating: "Rating 1–5",
  enps: "eNPS 0–10",
  choice: "Single choice",
  text: "Free text",
};

export const ENPS_QUESTION = "On a scale of 0–10, how likely are you to recommend working here to a friend or colleague?";

export const PULSE_TEMPLATE: QuestionDraft[] = [
  { type: "rating", text: "I feel motivated and energised at work.", options: [], required: true },
  { type: "rating", text: "I have the tools and support I need to do my job well.", options: [], required: true },
  { type: "rating", text: "My manager gives me useful feedback and recognition.", options: [], required: true },
  { type: "rating", text: "I'm able to balance my work and personal life.", options: [], required: true },
  { type: "text", text: "What is one thing we could do to make work better?", options: [], required: false },
];

export const ENPS_TEMPLATE: QuestionDraft[] = [
  { type: "enps", text: ENPS_QUESTION, options: [], required: true },
  { type: "text", text: "What is the main reason for your score?", options: [], required: false },
];

const PREFIX = /^(rating|enps|choice|text)\s*:\s*/i;

/**
 * Parses the question editor text: one question per line.
 * `rating: …` (1–5), `enps: …` (0–10), `choice: Question | Option A | Option B`, `text: …`; no prefix means a rating.
 * Every question is required except free text.
 */
export function parseQuestionLines(input: string): { questions: QuestionDraft[]; errors: string[] } {
  const questions: QuestionDraft[] = [];
  const errors: string[] = [];
  input
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .forEach((line, i) => {
      const m = PREFIX.exec(line);
      const type = (m ? m[1].toLowerCase() : "rating") as QuestionType;
      const body = m ? line.slice(m[0].length).trim() : line;
      if (type === "choice") {
        const [text, ...opts] = body.split("|").map((s) => s.trim());
        const options = [...new Set(opts.filter(Boolean))];
        if (!text) errors.push(`Line ${i + 1}: add the question text.`);
        else if (options.length < 2) errors.push(`Line ${i + 1}: a choice question needs at least two options separated by |.`);
        else if (options.length > 10) errors.push(`Line ${i + 1}: at most 10 options.`);
        else questions.push({ type, text: text.slice(0, 300), options: options.map((o) => o.slice(0, 120)), required: true });
        return;
      }
      if (!body) errors.push(`Line ${i + 1}: add the question text.`);
      else questions.push({ type, text: body.slice(0, 300), options: [], required: type !== "text" });
    });
  if (questions.length > 30) errors.push("A survey can have at most 30 questions.");
  return { questions, errors };
}

/** Final question list for a kind: templates fill in blanks, eNPS surveys always carry the eNPS question first. */
export function buildQuestions(kind: "pulse" | "enps" | "custom", typed: QuestionDraft[]): QuestionDraft[] {
  if (kind === "pulse") return typed.length ? typed : PULSE_TEMPLATE;
  if (kind === "enps") {
    if (!typed.length) return ENPS_TEMPLATE;
    return typed.some((q) => q.type === "enps") ? typed : [ENPS_TEMPLATE[0], ...typed];
  }
  return typed;
}

export type Phase = "draft" | "scheduled" | "open" | "closed";

export function surveyPhase(s: { status: "draft" | "open" | "closed"; opensOn: string | null; closesOn: string | null }, today: string): Phase {
  if (s.status === "draft") return "draft";
  if (s.status === "closed" || (s.closesOn && today > s.closesOn)) return "closed";
  if (s.opensOn && today < s.opensOn) return "scheduled";
  return "open";
}

export function parseDepartmentIds(json: string | null | undefined): number[] {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

export function inAudience(s: { audience: "all" | "departments"; departmentIds: string }, departmentId: number | null) {
  if (s.audience === "all") return true;
  return departmentId !== null && parseDepartmentIds(s.departmentIds).includes(departmentId);
}

/* ───── Answers ───── */

export type AnswerInput = Record<number, string | undefined>;
export type QuestionLite = { id: number; type: QuestionType; text: string; options: string[]; required: boolean };
export type CleanAnswer = { questionId: number; valueNum: number | null; valueText: string | null };

/** Validates submitted answers against the questions; returns clean rows or per-question errors. */
export function validateAnswers(questions: readonly QuestionLite[], input: AnswerInput): { ok: true; answers: CleanAnswer[] } | { ok: false; errors: Record<number, string> } {
  const errors: Record<number, string> = {};
  const answers: CleanAnswer[] = [];
  for (const q of questions) {
    const raw = (input[q.id] ?? "").trim();
    if (raw === "") {
      if (q.required) errors[q.id] = "Please answer this question.";
      continue;
    }
    if (q.type === "rating" || q.type === "enps") {
      const [lo, hi] = q.type === "rating" ? [1, 5] : [0, 10];
      const n = Number(raw);
      if (!/^\d+$/.test(raw) || n < lo || n > hi) errors[q.id] = `Choose a number from ${lo} to ${hi}.`;
      else answers.push({ questionId: q.id, valueNum: n, valueText: null });
    } else if (q.type === "choice") {
      if (!q.options.includes(raw)) errors[q.id] = "Choose one of the options.";
      else answers.push({ questionId: q.id, valueNum: null, valueText: raw });
    } else {
      answers.push({ questionId: q.id, valueNum: null, valueText: raw.slice(0, 2000) });
    }
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, answers };
}

/* ───── Aggregates ───── */

/** eNPS: promoters 9–10, passives 7–8, detractors 0–6; score = %promoters − %detractors, rounded (−100…100). */
export function enpsStats(scores: readonly number[]) {
  const total = scores.length;
  const promoters = scores.filter((s) => s >= 9).length;
  const detractors = scores.filter((s) => s <= 6).length;
  const passives = total - promoters - detractors;
  return { total, promoters, passives, detractors, score: total ? Math.round(((promoters - detractors) / total) * 100) : null };
}

export function ratingStats(values: readonly number[]) {
  const dist = [0, 0, 0, 0, 0];
  let sum = 0;
  for (const v of values) {
    if (v >= 1 && v <= 5) {
      dist[v - 1] += 1;
      sum += v;
    }
  }
  const n = dist.reduce((a, b) => a + b, 0);
  return { n, avg: n ? Math.round((sum / n) * 100) / 100 : null, dist };
}

export function choiceStats(values: readonly string[], options: readonly string[]) {
  const counts = new Map(options.map((o) => [o, 0]));
  for (const v of values) if (counts.has(v)) counts.set(v, counts.get(v)! + 1);
  return options.map((option) => ({ option, n: counts.get(option) ?? 0 }));
}

/** Percentage 0–100 (whole number), null when there is no audience. */
export const responseRate = (responses: number, audience: number) => (audience > 0 ? Math.min(100, Math.round((responses / audience) * 100)) : null);

/** Anonymous results (and any group breakdown) are shown only for groups of at least ANON_THRESHOLD responses. */
export const meetsThreshold = (n: number) => n >= ANON_THRESHOLD;

/**
 * Splits grouped values into publishable groups. Groups under the threshold are merged into one
 * "Other" bucket, shown only if that bucket itself reaches the threshold.
 */
export function publishableGroups<T extends { key: string; label: string; values: number[] }>(groups: readonly T[]): { key: string; label: string; values: number[] }[] {
  const shown = groups.filter((g) => meetsThreshold(g.values.length));
  const rest = groups.filter((g) => !meetsThreshold(g.values.length)).flatMap((g) => g.values);
  const out = shown.map((g) => ({ key: g.key, label: g.label, values: g.values }));
  if (meetsThreshold(rest.length)) out.push({ key: "other", label: "Other (small teams)", values: rest });
  return out;
}
