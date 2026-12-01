import "server-only";
import { db, schema } from "@/db";
import { logActivity, type Ctx } from "@/lib/activity";
import { addDaysYmd } from "@/lib/format";
import { cycleOf, cycleRange } from "@/lib/performance";
import { mondayOf, weekDates } from "@/lib/shifts";
import { ENPS_TEMPLATE, PULSE_TEMPLATE, type QuestionDraft } from "@/lib/surveys";

type Shift = typeof schema.shifts.$inferSelect;

export type HrmSeedContext = {
  ctx: Ctx;
  today: string;
  isAE: boolean;
  currency: string;
  /** Employee id by seed key (ceo, eng, sales, …). */
  ids: Map<string, number>;
  /** Seed key → department id (null for the founder). */
  deptOf: (key: string) => number | null;
  /** Keys of people who still work here (not exited). */
  activeKeys: string[];
  shiftFor: (key: string) => Shift;
  night: Shift;
  hash: (employeeId: number, salt: string) => number;
};

/** Rosters, surveys, OKRs and a sample review — the demo data for the HRM completion features. */
export async function seedHrmExtras(s: HrmSeedContext) {
  await seedRoster(s);
  await seedSurveys(s);
  await seedOkrs(s);
}

/* ───── Rosters ───── */

async function seedRoster(s: HrmSeedContext) {
  const { ctx, today, ids, activeKeys } = s;
  const monday = mondayOf(today);
  type Row = typeof schema.shiftAssignments.$inferInsert;
  const rows: Row[] = [];
  const add = (key: string, date: string, shiftId: number | null, published: boolean) => rows.push({ orgId: ctx.orgId, employeeId: ids.get(key)!, date, shiftId, published });

  // This week and next: everyone on their default shift Mon–Fri, with a night rotation for one engineer next week.
  for (const [w, wk] of [monday, addDaysYmd(monday, 7)].entries()) {
    weekDates(wk).slice(0, 5).forEach((date, i) => {
      for (const key of activeKeys) {
        if (w === 1 && key === "sneha") add(key, date, i < 4 ? s.night.id : null, true);
        else if (w === 1 && key === "arjun" && i < 2) add(key, date, s.shiftFor("sandeep").id, true);
        else add(key, date, s.shiftFor(key).id, true);
      }
    });
  }
  // The week after is still a draft.
  weekDates(addDaysYmd(monday, 14)).slice(0, 5).forEach((date) => {
    for (const key of ["ops", "sandeep", "sneha", "arjun"]) add(key, date, key === "ops" ? s.shiftFor("ops").id : s.shiftFor("sandeep").id, false);
  });
  for (let i = 0; i < rows.length; i += 80) await db.insert(schema.shiftAssignments).values(rows.slice(i, i + 80)).onConflictDoNothing();
}

/* ───── Surveys ───── */

const ENPS_SCORES = [10, 9, 8, 9, 7, 10, 6, 8, 9, 5, 8, 10, 3, 9];
const COMMENTS = [
  "Great team and genuinely supportive managers.",
  "I'd like clearer career paths and more frequent feedback.",
  "Flexible hours make a big difference to me.",
  "Workload spikes at month-end are hard to manage.",
  "Good learning opportunities, but tooling could be better.",
  "Leadership communicates openly about where the company is heading.",
];

async function insertQuestions(orgId: number, surveyId: number, qs: QuestionDraft[]) {
  return db
    .insert(schema.surveyQuestions)
    .values(qs.map((q, i) => ({ orgId, surveyId, position: i, type: q.type, text: q.text, options: JSON.stringify(q.options), required: q.required })))
    .returning();
}

async function seedSurveys(s: HrmSeedContext) {
  const { ctx, today, ids } = s;
  const orgId = ctx.orgId;
  const respond = async (surveyId: number, anonymous: boolean, questions: Awaited<ReturnType<typeof insertQuestions>>, keys: string[], on: string) => {
    for (const key of keys) {
      const empId = ids.get(key)!;
      const r = s.hash(empId, `survey-${surveyId}`);
      await db.insert(schema.surveyParticipation).values({ orgId, surveyId, employeeId: empId });
      const [resp] = await db
        .insert(schema.surveyResponses)
        .values({ orgId, surveyId, employeeId: anonymous ? null : empId, departmentId: s.deptOf(key), submittedOn: on })
        .returning({ id: schema.surveyResponses.id });
      const answers = questions.flatMap((q): (typeof schema.surveyAnswers.$inferInsert)[] => {
        if (q.type === "enps") return [{ orgId, responseId: resp.id, questionId: q.id, valueNum: ENPS_SCORES[r % ENPS_SCORES.length], valueText: null }];
        if (q.type === "rating") return [{ orgId, responseId: resp.id, questionId: q.id, valueNum: 3 + ((r + q.position) % 3), valueText: null }];
        if (q.type === "choice") {
          const options = JSON.parse(q.options) as string[];
          return [{ orgId, responseId: resp.id, questionId: q.id, valueNum: null, valueText: options[r % options.length] }];
        }
        return r % 10 < 7 ? [{ orgId, responseId: resp.id, questionId: q.id, valueNum: null, valueText: COMMENTS[r % COMMENTS.length] }] : [];
      });
      if (answers.length) await db.insert(schema.surveyAnswers).values(answers);
    }
  };

  // 1. A closed, anonymous eNPS survey with most of the company answering.
  const [closed] = await db
    .insert(schema.surveys)
    .values({
      orgId,
      title: "Employee eNPS — last quarter",
      description: "A short anonymous check on how likely you are to recommend us as a place to work.",
      kind: "enps",
      anonymous: true,
      audience: "all",
      status: "closed",
      opensOn: addDaysYmd(today, -40),
      closesOn: addDaysYmd(today, -26),
      notifiedAt: new Date(`${addDaysYmd(today, -40)}T04:00:00Z`),
      createdBy: ctx.userId,
    })
    .returning({ id: schema.surveys.id });
  const closedQs = await insertQuestions(orgId, closed.id, [
    ENPS_TEMPLATE[0],
    { type: "rating", text: "I can see myself still working here in 12 months.", options: [], required: true },
    { type: "choice", text: "How do you prefer to work?", options: ["Office", "Hybrid", "Remote"], required: true },
    ENPS_TEMPLATE[1],
  ]);
  const respondents = s.activeKeys.filter((k) => k !== "intern" && k !== "tanvi");
  await respond(closed.id, true, closedQs, respondents, addDaysYmd(today, -30));

  // 2. An open pulse check with too few responses to show results yet.
  const [open] = await db
    .insert(schema.surveys)
    .values({
      orgId,
      title: "Monthly pulse check",
      description: "Five quick questions — takes two minutes.",
      kind: "pulse",
      anonymous: true,
      audience: "all",
      status: "open",
      opensOn: addDaysYmd(today, -2),
      closesOn: addDaysYmd(today, 12),
      notifiedAt: new Date(`${addDaysYmd(today, -2)}T04:00:00Z`),
      createdBy: ctx.userId,
    })
    .returning({ id: schema.surveys.id });
  const openQs = await insertQuestions(orgId, open.id, PULSE_TEMPLATE);
  await respond(open.id, true, openQs, ["arjun", "divya"], addDaysYmd(today, -1));

  // 3. A draft aimed at two departments.
  const deptIds = [s.deptOf("arjun"), s.deptOf("divya")].filter((d): d is number => d !== null);
  const [draft] = await db
    .insert(schema.surveys)
    .values({ orgId, title: "Manager feedback (draft)", kind: "custom", anonymous: false, audience: "departments", departmentIds: JSON.stringify(deptIds), status: "draft", opensOn: addDaysYmd(today, 7), closesOn: addDaysYmd(today, 21), createdBy: ctx.userId })
    .returning({ id: schema.surveys.id });
  await insertQuestions(orgId, draft.id, [
    { type: "rating", text: "My manager listens to my ideas.", options: [], required: true },
    { type: "rating", text: "My manager helps me grow.", options: [], required: true },
    { type: "text", text: "What should your manager do more of?", options: [], required: false },
  ]);
  await logActivity(ctx, { module: "hrm", entityType: "survey", action: "seeded", summary: "Loaded sample surveys (closed eNPS, open pulse, draft)" });
}

/* ───── Goals / OKRs ───── */

async function seedOkrs(s: HrmSeedContext) {
  const { ctx, today, ids, currency, isAE } = s;
  const orgId = ctx.orgId;
  const cycle = cycleOf(today);
  const due = cycleRange(cycle)?.end ?? addDaysYmd(today, 90);
  const emp = (k: string) => ids.get(k)!;
  const at = (daysAgo: number) => new Date(`${addDaysYmd(today, -daysAgo)}T09:30:00Z`);

  const objective = async (v: { title: string; level: "company" | "department" | "individual"; owner?: string; dept?: string; parent?: number; description?: string }) => {
    const [o] = await db
      .insert(schema.objectives)
      .values({ orgId, title: v.title, description: v.description ?? null, level: v.level, ownerEmployeeId: v.owner ? emp(v.owner) : null, departmentId: v.dept ? s.deptOf(v.dept) : null, parentId: v.parent ?? null, cycle, dueDate: due })
      .returning({ id: schema.objectives.id });
    return o.id;
  };
  type Kr = { title: string; unit: string; start: number; target: number; current: number; owner: string; status: "on_track" | "at_risk" | "off_track"; notes?: [number, number, string][] };
  const keyResults = async (objectiveId: number, list: Kr[]) => {
    for (const k of list) {
      const [row] = await db
        .insert(schema.keyResults)
        .values({ orgId, objectiveId, title: k.title, unit: k.unit, startValue: k.start, targetValue: k.target, currentValue: k.current, ownerEmployeeId: emp(k.owner), dueDate: due, status: k.status })
        .returning({ id: schema.keyResults.id });
      // Check-in history: [days ago, value, note], then the current state.
      for (const [ago, value, note] of k.notes ?? []) {
        await db.insert(schema.keyResultCheckins).values({ orgId, keyResultId: row.id, value, status: "on_track", note, authorUserId: ctx.userId, createdAt: at(ago) });
      }
      await db.insert(schema.keyResultCheckins).values({ orgId, keyResultId: row.id, value: k.current, status: k.status, note: k.status === "on_track" ? "Tracking to plan." : k.status === "at_risk" ? "Slipping — needs attention this month." : "Behind; plan being revisited.", authorUserId: ctx.userId, createdAt: at(2) });
    }
  };

  const mrr = isAE ? { start: 150_000, target: 300_000, current: 205_000 } : { start: 800_000, target: 1_600_000, current: 1_120_000 };
  const pipeline = isAE ? { target: 1_500_000, current: 930_000 } : { target: 8_000_000, current: 4_960_000 };

  const company = await objective({ title: "Double recurring revenue this half", level: "company", description: "Our top priority: grow MRR while keeping customers happy." });
  await keyResults(company, [
    { title: "Monthly recurring revenue", unit: currency, start: mrr.start, target: mrr.target, current: mrr.current, owner: "sales", status: "on_track", notes: [[30, mrr.start * 1.1, "Two renewals closed early."], [15, mrr.start * 1.2, "New retainer signed."]] },
    { title: "Enterprise customers signed", unit: "customers", start: 0, target: 12, current: 7, owner: "sales", status: "on_track" },
    { title: "Net revenue retention", unit: "%", start: 92, target: 105, current: 97, owner: "fin", status: "at_risk", notes: [[20, 95, "Two downgrades in the month."]] },
  ]);

  const engDept = await objective({ title: "Ship a reliable v2 platform", level: "department", dept: "arjun", owner: "eng", parent: company });
  await keyResults(engDept, [
    { title: "Platform uptime", unit: "%", start: 99.5, target: 99.95, current: 99.82, owner: "eng", status: "on_track" },
    { title: "P1 incidents per month", unit: "incidents", start: 8, target: 2, current: 5, owner: "eng", status: "at_risk", notes: [[25, 7, "Postmortems under way."]] },
    { title: "v2 rolled out to customers", unit: "%", start: 0, target: 100, current: 65, owner: "eng", status: "on_track" },
  ]);

  const salesDept = await objective({ title: "Build a predictable pipeline", level: "department", dept: "divya", owner: "sales", parent: company });
  await keyResults(salesDept, [
    { title: "Qualified pipeline created", unit: currency, start: 0, target: pipeline.target, current: pipeline.current, owner: "sales", status: "on_track" },
    { title: "Win rate", unit: "%", start: 18, target: 28, current: 21, owner: "sales", status: "off_track", notes: [[28, 19, "Pricing objections in mid-market."]] },
  ]);

  const arjun = await objective({ title: "Cut API latency for our biggest customers", level: "individual", owner: "arjun", parent: engDept });
  await keyResults(arjun, [
    { title: "API p95 latency", unit: "ms", start: 900, target: 300, current: 520, owner: "arjun", status: "on_track", notes: [[21, 780, "Caching layer in staging."], [10, 640, "Rolled out to 50% of traffic."]] },
    { title: "Services moved to the new gateway", unit: "services", start: 0, target: 8, current: 5, owner: "arjun", status: "on_track" },
  ]);
  const divya = await objective({ title: "Close five new accounts", level: "individual", owner: "divya", parent: salesDept });
  await keyResults(divya, [
    { title: "Accounts closed", unit: "accounts", start: 0, target: 5, current: 2, owner: "divya", status: "at_risk" },
    { title: "Demos delivered", unit: "demos", start: 0, target: 30, current: 24, owner: "divya", status: "on_track" },
  ]);
  const sneha = await objective({ title: "Raise automated test coverage", level: "individual", owner: "sneha", parent: engDept });
  await keyResults(sneha, [{ title: "Backend test coverage", unit: "%", start: 52, target: 80, current: 66, owner: "sneha", status: "on_track" }]);

  // A review in progress for the same engineer, so the review page shows goals and OKRs together.
  const reviewee = emp("arjun");
  await db.insert(schema.goals).values([
    { orgId, employeeId: reviewee, title: "Ship the billing service rewrite", cycle, dueDate: due, progress: 60, weight: 3, status: "on_track" },
    { orgId, employeeId: reviewee, title: "Mentor two junior engineers", cycle, dueDate: due, progress: 40, weight: 1, status: "on_track" },
  ]);
  await db.insert(schema.performanceReviews).values({
    orgId,
    employeeId: reviewee,
    reviewerId: emp("eng"),
    cycle,
    selfRating: 4,
    selfComments: "Delivered the gateway migration ahead of plan and mentored two newer teammates. I'd like more ownership of architecture decisions next cycle.",
    status: "manager_review",
  });
  await logActivity(ctx, { module: "hrm", entityType: "objective", action: "seeded", summary: `Loaded sample OKRs for ${cycle}` });
}
