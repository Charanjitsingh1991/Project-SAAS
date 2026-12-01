import { loadAttendanceReport, REPORT_MAX_DAYS } from "@/lib/attendance-report";
import { daysBetween } from "@/lib/format";
import { isValidYmd } from "@/lib/hrm";
import { reportCsvRows, toCsv } from "@/lib/shifts";
import { canUseModule, getWorkspace, type ActiveWorkspace } from "@/lib/tenancy";

/** CSV of the attendance report (late / early-leave / overtime per employee). Session-authenticated; HRM module only. */
export async function GET(req: Request) {
  const ws = await getWorkspace();
  if (!ws?.org || !ws.role || !ws.access || ws.access.state === "locked") return new Response("Unauthorized", { status: 401 });
  if (!canUseModule(ws as ActiveWorkspace, "hrm")) return new Response("Forbidden", { status: 403 });

  const p = new URL(req.url).searchParams;
  const from = p.get("from");
  const to = p.get("to");
  if (!isValidYmd(from) || !isValidYmd(to) || to < from || daysBetween(from, to) > REPORT_MAX_DAYS) return new Response("Invalid date range", { status: 400 });
  const dept = Number(p.get("department"));
  const rows = await loadAttendanceReport(ws.org.id, { from, to, departmentId: Number.isInteger(dept) && dept > 0 ? dept : null });
  return new Response(`\uFEFF${toCsv(reportCsvRows(rows))}`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="attendance-report-${from}_${to}.csv"`, "cache-control": "no-store" },
  });
}
