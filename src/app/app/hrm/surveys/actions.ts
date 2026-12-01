"use server";

import { and, eq, inArray } from "drizzle-orm";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import type { FormState } from "@/lib/definitions";
import { addDaysYmd, formObject, todayYmd } from "@/lib/format";
import { isValidYmd } from "@/lib/hrm";
import { buildQuestions, parseQuestionLines } from "@/lib/surveys";
import { notifySurveyOpened } from "@/lib/surveys-data";
import { requireWorkspace } from "@/lib/tenancy";

const KINDS = schema.SURVEY_KINDS as readonly string[];

export async function createSurvey(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const raw = formObject(fd);
  const today = todayYmd();
  const errors: Record<string, string[]> = {};

  const title = (raw.title ?? "").trim();
  if (title.length < 3 || title.length > 140) errors.title = ["Enter a title (3–140 characters)."];
  const kind = KINDS.includes(raw.kind ?? "") ? (raw.kind as (typeof schema.SURVEY_KINDS)[number]) : "pulse";
  const opensOn = raw.opensOn ?? today;
  const closesOn = raw.closesOn ?? addDaysYmd(opensOn, 14);
  if (!isValidYmd(opensOn)) errors.opensOn = ["Enter a valid date."];
  if (!isValidYmd(closesOn)) errors.closesOn = ["Enter a valid date."];
  else if (isValidYmd(opensOn) && closesOn < opensOn) errors.closesOn = ["Closing date can't be before the opening date."];

  const audience = raw.audience === "departments" ? "departments" : "all";
  const deptIds = [...new Set(fd.getAll("departmentIds").map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (audience === "departments") {
    if (!deptIds.length) errors.departmentIds = ["Pick at least one department."];
    else {
      const valid = await db.select({ id: schema.departments.id }).from(schema.departments).where(and(eq(schema.departments.orgId, orgId), inArray(schema.departments.id, deptIds)));
      if (valid.length !== deptIds.length) errors.departmentIds = ["Department not found."];
    }
  }

  const parsed = parseQuestionLines(raw.questions ?? "");
  const questions = buildQuestions(kind, parsed.questions);
  if (parsed.errors.length) errors.questions = [parsed.errors[0]];
  else if (!questions.length) errors.questions = ["Add at least one question."];
  if (Object.keys(errors).length) return { errors };

  const publish = raw.intent === "publish";
  const [row] = await db
    .insert(schema.surveys)
    .values({
      orgId,
      title,
      description: raw.description ?? null,
      kind,
      anonymous: raw.anonymous === "on",
      audience,
      departmentIds: JSON.stringify(audience === "departments" ? deptIds : []),
      status: publish ? "open" : "draft",
      opensOn,
      closesOn,
      createdBy: ws.user.id,
    })
    .returning({ id: schema.surveys.id });
  await db.insert(schema.surveyQuestions).values(questions.map((q, i) => ({ orgId, surveyId: row.id, position: i, type: q.type, text: q.text, options: JSON.stringify(q.options), required: q.required })));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "survey", entityId: row.id, action: "created", summary: `Created ${kind} survey "${title}"` });
  if (publish) await announce(ws, row.id);
  redirect(`/app/hrm/surveys/${row.id}`);
}

async function loadSurvey(orgId: number, id: number) {
  if (!Number.isInteger(id)) return null;
  const [s] = await db.select().from(schema.surveys).where(and(eq(schema.surveys.id, id), eq(schema.surveys.orgId, orgId))).limit(1);
  return s ?? null;
}

/** Emails the audience once per survey (notifiedAt guards against repeats). */
async function announce(ws: Awaited<ReturnType<typeof requireWorkspace>>, id: number) {
  const s = await loadSurvey(ws.org.id, id);
  if (!s || s.notifiedAt) return;
  await db.update(schema.surveys).set({ notifiedAt: new Date() }).where(and(eq(schema.surveys.id, s.id), eq(schema.surveys.orgId, ws.org.id)));
  const res = await notifySurveyOpened(ws.org.id, ws.org.name, s);
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "survey", entityId: s.id, action: "notified", summary: `Survey "${s.title}" announced by email (${res.sent} sent, ${res.failed} not sent)` });
}

export async function publishSurvey(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const s = await loadSurvey(ws.org.id, Number(fd.get("id")));
  if (!s || s.status !== "draft") return;
  const today = todayYmd();
  const opensOn = s.opensOn && s.opensOn > today ? s.opensOn : today;
  const closesOn = s.closesOn && s.closesOn >= opensOn ? s.closesOn : addDaysYmd(opensOn, 14);
  await db.update(schema.surveys).set({ status: "open", opensOn, closesOn }).where(and(eq(schema.surveys.id, s.id), eq(schema.surveys.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "survey", entityId: s.id, action: "published", summary: `Opened survey "${s.title}"` });
  // Future-dated surveys are announced by the daily cron on their opening date.
  if (opensOn <= today) await announce(ws, s.id);
  refresh();
}

export async function closeSurvey(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const s = await loadSurvey(ws.org.id, Number(fd.get("id")));
  if (!s || s.status === "closed") return;
  await db.update(schema.surveys).set({ status: "closed" }).where(and(eq(schema.surveys.id, s.id), eq(schema.surveys.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "survey", entityId: s.id, action: "closed", summary: `Closed survey "${s.title}"` });
  refresh();
}

export async function deleteSurvey(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const s = await loadSurvey(ws.org.id, Number(fd.get("id")));
  if (!s) return;
  await db.delete(schema.surveys).where(and(eq(schema.surveys.id, s.id), eq(schema.surveys.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "survey", entityId: s.id, action: "deleted", summary: `Deleted survey "${s.title}" and its responses` });
  redirect("/app/hrm/surveys");
}
