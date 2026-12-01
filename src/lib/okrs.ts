/** Pure OKR helpers (no server-only imports) so they can be unit-tested. Dates are "YYYY-MM-DD". */

export type KrStatus = "on_track" | "at_risk" | "off_track";
export type ObjectiveLevel = "company" | "department" | "individual";

export const LEVEL_RANK: Record<ObjectiveLevel, number> = { company: 0, department: 1, individual: 2 };

const clamp = (n: number) => Math.min(100, Math.max(0, n));

/** Progress 0–100 from start → target (works for decreasing targets, e.g. churn 8% → 4%). */
export function krProgress(start: number, target: number, current: number) {
  if (![start, target, current].every(Number.isFinite)) return 0;
  if (target === start) return current >= target ? 100 : 0;
  return Math.round(clamp(((current - start) / (target - start)) * 100));
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** An objective's progress: average of its key results; with none, the average of the objectives aligned beneath it. */
export function objectiveProgress(krProgresses: readonly number[], childProgresses: readonly number[] = []) {
  const m = mean(krProgresses) ?? mean(childProgresses);
  return m === null ? 0 : Math.round(m);
}

/** Worst key-result status wins; null when there are no key results. */
export function objectiveStatus(statuses: readonly KrStatus[]): KrStatus | null {
  if (!statuses.length) return null;
  if (statuses.includes("off_track")) return "off_track";
  if (statuses.includes("at_risk")) return "at_risk";
  return "on_track";
}

const dayMs = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);

/** Suggested check-in status from progress against the linear expectation between a start and due date. */
export function suggestKrStatus(progress: number, dueDate: string | null, startDate: string, today: string): KrStatus {
  if (progress >= 100) return "on_track";
  if (!dueDate) return "on_track";
  if (today > dueDate) return "off_track";
  const span = dayMs(dueDate) - dayMs(startDate);
  if (span <= 0) return "on_track";
  const expected = Math.min(100, Math.max(0, ((dayMs(today) - dayMs(startDate)) / span) * 100));
  const gap = expected - progress;
  return gap <= 15 ? "on_track" : gap <= 35 ? "at_risk" : "off_track";
}

export type TreeNode<T> = T & { children: TreeNode<T>[] };

/** Forest from parentId links. Missing or cyclic parents become roots so nothing disappears. */
export function buildObjectiveTree<T extends { id: number; parentId: number | null }>(rows: readonly T[]): TreeNode<T>[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const hasCycle = (r: T) => {
    const seen = new Set<number>([r.id]);
    for (let p = r.parentId; p !== null && p !== undefined; p = byId.get(p)?.parentId ?? null) {
      if (seen.has(p)) return true;
      seen.add(p);
    }
    return false;
  };
  const nodes = new Map<number, TreeNode<T>>(rows.map((r) => [r.id, { ...r, children: [] }]));
  const roots: TreeNode<T>[] = [];
  for (const r of rows) {
    const node = nodes.get(r.id)!;
    const parent = r.parentId !== null ? nodes.get(r.parentId) : undefined;
    if (parent && !hasCycle(r)) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

/** A parent must sit at a higher level and must not be the objective itself or one of its descendants. */
export function validParent(
  objectives: readonly { id: number; parentId: number | null; level: ObjectiveLevel }[],
  childId: number | null,
  childLevel: ObjectiveLevel,
  parentId: number,
): boolean {
  const parent = objectives.find((o) => o.id === parentId);
  if (!parent || LEVEL_RANK[parent.level] >= LEVEL_RANK[childLevel]) return false;
  if (childId === null) return true;
  const byId = new Map(objectives.map((o) => [o.id, o]));
  for (let cur: number | null = parentId, i = 0; cur !== null && i <= objectives.length; i++) {
    if (cur === childId) return false;
    cur = byId.get(cur)?.parentId ?? null;
  }
  return true;
}

/** "12.5" → "12.5", "1200000" → "1,200,000"; trims float noise. */
export function formatMetric(n: number) {
  if (!Number.isFinite(n)) return "—";
  const rounded = Math.round(n * 100) / 100;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
