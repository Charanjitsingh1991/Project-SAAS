"use server";

import { refresh } from "next/cache";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import { eliminationTargets, validateElimination, type EliminationLine } from "@/lib/consolidation";
import { deleteElimination, eligibleOrgs, ensureGroup, loadEntity } from "@/lib/consolidation-data";
import type { FormState } from "@/lib/definitions";
import { YMD } from "@/lib/finance-utils";
import { isSupportedCurrency } from "@/lib/fx";
import { toMinor } from "@/lib/money";
import { requireWorkspace } from "@/lib/tenancy";

const ROWS = 6;

/** Save a manual intercompany elimination entry for the selected workspaces, presentation currency and period. */
export async function addEliminationAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance", manage: true });
  const eligible = await eligibleOrgs(ws.user.id);
  const wanted = new Set(fd.getAll("org").map((v) => Number(v)));
  const selected = eligible.filter((o) => wanted.has(o.id));
  if (!selected.length) return { message: "Select at least one workspace you own or administer." };
  const cur = String(fd.get("cur") ?? "").toUpperCase();
  const from = String(fd.get("from") ?? "");
  const to = String(fd.get("to") ?? "");
  const memo = String(fd.get("memo") ?? "").trim();
  if (!isSupportedCurrency(cur)) return { message: "Choose a presentation currency." };
  if (!YMD.test(from) || !YMD.test(to) || from > to) return { message: "Choose a valid period." };
  if (memo.length < 2 || memo.length > 200) return { errors: { memo: ["Describe the elimination (2–200 characters)."] }, message: "Describe the elimination." };

  const lines: EliminationLine[] = [];
  for (let i = 0; i < ROWS; i++) {
    const key = String(fd.get(`key_${i}`) ?? "");
    const debit = toMinor(String(fd.get(`dr_${i}`) ?? ""), cur);
    const credit = toMinor(String(fd.get(`cr_${i}`) ?? ""), cur);
    if (!key && !debit && !credit) continue;
    if (!Number.isFinite(debit) || !Number.isFinite(credit)) return { message: "Amounts must be numbers." };
    lines.push({ key, debit, credit });
  }
  const entities = await Promise.all(selected.map((o) => loadEntity(o, from, to)));
  const known = new Set(eliminationTargets(entities).map((t) => t.key));
  const err = validateElimination(lines, known);
  if (err) return { errors: { lines: [err] }, message: err };

  const group = await ensureGroup(ws.user.id, selected, cur);
  await db.insert(schema.consolidationEliminations).values({ groupId: group.id, memo, periodFrom: from, periodTo: to, lines: JSON.stringify(lines.filter((l) => l.debit || l.credit)) });
  await logActivity(ctxOf(ws), { module: "finance", entityType: "consolidation", action: "elimination", summary: `Added consolidation elimination: ${memo}` });
  refresh();
  return { ok: true, message: "Elimination saved." };
}

export async function deleteEliminationAction(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "finance", manage: true });
  const id = Number(fd.get("id"));
  if (!Number.isInteger(id) || id <= 0) return { message: "Invalid entry." };
  if (!(await deleteElimination(ws.user.id, id))) return { message: "Elimination not found." };
  refresh();
  return { ok: true, message: "Elimination removed." };
}
