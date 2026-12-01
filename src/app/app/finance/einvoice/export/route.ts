import { irpForRange } from "@/lib/einvoice-data";
import { IRP_SUPPLY_TYPES, type IrpSupplyType } from "@/lib/einvoice-in";
import { YMD } from "@/lib/finance-utils";
import { canUseModule, getWorkspace, type ActiveWorkspace } from "@/lib/tenancy";

/** Bulk IRP JSON (India) for invoices issued in a date range. Invoices that fail validation are left out and counted in headers. */
export async function GET(req: Request) {
  const ws = await getWorkspace();
  if (!ws?.org || !ws.role || !ws.access || ws.access.state === "locked") return new Response("Unauthorized", { status: 401 });
  if (!canUseModule(ws as ActiveWorkspace, "finance")) return new Response("Forbidden", { status: 403 });
  if (ws.org.country !== "IN") return new Response("Bulk export is available for India (IRP) workspaces. UAE invoices are exported one by one.", { status: 400 });

  const sp = new URL(req.url).searchParams;
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  if (!YMD.test(from) || !YMD.test(to) || from > to) return new Response("Choose a valid date range.", { status: 400 });
  const t = sp.get("type") ?? "B2B";
  const supplyType = (IRP_SUPPLY_TYPES as readonly string[]).includes(t) ? (t as IrpSupplyType) : "B2B";

  const { rows, valid, json } = await irpForRange(ws.org, from, to, supplyType);
  if (!valid.length) return new Response(`None of the ${rows.length} invoice(s) in this range can be exported yet. Fix the issues listed on the E-invoicing page.`, { status: 422 });
  return new Response(json, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="irp-einvoices-${from}_to_${to}.json"`,
      "x-exported": String(valid.length),
      "x-skipped": String(rows.length - valid.length),
      "cache-control": "no-store",
    },
  });
}
