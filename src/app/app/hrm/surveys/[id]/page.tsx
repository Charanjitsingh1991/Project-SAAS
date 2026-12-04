import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { ActionButton } from "@/components/app/forms";
import { Badge, Card, EmptyState, PageHeader, Stat, type Tone } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatDate, todayYmd } from "@/lib/format";
import { ANON_THRESHOLD, QUESTION_TYPE_LABEL, surveyPhase, type Phase } from "@/lib/surveys";
import { loadSurveyResults, type QuestionResult } from "@/lib/surveys-data";
import { requireWorkspace } from "@/lib/tenancy";
import { hrmTabs } from "../../tabs";
import { closeSurvey, publishSurvey } from "../actions";

export const metadata: Metadata = { title: "Survey results" };

const PHASE_TONE: Record<Phase, Tone> = { draft: "card", scheduled: "lilac", open: "mint", closed: "butter" };

function Bar({ label, n, total, tone = "bg-ink" }: { label: string; n: number; total: number; tone?: string }) {
  const pct = total ? Math.round((n / total) * 100) : 0;
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="w-28 shrink-0 truncate text-ink-soft">{label}</span>
      <span className="h-2.5 flex-1 rounded-full bg-paper-2">
        <span className={`block h-2.5 rounded-full ${tone}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="w-16 text-right font-mono text-xs">{n} · {pct}%</span>
    </div>
  );
}

function QuestionCard({ q, anonymous }: { q: QuestionResult; anonymous: boolean }) {
  return (
    <Card title={q.text} actions={<span className="text-xs text-ink-mute">{QUESTION_TYPE_LABEL[q.type]} · {q.n} answer(s)</span>}>
      {q.n === 0 ? (
        <p className="text-sm text-ink-soft">No answers.</p>
      ) : q.rating ? (
        <div className="space-y-2">
          <p className="text-sm">
            Average <strong className="font-display text-2xl">{q.rating.avg}</strong> / 5
          </p>
          {[5, 4, 3, 2, 1].map((v) => (
            <Bar key={v} label={`${v}`} n={q.rating!.dist[v - 1]} total={q.rating!.n} />
          ))}
        </div>
      ) : q.enps ? (
        <div className="space-y-2">
          <p className="text-sm">
            eNPS <strong className="font-display text-2xl">{q.enps.score}</strong>
          </p>
          <Bar label="Promoters 9–10" n={q.enps.promoters} total={q.enps.total} tone="bg-emerald-500" />
          <Bar label="Passives 7–8" n={q.enps.passives} total={q.enps.total} tone="bg-amber-400" />
          <Bar label="Detractors 0–6" n={q.enps.detractors} total={q.enps.total} tone="bg-signal" />
        </div>
      ) : q.choices ? (
        <div className="space-y-2">
          {q.choices.map((c) => (
            <Bar key={c.option} label={c.option} n={c.n} total={q.n} />
          ))}
        </div>
      ) : (
        <ul className="max-h-80 space-y-2 overflow-auto text-sm">
          {(q.texts ?? []).map((t, i) => (
            <li key={i} className="rounded-xl bg-paper-2 px-3 py-2 whitespace-pre-line">{t}</li>
          ))}
          {anonymous && <li className="text-xs text-ink-mute">Comments are shown in alphabetical order, without names or times.</li>}
        </ul>
      )}
      {q.byDepartment && q.byDepartment.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <p className="mb-2 font-mono text-[11px] tracking-widest text-ink-mute uppercase">By department · groups of {ANON_THRESHOLD}+ only</p>
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {q.byDepartment.map((d) => (
              <li key={d.label} className="flex justify-between gap-3">
                <span>{d.label} <span className="text-xs text-ink-mute">({d.n})</span></span>
                <span className="font-mono">{d.value ?? "—"}{q.type === "rating" ? " / 5" : ""}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

export default async function SurveyResultsPage({ params }: { params: Promise<{ id: string }> }) {
  const ws = await requireWorkspace({ module: "hrm" });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const [survey] = await db.select().from(schema.surveys).where(and(eq(schema.surveys.id, id), eq(schema.surveys.orgId, ws.org.id))).limit(1);
  if (!survey) notFound();
  const phase = surveyPhase(survey, todayYmd());
  const r = await loadSurveyResults(ws.org.id, survey);

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {survey.title} <Badge tone={PHASE_TONE[phase]}>{phase}</Badge>
          </span>
        }
        description={`${survey.kind === "enps" ? "eNPS" : survey.kind} survey · ${survey.anonymous ? "anonymous" : "named"} · ${survey.opensOn ? formatDate(survey.opensOn) : "—"} → ${survey.closesOn ? formatDate(survey.closesOn) : "—"}`}
        tabs={hrmTabs(ws, "surveys")}
        actions={
          <>
            {survey.status === "draft" && <ActionButton action={publishSurvey} fields={{ id: survey.id }} confirm="Open this survey and email the audience?" className="h-10 px-4">Publish</ActionButton>}
            {survey.status === "open" && <ActionButton action={closeSurvey} fields={{ id: survey.id }} confirm="Close this survey now?" className="h-10 px-4">Close survey</ActionButton>}
            <Link href="/app/hrm/surveys" className="inline-flex h-10 items-center gap-1.5 rounded-full border border-ink/20 px-4 text-sm hover:border-ink">
              <ArrowLeft className="size-4" /> All surveys
            </Link>
          </>
        }
      />
      {survey.description && <p className="mb-6 max-w-2xl text-sm text-ink-soft">{survey.description}</p>}

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Responses" value={r.responses} hint={`of ${r.audience} invited`} tone="sky" />
        <Stat label="Response rate" value={r.rate === null ? "—" : `${r.rate}%`} tone="mint" />
        <Stat label="eNPS" value={r.enps?.score ?? "—"} hint={r.enps ? `${r.enps.promoters} promoters · ${r.enps.detractors} detractors` : survey.kind === "enps" ? "Needs responses" : "No eNPS question"} tone="lilac" />
        <Stat label="Questions" value={r.questions.length} tone="card" />
      </div>

      {survey.anonymous && (
        <p className="mb-6 flex items-start gap-2 rounded-xl bg-mint/40 px-4 py-3 text-sm">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          <span>Anonymous survey: answers are not linked to anyone, and results stay hidden until at least {ANON_THRESHOLD} people respond. Department splits show only teams with {ANON_THRESHOLD}+ responses.</span>
        </p>
      )}

      {r.hidden ? (
        <Card>
          <EmptyState title="Not enough responses yet">
            {r.responses} of the {ANON_THRESHOLD} needed to protect anonymity. Detailed results unlock automatically.
          </EmptyState>
        </Card>
      ) : r.responses === 0 ? (
        <Card>
          <EmptyState title="No responses yet" />
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          {r.questions.map((q) => (
            <QuestionCard key={q.id} q={q} anonymous={survey.anonymous} />
          ))}
        </div>
      )}
    </>
  );
}
