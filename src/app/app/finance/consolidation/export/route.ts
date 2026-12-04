import { buildConsolidation, parseConsolidationQuery } from "@/lib/consolidation-data";
import { consolidationCsv, type ConsolidationReport } from "@/lib/consolidation";
import { fiscalYearFor } from "@/lib/countries";
import { todayYmd } from "@/lib/format";
import { minorDigits } from "@/lib/money";
import { canManage } from "@/lib/roles";
import { canUseModule, getWorkspace, type ActiveWorkspace } from "@/lib/tenancy";

/** CSV of a consolidated statement (P&L, balance sheet or trial balance) for the workspaces the user owns or administers. */
export async function GET(req: Request) {
  const ws = await getWorkspace();
  if (!ws?.org || !ws.role || !ws.access || ws.access.state === "locked") return new Response("Unauthorized", { status: 401 });
  if (!canUseModule(ws as ActiveWorkspace, "finance") || !canManage(ws.role)) return new Response("Forbidden", { status: 403 });

  const url = new URL(req.url);
  const report = (["pl", "bs", "tb"] as const).includes(url.searchParams.get("r") as ConsolidationReport) ? (url.searchParams.get("r") as ConsolidationReport) : "pl";
  const today = todayYmd();
  const [fyFrom, fyTo] = fiscalYearFor(today, ws.org.fiscalYearStart);
  const sp: Record<string, string | string[]> = {};
  for (const key of new Set(url.searchParams.keys())) sp[key] = url.searchParams.getAll(key);
  const q = parseConsolidationQuery(sp, { presentation: ws.org.currency, from: fyFrom, to: fyTo, orgIds: [ws.org.id] });
  const view = await buildConsolidation(ws.user.id, q);
  if (!view.result) return new Response(view.selected.length ? `Enter average and closing rates for: ${view.missing.join(", ")}` : "Select at least one workspace you own or administer.", { status: 422 });

  const csv = consolidationCsv(view.result, report, minorDigits(q.presentation));
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="consolidated-${report}-${q.from}_to_${q.to}.csv"`,
      "cache-control": "no-store",
    },
  });
}
