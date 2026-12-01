import { ActionButton, ActionForm, Input, Select, SubmitButton } from "@/components/app/forms";
import { Badge, StatusBadge, type Tone } from "@/components/app/ui";
import { formatDate } from "@/lib/format";
import { formatMetric, suggestKrStatus } from "@/lib/okrs";
import type { KrView, ObjectiveNode, ObjectiveView } from "@/lib/okrs-data";
import { addKeyResult, checkInKeyResult, deleteKeyResult, deleteObjective } from "../actions";

export type Viewer = { isHr: boolean; meId: number | null; today: string; people: { value: number; label: string }[] };

const LEVEL_TONE: Record<string, Tone> = { company: "ink", department: "lilac", individual: "sky" };
const STATUSES = ["on_track", "at_risk", "off_track"] as const;

export function Bar({ value }: { value: number }) {
  return (
    <div className="flex items-center gap-2">
      <span className="h-2 flex-1 rounded-full bg-paper-2">
        <span className="block h-2 rounded-full bg-ink" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
      </span>
      <span className="w-10 text-right font-mono text-xs">{value}%</span>
    </div>
  );
}

const canEditObjective = (o: { ownerEmployeeId: number | null }, v: Viewer) => v.isHr || (v.meId !== null && o.ownerEmployeeId === v.meId);
const canCheckIn = (kr: KrView, o: { ownerEmployeeId: number | null }, v: Viewer) => v.isHr || (v.meId !== null && (kr.ownerEmployeeId === v.meId || o.ownerEmployeeId === v.meId));

export function KeyResultRow({ kr, objective, viewer }: { kr: KrView; objective: ObjectiveView; viewer: Viewer }) {
  const allowed = canCheckIn(kr, objective, viewer);
  const suggested = suggestKrStatus(kr.progress, kr.dueDate, kr.createdAt.toISOString().slice(0, 10), viewer.today);
  return (
    <li className="rounded-xl border border-line px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{kr.title}</p>
          <p className="text-xs text-ink-mute">
            {formatMetric(kr.startValue)} → {formatMetric(kr.targetValue)}
            {kr.unit ? ` ${kr.unit}` : ""} · now <strong className="text-ink">{formatMetric(kr.currentValue)}</strong>
            {kr.ownerName ? ` · ${kr.ownerName}` : ""}
            {kr.dueDate ? ` · due ${formatDate(kr.dueDate)}` : ""}
          </p>
        </div>
        <StatusBadge value={kr.progress >= 100 ? "done" : kr.status} />
      </div>
      <div className="mt-2">
        <Bar value={kr.progress} />
      </div>
      {(allowed || kr.checkins.length > 0) && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-xs font-medium text-ink-soft hover:text-ink">{allowed ? "Check in" : "History"}</summary>
          <div className="mt-3 space-y-3">
            {allowed && (
              <ActionForm action={checkInKeyResult} resetOnSuccess={false} className="grid gap-2 sm:grid-cols-[8rem_9rem_1fr_auto] sm:items-end">
                <input type="hidden" name="id" value={kr.id} />
                <Input label={`Current${kr.unit ? ` (${kr.unit})` : ""}`} name="value" type="number" step="any" defaultValue={kr.currentValue} />
                <Select label="Status" name="status" options={[...STATUSES]} defaultValue={kr.progress >= 100 ? kr.status : suggested} />
                <Input label="Note" name="note" placeholder="What changed? Blockers?" maxLength={500} />
                <SubmitButton className="h-10">Save</SubmitButton>
              </ActionForm>
            )}
            {kr.checkins.length > 0 && (
              <ul className="space-y-1 text-xs text-ink-soft">
                {kr.checkins.map((c) => (
                  <li key={c.id}>
                    <span className="font-mono text-ink-mute">{formatDate(c.createdAt)}</span> · {formatMetric(c.value)}
                    {kr.unit ? ` ${kr.unit}` : ""} · {c.status.replace("_", " ")}
                    {c.note ? ` — ${c.note}` : ""}
                  </li>
                ))}
              </ul>
            )}
            {canEditObjective(objective, viewer) && (
              <ActionButton action={deleteKeyResult} fields={{ id: kr.id }} confirm={`Delete key result "${kr.title}"?`}>
                Delete key result
              </ActionButton>
            )}
          </div>
        </details>
      )}
    </li>
  );
}

export function AddKeyResultForm({ objective, viewer }: { objective: ObjectiveView; viewer: Viewer }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-xs font-medium text-ink-soft hover:text-ink">+ Add key result</summary>
      <ActionForm action={addKeyResult} className="mt-3 grid gap-2 sm:grid-cols-3">
        <input type="hidden" name="objectiveId" value={objective.id} />
        <Input label="Key result" name="title" placeholder="Increase NPS from 30 to 45" className="sm:col-span-3" />
        <Input label="Start" name="startValue" type="number" step="any" defaultValue={0} />
        <Input label="Target" name="targetValue" type="number" step="any" defaultValue={100} />
        <Input label="Unit" name="unit" placeholder="%, leads, AED…" maxLength={20} />
        {viewer.isHr && <Select label="Owner" name="ownerEmployeeId" placeholder="Objective owner" options={viewer.people} />}
        <Input label="Due" name="dueDate" type="date" defaultValue={objective.dueDate ?? ""} />
        <div className="self-end">
          <SubmitButton>Add</SubmitButton>
        </div>
      </ActionForm>
    </details>
  );
}

export function ObjectiveCard({ node, viewer, depth = 0 }: { node: ObjectiveNode; viewer: Viewer; depth?: number }) {
  return (
    <div className={depth ? "mt-3 ml-4 border-l-2 border-line pl-4 sm:ml-6" : ""}>
      <article className="rounded-[20px] border border-line bg-card p-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={LEVEL_TONE[node.level] ?? "card"}>{node.level}</Badge>
              {node.status && <StatusBadge value={node.progress >= 100 ? "done" : node.status} />}
              <span className="text-xs text-ink-mute">{node.cycle}</span>
            </div>
            <h3 className="mt-1.5 font-display text-lg font-semibold">{node.title}</h3>
            <p className="text-xs text-ink-mute">
              {node.level === "department" && node.departmentName ? `${node.departmentName} · ` : ""}
              {node.ownerName ? `Owner ${node.ownerName}` : node.level === "company" ? "Company-wide" : "No owner"}
              {node.dueDate ? ` · due ${formatDate(node.dueDate)}` : ""}
            </p>
            {node.description && <p className="mt-1 text-sm text-ink-soft">{node.description}</p>}
          </div>
          <div className="w-40 shrink-0">
            <Bar value={node.progress} />
          </div>
        </header>
        {node.krs.length > 0 && (
          <ul className="mt-4 space-y-2">
            {node.krs.map((kr) => (
              <KeyResultRow key={kr.id} kr={kr} objective={node} viewer={viewer} />
            ))}
          </ul>
        )}
        {canEditObjective(node, viewer) && (
          <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
            <AddKeyResultForm objective={node} viewer={viewer} />
            <ActionButton action={deleteObjective} fields={{ id: node.id }} confirm={`Delete "${node.title}" and its key results?`}>
              Delete
            </ActionButton>
          </div>
        )}
      </article>
      {node.children.map((c) => (
        <ObjectiveCard key={c.id} node={c} viewer={viewer} depth={depth + 1} />
      ))}
    </div>
  );
}
