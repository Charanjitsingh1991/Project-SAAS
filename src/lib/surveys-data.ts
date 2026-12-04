import "server-only";
import { and, asc, eq, inArray, isNull, lte, ne } from "drizzle-orm";
import { db, schema } from "@/db";
import { sendEmail } from "./email";
import { formatDate } from "./format";
import {
  ANON_THRESHOLD,
  choiceStats,
  enpsStats,
  inAudience,
  meetsThreshold,
  publishableGroups,
  ratingStats,
  responseRate,
  surveyPhase,
  type QuestionType,
} from "./surveys";
import { appOrigin } from "./url";

export type Survey = typeof schema.surveys.$inferSelect;

export const parseOptions = (json: string) => {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((o): o is string => typeof o === "string") : [];
  } catch {
    return [];
  }
};

/** Active employees (not exited) the survey is addressed to. */
export async function audienceOf(orgId: number, survey: Pick<Survey, "audience" | "departmentIds">) {
  const rows = await db
    .select({ id: schema.employees.id, name: schema.employees.name, email: schema.employees.email, departmentId: schema.employees.departmentId, userId: schema.employees.userId })
    .from(schema.employees)
    .where(and(eq(schema.employees.orgId, orgId), ne(schema.employees.status, "exited")))
    .orderBy(asc(schema.employees.name));
  return rows.filter((e) => inAudience(survey, e.departmentId));
}

/** Surveys an employee can answer right now (open, addressed to them), flagged when already answered. */
export async function surveysForEmployee(orgId: number, employee: { id: number; departmentId: number | null }, today: string) {
  const [all, done] = await Promise.all([
    db.select().from(schema.surveys).where(and(eq(schema.surveys.orgId, orgId), eq(schema.surveys.status, "open"))).orderBy(asc(schema.surveys.closesOn)),
    db.select({ surveyId: schema.surveyParticipation.surveyId }).from(schema.surveyParticipation).where(and(eq(schema.surveyParticipation.orgId, orgId), eq(schema.surveyParticipation.employeeId, employee.id))),
  ]);
  const answered = new Set(done.map((d) => d.surveyId));
  return all
    .filter((s) => surveyPhase(s, today) === "open" && inAudience(s, employee.departmentId))
    .map((s) => ({ survey: s, answered: answered.has(s.id) }));
}

export type QuestionResult = {
  id: number;
  type: QuestionType;
  text: string;
  /** Answers counted (0 when the survey is hidden by the anonymity threshold). */
  n: number;
  rating?: ReturnType<typeof ratingStats>;
  enps?: ReturnType<typeof enpsStats>;
  choices?: { option: string; n: number }[];
  texts?: string[];
  byDepartment?: { label: string; n: number; value: number | null }[];
};

export type SurveyResults = {
  responses: number;
  audience: number;
  rate: number | null;
  /** Anonymous survey with too few responses: aggregates are withheld. */
  hidden: boolean;
  enps: ReturnType<typeof enpsStats> | null;
  questions: QuestionResult[];
};

/** Aggregates for the results page. Anonymous surveys under ANON_THRESHOLD responses withhold every breakdown. */
export async function loadSurveyResults(orgId: number, survey: Survey): Promise<SurveyResults> {
  const [questions, responses, audience, depts] = await Promise.all([
    db.select().from(schema.surveyQuestions).where(and(eq(schema.surveyQuestions.orgId, orgId), eq(schema.surveyQuestions.surveyId, survey.id))).orderBy(asc(schema.surveyQuestions.position), asc(schema.surveyQuestions.id)),
    db.select({ id: schema.surveyResponses.id, departmentId: schema.surveyResponses.departmentId }).from(schema.surveyResponses).where(and(eq(schema.surveyResponses.orgId, orgId), eq(schema.surveyResponses.surveyId, survey.id))),
    audienceOf(orgId, survey),
    db.select({ id: schema.departments.id, name: schema.departments.name }).from(schema.departments).where(eq(schema.departments.orgId, orgId)),
  ]);
  const rate = responseRate(responses.length, audience.length);
  const hidden = survey.anonymous && !meetsThreshold(responses.length);
  const base = { responses: responses.length, audience: audience.length, rate, hidden };
  if (hidden || !responses.length) {
    return { ...base, enps: null, questions: questions.map((q) => ({ id: q.id, type: q.type, text: q.text, n: 0 })) };
  }

  const answers = await db
    .select({ responseId: schema.surveyAnswers.responseId, questionId: schema.surveyAnswers.questionId, num: schema.surveyAnswers.valueNum, text: schema.surveyAnswers.valueText })
    .from(schema.surveyAnswers)
    .where(and(eq(schema.surveyAnswers.orgId, orgId), inArray(schema.surveyAnswers.responseId, responses.map((r) => r.id))));
  const deptOf = new Map(responses.map((r) => [r.id, r.departmentId]));
  const deptName = new Map(depts.map((d) => [d.id, d.name]));
  const byQ = new Map<number, typeof answers>();
  for (const a of answers) (byQ.get(a.questionId) ?? byQ.set(a.questionId, []).get(a.questionId)!).push(a);

  let overallEnps: SurveyResults["enps"] = null;
  const out: QuestionResult[] = questions.map((q) => {
    const rows = byQ.get(q.id) ?? [];
    const res: QuestionResult = { id: q.id, type: q.type, text: q.text, n: rows.length };
    if (q.type === "rating" || q.type === "enps") {
      const nums = rows.flatMap((r) => (r.num === null ? [] : [r.num]));
      if (q.type === "rating") res.rating = ratingStats(nums);
      else {
        res.enps = enpsStats(nums);
        overallEnps ??= res.enps;
      }
      const groups = new Map<string, { key: string; label: string; values: number[] }>();
      for (const r of rows) {
        if (r.num === null) continue;
        const dep = deptOf.get(r.responseId) ?? null;
        const key = dep === null ? "none" : String(dep);
        const g = groups.get(key) ?? { key, label: dep === null ? "No department" : (deptName.get(dep) ?? "Department"), values: [] };
        g.values.push(r.num);
        groups.set(key, g);
      }
      const shown = publishableGroups([...groups.values()]);
      if (shown.length > 1 || (shown.length === 1 && groups.size > 1)) {
        res.byDepartment = shown.map((g) => ({
          label: g.label,
          n: g.values.length,
          value: q.type === "rating" ? ratingStats(g.values).avg : enpsStats(g.values).score,
        }));
      }
    } else if (q.type === "choice") {
      res.choices = choiceStats(rows.flatMap((r) => (r.text ? [r.text] : [])), parseOptions(q.options));
    } else {
      // Alphabetical, no timestamps or ids: submission order must not point at a person.
      res.texts = rows.flatMap((r) => (r.text ? [r.text] : [])).sort((a, b) => a.localeCompare(b));
    }
    return res;
  });
  return { ...base, enps: overallEnps, questions: out };
}

/** Emails each addressed employee (one message each, so recipients never see one another). Never throws. */
export async function notifySurveyOpened(orgId: number, orgName: string, survey: Survey): Promise<{ sent: number; failed: number; skipped: number }> {
  try {
    const people = await audienceOf(orgId, survey);
    const userIds = people.flatMap((p) => (p.userId ? [p.userId] : []));
    const users = userIds.length ? await db.select({ id: schema.users.id, email: schema.users.email }).from(schema.users).where(inArray(schema.users.id, userIds)) : [];
    const userEmail = new Map(users.map((u) => [u.id, u.email]));
    const targets = people.map((p) => ({ name: p.name, email: (p.userId && userEmail.get(p.userId)) || p.email })).filter((t): t is { name: string; email: string } => !!t.email);
    const url = `${await appOrigin()}/app/me/surveys/${survey.id}`;
    const window = survey.closesOn ? ` It closes on ${formatDate(survey.closesOn)}.` : "";
    let sent = 0;
    let failed = 0;
    for (let i = 0; i < targets.length; i += 10) {
      const results = await Promise.all(
        targets.slice(i, i + 10).map((t) =>
          sendEmail({
            to: t.email,
            subject: `${orgName}: ${survey.title}`,
            paragraphs: [
              `Hi ${t.name.split(" ")[0]},`,
              `${orgName} would like your input: "${survey.title}".${window}`,
              survey.anonymous ? "Your answers are anonymous — results are only shown in groups of three or more." : "Your answers are linked to your name.",
              "It takes a couple of minutes.",
            ],
            action: { label: "Take the survey", url },
          }),
        ),
      );
      for (const r of results) {
        if (r.sent) sent++;
        else failed++;
      }
    }
    return { sent, failed, skipped: people.length - targets.length };
  } catch (e) {
    console.error("survey notify failed", e);
    return { sent: 0, failed: 0, skipped: 0 };
  }
}

export { ANON_THRESHOLD };

/** Daily cron: announces open surveys whose opening date has arrived and that were not announced yet. */
export async function announceDueSurveys(today: string) {
  const due = await db
    .select({ survey: schema.surveys, orgName: schema.organizations.name })
    .from(schema.surveys)
    .innerJoin(schema.organizations, eq(schema.surveys.orgId, schema.organizations.id))
    .where(and(eq(schema.surveys.status, "open"), isNull(schema.surveys.notifiedAt), lte(schema.surveys.opensOn, today)));
  let announced = 0;
  for (const { survey, orgName } of due) {
    // Claim first so an overlapping run can't email twice.
    const claimed = await db
      .update(schema.surveys)
      .set({ notifiedAt: new Date() })
      .where(and(eq(schema.surveys.id, survey.id), isNull(schema.surveys.notifiedAt)))
      .returning({ id: schema.surveys.id });
    if (!claimed.length) continue;
    await notifySurveyOpened(survey.orgId, orgName, survey);
    announced++;
  }
  return announced;
}
