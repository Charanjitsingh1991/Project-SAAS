import type { Metadata } from "next";
import Link from "next/link";
import { asc, count, desc, eq, ne, and } from "drizzle-orm";
import { ActionButton, ActionForm, Input, Select, Textarea } from "@/components/app/forms";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th, type Tone } from "@/components/app/ui";
import { db, schema } from "@/db";
import { addDaysYmd, formatDate, todayYmd } from "@/lib/format";
import { inAudience, responseRate, surveyPhase, type Phase } from "@/lib/surveys";
import { requireWorkspace } from "@/lib/tenancy";
import { hrmTabs } from "../tabs";
import { closeSurvey, createSurvey, deleteSurvey, publishSurvey } from "./actions";

export const metadata: Metadata = { title: "Surveys" };

const PHASE_TONE: Record<Phase, Tone> = { draft: "card", scheduled: "lilac", open: "mint", closed: "butter" };
const btn = "inline-flex h-10 items-center justify-center rounded-full px-5 text-sm font-medium transition";

export default async function SurveysPage() {
  const ws = await requireWorkspace({ module: "hrm" });
  const orgId = ws.org.id;
  const today = todayYmd();
  const [surveys, counts, emps, depts] = await Promise.all([
    db.select().from(schema.surveys).where(eq(schema.surveys.orgId, orgId)).orderBy(desc(schema.surveys.createdAt), desc(schema.surveys.id)),
    db.select({ surveyId: schema.surveyResponses.surveyId, n: count() }).from(schema.surveyResponses).where(eq(schema.surveyResponses.orgId, orgId)).groupBy(schema.surveyResponses.surveyId),
    db.select({ departmentId: schema.employees.departmentId }).from(schema.employees).where(and(eq(schema.employees.orgId, orgId), ne(schema.employees.status, "exited"))),
    db.select({ id: schema.departments.id, name: schema.departments.name }).from(schema.departments).where(eq(schema.departments.orgId, orgId)).orderBy(asc(schema.departments.name)),
  ]);
  const responses = new Map(counts.map((c) => [c.surveyId, Number(c.n)]));

  return (
    <>
      <PageHeader title="Surveys" description="Pulse checks, eNPS and custom surveys. Employees answer from My space; anonymous results appear only in groups of three or more." tabs={hrmTabs(ws, "surveys")} />
      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <Card title="All surveys">
          {surveys.length === 0 ? (
            <EmptyState title="No surveys yet">Create a pulse or eNPS survey to hear from your team.</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Survey</Th>
                  <Th>Status</Th>
                  <Th>Window</Th>
                  <Th className="text-right">Responses</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {surveys.map((s) => {
                  const phase = surveyPhase(s, today);
                  const audience = emps.filter((e) => inAudience(s, e.departmentId)).length;
                  const n = responses.get(s.id) ?? 0;
                  const rate = responseRate(n, audience);
                  return (
                    <tr key={s.id}>
                      <Td>
                        <Link href={`/app/hrm/surveys/${s.id}`} className="font-medium hover:underline">{s.title}</Link>
                        <span className="block text-xs text-ink-mute">
                          {s.kind === "enps" ? "eNPS" : s.kind} · {s.anonymous ? "anonymous" : "named"} · {s.audience === "all" ? "everyone" : "selected departments"}
                        </span>
                      </Td>
                      <Td>
                        <Badge tone={PHASE_TONE[phase]}>{phase}</Badge>
                      </Td>
                      <Td className="whitespace-nowrap text-xs">
                        {s.opensOn ? formatDate(s.opensOn) : "—"} → {s.closesOn ? formatDate(s.closesOn) : "—"}
                      </Td>
                      <Td className="text-right tabular-nums">
                        {n}/{audience}
                        {rate !== null && <span className="ml-1 text-xs text-ink-mute">{rate}%</span>}
                      </Td>
                      <Td>
                        <div className="flex justify-end gap-1.5">
                          {s.status === "draft" && <ActionButton action={publishSurvey} fields={{ id: s.id }} confirm="Open this survey and email the audience?">Publish</ActionButton>}
                          {s.status === "open" && <ActionButton action={closeSurvey} fields={{ id: s.id }} confirm="Close this survey now?">Close</ActionButton>}
                          <ActionButton action={deleteSurvey} fields={{ id: s.id }} confirm={`Delete "${s.title}" and all its responses?`}>Delete</ActionButton>
                        </div>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>

        <Card title="New survey" className="h-fit">
          <ActionForm action={createSurvey} resetOnSuccess={false} className="space-y-3">
            <Input label="Title" name="title" placeholder="Q4 pulse check" />
            <Textarea label="Description (optional)" name="description" rows={2} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Select label="Type" name="kind" options={[{ value: "pulse", label: "Pulse (rating questions)" }, { value: "enps", label: "eNPS" }, { value: "custom", label: "Custom" }]} defaultValue="pulse" />
              <Select label="Audience" name="audience" options={[{ value: "all", label: "Everyone" }, { value: "departments", label: "Selected departments" }]} defaultValue="all" />
              <Input label="Opens" name="opensOn" type="date" defaultValue={today} />
              <Input label="Closes" name="closesOn" type="date" defaultValue={addDaysYmd(today, 14)} />
            </div>
            {depts.length > 0 && (
              <fieldset className="rounded-xl border border-line px-3 py-2">
                <legend className="px-1 text-xs font-medium text-ink-soft">Departments (when audience is selected departments)</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {depts.map((d) => (
                    <label key={d.id} className="flex items-center gap-1.5 text-sm">
                      <input type="checkbox" name="departmentIds" value={d.id} className="size-4 accent-ink" /> {d.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="anonymous" defaultChecked className="mt-1 size-4 accent-ink" />
              <span>Anonymous — answers are never linked to a name, and results show only for three or more responses.</span>
            </label>
            <Textarea
              label="Questions (one per line)"
              name="questions"
              rows={6}
              placeholder={"Leave blank for the standard pulse / eNPS questions.\nrating: My workload is manageable.\nenps: How likely are you to recommend us?\nchoice: Preferred work mode | Office | Hybrid | Remote\ntext: Anything else?"}
            />
            <p className="text-xs text-ink-mute">Prefix with rating:, enps:, choice: (Question | option | option) or text:. No prefix means a 1–5 rating.</p>
            <div className="flex flex-wrap gap-2">
              <button name="intent" value="draft" className={`${btn} border border-ink/20 hover:border-ink`}>Save draft</button>
              <button name="intent" value="publish" className={`${btn} bg-ink text-paper hover:bg-ink/85`}>Publish &amp; notify</button>
            </div>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
