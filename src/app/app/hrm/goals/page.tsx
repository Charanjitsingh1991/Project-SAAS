import type { Metadata } from "next";
import Link from "next/link";
import { and, asc, eq, ne } from "drizzle-orm";
import { ActionForm, Input, Select, SubmitButton, Textarea } from "@/components/app/forms";
import { Card, EmptyState, PageHeader, Stat } from "@/components/app/ui";
import { db, schema } from "@/db";
import { todayYmd } from "@/lib/format";
import { LEVEL_RANK, type ObjectiveLevel } from "@/lib/okrs";
import { loadEmployeeOkrs, loadObjectiveTree, type ObjectiveNode } from "@/lib/okrs-data";
import { cycleOf } from "@/lib/performance";
import { hrmTabs } from "../tabs";
import { requirePerformance } from "../performance/data";
import { ObjectiveCard, type Viewer } from "./_components/okr-parts";
import { createObjective } from "./actions";

export const metadata: Metadata = { title: "Goals & OKRs" };

const LEVELS: ObjectiveLevel[] = ["company", "department", "individual"];

export default async function GoalsPage({ searchParams }: { searchParams: Promise<{ cycle?: string; level?: string }> }) {
  const p = await requirePerformance();
  const { ws } = p;
  const orgId = ws.org.id;
  const today = todayYmd();
  const sp = await searchParams;

  const [cycleRows, depts, people] = await Promise.all([
    db.selectDistinct({ cycle: schema.objectives.cycle }).from(schema.objectives).where(eq(schema.objectives.orgId, orgId)),
    db.select({ id: schema.departments.id, name: schema.departments.name }).from(schema.departments).where(eq(schema.departments.orgId, orgId)).orderBy(asc(schema.departments.name)),
    db.select({ value: schema.employees.id, label: schema.employees.name }).from(schema.employees).where(and(eq(schema.employees.orgId, orgId), ne(schema.employees.status, "exited"))).orderBy(asc(schema.employees.name)),
  ]);
  const current = cycleOf(today);
  const cycles = [...new Set([current, ...cycleRows.map((c) => c.cycle)])].sort().reverse();
  const cycle = cycles.includes(sp.cycle ?? "") ? sp.cycle! : current;
  const level = (LEVELS as string[]).includes(sp.level ?? "") ? (sp.level as ObjectiveLevel) : null;

  let tree: ObjectiveNode[];
  let flat;
  if (p.isHr) {
    ({ tree, flat } = await loadObjectiveTree(orgId, cycle));
  } else {
    // Employees see their own objectives, flat, with company/department context available on the HR view only.
    flat = p.me ? await loadEmployeeOkrs(orgId, p.me.id, cycle) : [];
    tree = flat.map((o) => ({ ...o, children: [] }));
  }
  const shown = level ? filterTree(tree, level) : tree;
  const krs = flat.flatMap((o) => o.krs);
  const avg = flat.length ? Math.round(flat.reduce((a, o) => a + o.progress, 0) / flat.length) : null;
  const count = (s: string) => krs.filter((k) => k.progress < 100 && k.status === s).length;
  const viewer: Viewer = { isHr: p.isHr, meId: p.me?.id ?? null, today, people };
  const parents = flat.filter((o) => o.level !== "individual");
  const qs = (c: string, l: string | null) => `/app/hrm/goals?cycle=${encodeURIComponent(c)}${l ? `&level=${l}` : ""}`;
  const pill = (active: boolean) => `rounded-full border px-3 py-1 text-sm ${active ? "border-ink bg-ink text-paper" : "border-line hover:border-ink"}`;

  return (
    <>
      <PageHeader
        title="Goals & OKRs"
        description="Objectives with measurable key results, aligned company → department → individual. Check in regularly to keep progress honest."
        tabs={p.isHr ? hrmTabs(ws, "goals") : undefined}
        actions={
          <Link href="/app/hrm/performance/me" className="inline-flex h-10 items-center rounded-full border border-ink/20 px-4 text-sm hover:border-ink">
            My goals &amp; reviews
          </Link>
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        {cycles.map((c) => (
          <Link key={c} href={qs(c, level)} className={pill(c === cycle)}>
            {c}
          </Link>
        ))}
        {p.isHr && (
          <span className="ml-auto flex flex-wrap gap-2">
            <Link href={qs(cycle, null)} className={pill(!level)}>All levels</Link>
            {LEVELS.map((l) => (
              <Link key={l} href={qs(cycle, l)} className={`${pill(level === l)} capitalize`}>
                {l}
              </Link>
            ))}
          </span>
        )}
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Objectives" value={flat.length} hint={`${krs.length} key results`} tone="sky" />
        <Stat label="Avg progress" value={avg === null ? "—" : `${avg}%`} tone="mint" />
        <Stat label="At risk" value={count("at_risk")} tone={count("at_risk") ? "butter" : "card"} />
        <Stat label="Off track" value={count("off_track")} tone={count("off_track") ? "rose" : "card"} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.8fr_1fr]">
        <div className="space-y-4">
          {shown.length === 0 ? (
            <Card>
              <EmptyState title={`No objectives in ${cycle}`}>{p.isHr ? "Create the first one on the right." : "Add an individual objective on the right, or ask your manager."}</EmptyState>
            </Card>
          ) : (
            shown.map((n) => <ObjectiveCard key={n.id} node={n} viewer={viewer} />)
          )}
        </div>

        <Card title="New objective" className="h-fit">
          <ActionForm action={createObjective} className="space-y-3">
            <Input label="Objective" name="title" placeholder="Delight our customers" />
            <Textarea label="Description (optional)" name="description" rows={2} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Select label="Level" name="level" options={p.isHr ? LEVELS : ["individual"]} defaultValue={p.isHr ? "department" : "individual"} />
              <Input label="Cycle" name="cycle" defaultValue={cycle} placeholder="2026-H2" />
              {p.isHr && <Select label="Department (department level)" name="departmentId" placeholder="—" options={depts.map((d) => ({ value: d.id, label: d.name }))} />}
              {p.isHr && <Select label="Owner (individual level)" name="ownerEmployeeId" placeholder="—" options={people} />}
              <Select
                label="Aligns to"
                name="parentId"
                placeholder="— Top level —"
                options={parents.filter((o) => LEVEL_RANK[o.level] < 2).map((o) => ({ value: o.id, label: `${o.title} (${o.level})` }))}
                className="sm:col-span-2 [&_select]:normal-case"
              />
              <Input label="Due" name="dueDate" type="date" />
            </div>
            <SubmitButton>Add objective</SubmitButton>
          </ActionForm>
          {!p.isHr && !p.me && <p className="mt-3 text-xs text-ink-mute">Your login isn&apos;t linked to an employee record yet.</p>}
        </Card>
      </div>
    </>
  );
}

/** Keep nodes of the level plus the ancestors needed to reach them (so alignment stays visible). */
function filterTree(nodes: ObjectiveNode[], level: ObjectiveLevel): ObjectiveNode[] {
  return nodes.flatMap((n) => {
    const children = filterTree(n.children, level);
    return n.level === level || children.length ? [{ ...n, children }] : [];
  });
}
