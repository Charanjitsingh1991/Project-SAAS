import { irpForInvoice, markExported, pintForInvoice } from "@/lib/einvoice-data";
import { IRP_SUPPLY_TYPES, irpBulkJson, type IrpSupplyType } from "@/lib/einvoice-in";
import { canUseModule, getWorkspace, type ActiveWorkspace } from "@/lib/tenancy";

/** Download the e-invoice file of one invoice: IRP JSON (India) or PINT AE XML (UAE). Export only — nothing is submitted. */
export async function GET(req: Request, ctx: RouteContext<"/app/finance/invoices/[id]/einvoice">) {
  const ws = await getWorkspace();
  if (!ws?.org || !ws.role || !ws.access || ws.access.state === "locked") return new Response("Unauthorized", { status: 401 });
  if (!canUseModule(ws as ActiveWorkspace, "finance")) return new Response("Forbidden", { status: 403 });
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id)) return new Response("Not found", { status: 404 });

  const issues = (list: { field: string; message: string }[]) => list.map((e) => `- ${e.message} (${e.field})`).join("\n");
  const download = (body: string, name: string, type: string) =>
    new Response(body, { headers: { "content-type": `${type}; charset=utf-8`, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
  const unprocessable = (list: { field: string; message: string }[]) =>
    new Response(`This invoice can't be exported yet:\n${issues(list)}`, { status: 422, headers: { "content-type": "text/plain; charset=utf-8" } });

  if (ws.org.country === "AE") {
    const res = await pintForInvoice(ws.org, id, { stamp: true });
    if (!res) return new Response("Not found", { status: 404 });
    if (!res.result.xml) return unprocessable(res.result.errors);
    await markExported(ws.org.id, id);
    return download(res.result.xml, `${res.invoice.number.replace(/[^\w.-]+/g, "_")}-pint-ae.xml`, "application/xml");
  }

  const t = new URL(req.url).searchParams.get("type") ?? "B2B";
  const supplyType = (IRP_SUPPLY_TYPES as readonly string[]).includes(t) ? (t as IrpSupplyType) : "B2B";
  const res = await irpForInvoice(ws.org, id, supplyType);
  if (!res) return new Response("Not found", { status: 404 });
  if (!res.result.json) return unprocessable(res.result.errors);
  await markExported(ws.org.id, id);
  return download(irpBulkJson([res.result.json]), `${res.invoice.number.replace(/[^\w.-]+/g, "_")}-irp.json`, "application/json");
}
