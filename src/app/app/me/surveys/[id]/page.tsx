import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { Card, EmptyState, PageHeader } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatDate, todayYmd } from "@/lib/format";
import { resolveMyEmployee } from "@/lib/hrm-data";
import { inAudience, surveyPhase } from "@/lib/surveys";
import { parseOptions } from "@/lib/surveys-data";
import { planModules, requireWorkspace } from "@/lib/tenancy";
import { submitSurvey } from "../../survey-actions";
import { SurveyForm } from "./survey-form";

export const metadata: Metadata = { title: "Survey" };

export default async function MySurveyPage({ params }: { params: Promise<{ id: string }> }) {
  const ws = await requireWorkspace();
  const orgId = ws.org.id;
  const id = Number((await params).id);
  if (!Number.isInteger(id) || !planModules(ws).includes("hrm")) notFound();
  const emp = await resolveMyEmployee(orgId, ws.user);
  const [survey] = await db.select().from(schema.surveys).where(and(eq(schema.surveys.id, id), eq(schema.surveys.orgId, orgId))).limit(1);
  // Drafts and surveys addressed to other departments don't exist as far as employees are concerned.
  if (!survey || survey.status === "draft" || !emp || !inAudience(survey, emp.departmentId)) notFound();

  const phase = surveyPhase(survey, todayYmd());
  const [done] = await db
    .select({ id: schema.surveyParticipation.id })
    .from(schema.surveyParticipation)
    .where(and(eq(schema.surveyParticipation.surveyId, survey.id), eq(schema.surveyParticipation.employeeId, emp.id), eq(schema.surveyParticipation.orgId, orgId)))
    .limit(1);
  const qs = phase === "open" && !done ? await db.select().from(schema.surveyQuestions).where(and(eq(schema.surveyQuestions.orgId, orgId), eq(schema.surveyQuestions.surveyId, survey.id))).orderBy(asc(schema.surveyQuestions.position)) : [];

  return (
    <>
      <PageHeader
        title={survey.title}
        description={survey.description ?? (survey.closesOn ? `Open until ${formatDate(survey.closesOn)}.` : undefined)}
        actions={
          <Link href="/app/me" className="inline-flex h-10 items-center gap-1.5 rounded-full border border-ink/20 px-4 text-sm hover:border-ink">
            <ArrowLeft className="size-4" /> My space
          </Link>
        }
      />
      <div className="max-w-2xl space-y-4">
        <p className="flex items-start gap-2 rounded-xl bg-mint/40 px-4 py-3 text-sm">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          {survey.anonymous ? "This survey is anonymous. Your answers are never linked to your name, and results are shown only for groups of three or more." : "Your answers on this survey are linked to your name."}
        </p>
        {done ? (
          <Card>
            <EmptyState title="Thanks — you've already responded" />
          </Card>
        ) : phase === "scheduled" ? (
          <Card>
            <EmptyState title="Not open yet">This survey opens on {survey.opensOn ? formatDate(survey.opensOn) : "a later date"}.</EmptyState>
          </Card>
        ) : phase === "closed" ? (
          <Card>
            <EmptyState title="This survey is closed" />
          </Card>
        ) : (
          <Card>
            <SurveyForm surveyId={survey.id} action={submitSurvey} questions={qs.map((q) => ({ id: q.id, type: q.type, text: q.text, options: parseOptions(q.options), required: q.required }))} />
          </Card>
        )}
      </div>
    </>
  );
}
