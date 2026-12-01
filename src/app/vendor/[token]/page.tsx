import type { Metadata } from "next";
import { Badge, StatusBadge } from "@/components/app/ui";
import { Logo } from "@/components/logo";
import { formatDate, formatMoney } from "@/lib/format";
import { fmtQty } from "@/lib/inventory";
import { clientIp } from "@/lib/throttle";
import { portalOrders, resolvePortal } from "@/lib/vendor-portal";
import { AcknowledgeForm, DeliveryForm, ShipForm } from "./forms";

export const metadata: Metadata = { title: "Supplier portal" };

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-[20px] border border-line bg-card p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 text-ink-soft">{children}</p>
    </div>
  );
}

async function PortalBody({ params }: { params: PageProps<"/vendor/[token]">["params"] }) {
  const { token } = await params;
  const { portal, limited } = await resolvePortal(token, await clientIp());
  if (limited) return <Notice title="Too many attempts">Please wait a few minutes and try again.</Notice>;
  if (!portal) return <Notice title="This link isn’t valid">It may have been replaced or switched off. Ask your contact for a new supplier portal link.</Notice>;

  const orders = await portalOrders(portal);
  const cur = portal.org.currency;

  return (
    <>
      <div className="mb-8">
        <p className="font-mono text-xs tracking-widest text-ink-mute uppercase">Supplier portal</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight">{portal.vendor.name}</h1>
        <p className="mt-1 text-ink-soft">Purchase orders from {portal.org.name}. Acknowledge orders, confirm delivery dates and share shipping details.</p>
      </div>

      {orders.length === 0 ? (
        <Notice title="No purchase orders yet">New orders from {portal.org.name} will appear here once they are placed.</Notice>
      ) : (
        <div className="space-y-6">
          {orders.map(({ po, warehouse, address, lines, shipments }) => (
            <article key={po.id} className="rounded-[20px] border border-line bg-card p-5 md:p-7">
              <header className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-xl font-bold">{po.number}</h2>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                    <StatusBadge value={po.status} />
                    {po.vendorAcknowledgedAt && <Badge tone="mint">acknowledged</Badge>}
                    Ordered {formatDate(po.orderDate)}
                  </p>
                </div>
                <dl className="text-sm">
                  <div className="flex gap-3">
                    <dt className="text-ink-soft">Requested delivery</dt>
                    <dd>{po.expectedDate ? formatDate(po.expectedDate) : "—"}</dd>
                  </div>
                  {po.vendorExpectedDate && (
                    <div className="flex gap-3">
                      <dt className="text-ink-soft">Your committed date</dt>
                      <dd className="font-medium">{formatDate(po.vendorExpectedDate)}</dd>
                    </div>
                  )}
                  <div className="flex gap-3">
                    <dt className="text-ink-soft">Deliver to</dt>
                    <dd>{warehouse}</dd>
                  </div>
                </dl>
              </header>
              {address && <p className="mt-1 text-right text-xs whitespace-pre-line text-ink-mute">{address}</p>}

              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-ink font-mono text-[11px] tracking-widest text-ink-mute uppercase">
                      <th className="py-2 pr-3 font-normal">Item</th>
                      <th className="py-2 pr-3 text-right font-normal">Ordered</th>
                      <th className="py-2 pr-3 text-right font-normal">Shipped</th>
                      <th className="py-2 pr-3 text-right font-normal">Unit price</th>
                      <th className="py-2 text-right font-normal">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map(({ line, name, sku, unit }) => (
                      <tr key={line.id} className="border-b border-line">
                        <td className="py-2.5 pr-3">
                          {name}
                          <p className="font-mono text-xs text-ink-mute">{sku}</p>
                        </td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">
                          {fmtQty(line.quantity)} {unit}
                        </td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{fmtQty(line.shippedQty)}</td>
                        <td className="py-2.5 pr-3 text-right tabular-nums">{formatMoney(line.unitCost, cur)}</td>
                        <td className="py-2.5 text-right tabular-nums">{formatMoney(line.amount, cur)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <dl className="mt-4 ml-auto w-full max-w-60 space-y-1 text-sm">
                <div className="flex justify-between">
                  <dt className="text-ink-soft">Subtotal</dt>
                  <dd className="tabular-nums">{formatMoney(po.subtotal, cur)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ink-soft">Tax</dt>
                  <dd className="tabular-nums">{formatMoney(po.taxTotal, cur)}</dd>
                </div>
                <div className="flex justify-between border-t border-ink pt-1 font-semibold">
                  <dt>Total</dt>
                  <dd className="tabular-nums">{formatMoney(po.total, cur)}</dd>
                </div>
              </dl>
              {po.notes && (
                <p className="mt-5 border-t border-line pt-3 text-sm text-ink-soft">
                  <span className="font-medium text-ink">Buyer notes:</span> {po.notes}
                </p>
              )}

              {shipments.length > 0 && (
                <ul className="mt-5 divide-y divide-line/70 border-t border-line text-sm">
                  {shipments.map((s) => (
                    <li key={s.id} className="py-2">
                      <span className="font-medium">Shipped {formatDate(s.shippedOn)}</span>
                      {s.carrier && <span> via {s.carrier}</span>}
                      {s.trackingNo && <span className="font-mono text-xs"> · {s.trackingNo}</span>}
                      {s.note && <p className="text-ink-soft">{s.note}</p>}
                    </li>
                  ))}
                </ul>
              )}

              {po.status === "ordered" ? (
                <div className="mt-6 grid gap-6 border-t border-line pt-5 lg:grid-cols-2">
                  <div className="space-y-5">
                    {!po.vendorAcknowledgedAt && <AcknowledgeForm token={token} poId={po.id} />}
                    <div>
                      <h3 className="mb-2 font-medium">Confirm delivery</h3>
                      <DeliveryForm token={token} poId={po.id} expected={po.expectedDate} current={po.vendorExpectedDate} />
                    </div>
                  </div>
                  <div>
                    <h3 className="mb-2 font-medium">Shipping</h3>
                    <ShipForm token={token} poId={po.id} lines={lines.map(({ line, name, sku, unit }) => ({ id: line.id, name, sku, unit, remaining: Math.max(0, line.quantity - line.shippedQty) }))} />
                  </div>
                </div>
              ) : (
                <p className="mt-5 border-t border-line pt-3 text-sm text-ink-soft">
                  {po.status === "received" ? "This order has been received. Thank you." : "This order was cancelled."}
                </p>
              )}
            </article>
          ))}
        </div>
      )}
    </>
  );
}

export default function VendorPortalPage(props: PageProps<"/vendor/[token]">) {
  return (
    <div className="mx-auto min-h-dvh max-w-4xl px-5 py-8">
      <Logo />
      <div className="py-10">
        <PortalBody params={props.params} />
      </div>
    </div>
  );
}
