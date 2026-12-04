import { pensionReportCsv } from "@/lib/payroll-pension-report";
import { isPensionScheme } from "@/lib/payroll-pension-ae";
import { loadPensionReport } from "@/lib/payroll-pension-data";
import { PERIOD_RE } from "@/lib/payroll-data";
import { canUseModule, getWorkspace, type ActiveWorkspace } from "@/lib/tenancy";

/** GET /api/payroll/pension-report?period=YYYY-MM[&scheme=adpf] — monthly pension contributions as CSV (UAE). */
export async function GET(req: Request) {
  const ws = await getWorkspace();
  if (!ws?.org || !ws.role || !ws.access || ws.access.state === "locked") return new Response("Unauthorized", { status: 401 });
  if (!canUseModule(ws as ActiveWorkspace, "payroll")) return new Response("Forbidden", { status: 403 });
  if (ws.org.country !== "AE") return new Response("The pension report is only available for UAE workspaces.", { status: 400 });

  const url = new URL(req.url);
  const period = url.searchParams.get("period") ?? "";
  if (!PERIOD_RE.test(period)) return new Response("Choose a valid period (YYYY-MM).", { status: 400 });
  const data = await loadPensionReport(ws.org.id, period);
  if (!data) return new Response("No payroll run for this period.", { status: 404 });

  const rawScheme = url.searchParams.get("scheme");
  const scheme = isPensionScheme(rawScheme) ? rawScheme : null;
  const schemes = data.report.schemes.filter((s) => !scheme || s.scheme === scheme);
  if (!schemes.length) return new Response("No pension contributions for this period.", { status: 422, headers: { "content-type": "text/plain; charset=utf-8" } });

  return new Response(pensionReportCsv(period, schemes), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="pension-${scheme ?? "all"}-${period}.csv"` },
  });
}
