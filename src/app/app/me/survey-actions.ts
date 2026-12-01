"use server";

import { and, asc, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { db, schema } from "@/db";
import type { FormState } from "@/lib/definitions";
import { todayYmd } from "@/lib/format";
import { resolveMyEmployee } from "@/lib/hrm-data";
import { inAudience, surveyPhase, validateAnswers, type AnswerInput } from "@/lib/surveys";
import { parseOptions } from "@/lib/surveys-data";
import { planModules, requireWorkspace } from "@/lib/tenancy";

/**
 * Records one employee's answers. Participation (who answered) and the response (what was answered) are separate
 * rows; on anonymous surveys the response carries no employee id, so the two can't be joined back together.
 */
export async function submitSurvey(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace();
  const orgId = ws.org.id;
  if (!planModules(ws).includes("hrm")) return { message: "Surveys aren't available in this workspace." };
  const emp = await resolveMyEmployee(orgId, ws.user);
  if (!emp || emp.status === "exited") return { message: "Your login isn't linked to an active employee record." };

  const [survey] = await db.select().from(schema.surveys).where(and(eq(schema.surveys.id, Number(fd.get("surveyId"))), eq(schema.surveys.orgId, orgId))).limit(1);
  if (!survey || surveyPhase(survey, todayYmd()) !== "open" || !inAudience(survey, emp.departmentId)) return { message: "This survey isn't open to you." };

  const qs = await db.select().from(schema.surveyQuestions).where(and(eq(schema.surveyQuestions.orgId, orgId), eq(schema.surveyQuestions.surveyId, survey.id))).orderBy(asc(schema.surveyQuestions.position));
  const input: AnswerInput = {};
  for (const q of qs) {
    const v = fd.get(`q_${q.id}`);
    input[q.id] = typeof v === "string" ? v : undefined;
  }
  const res = validateAnswers(qs.map((q) => ({ id: q.id, type: q.type, text: q.text, options: parseOptions(q.options), required: q.required })), input);
  if (!res.ok) {
    return { errors: Object.fromEntries(Object.entries(res.errors).map(([id, m]) => [`q_${id}`, [m]])), message: "Please answer the highlighted questions." };
  }

  try {
    await db.transaction(async (tx) => {
      // The unique (survey, employee) row makes a second submission fail before any answer is stored.
      await tx.insert(schema.surveyParticipation).values({ orgId, surveyId: survey.id, employeeId: emp.id });
      const [r] = await tx
        .insert(schema.surveyResponses)
        .values({ orgId, surveyId: survey.id, employeeId: survey.anonymous ? null : emp.id, departmentId: emp.departmentId, submittedOn: todayYmd() })
        .returning({ id: schema.surveyResponses.id });
      if (res.answers.length) await tx.insert(schema.surveyAnswers).values(res.answers.map((a) => ({ orgId, responseId: r.id, ...a })));
    });
  } catch {
    return { message: "You have already answered this survey." };
  }
  refresh();
  return { ok: true, message: "Thank you — your response was recorded." };
}
