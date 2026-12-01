import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { ActionButton } from "@/components/app/forms";
import { CopyLink } from "@/components/app/copy-link";
import { Card, PageHeader } from "@/components/app/ui";
import { db, schema } from "@/db";
import { formatDate, todayYmd } from "@/lib/format";
import { describeUserAgent } from "@/lib/quote-signing";
import { quoteSigningState, signingUrl } from "@/lib/quote-sign";
import { canConvertQuote, canMoveQuote, quoteDisplayStatus, type QuoteStatus } from "@/lib/quotes";
import { canUseModule, planModules, requireWorkspace } from "@/lib/tenancy";
import { appOrigin } from "@/lib/url";
import { PrintButton } from "../../../inventory/_components/print-button";
import { QuoteDocument } from "../../_components/quote-document";
import { QuoteStatusBadge } from "../../_components/quote-status";
import { CRM_TABS } from "../../tabs";
import { convertQuote, deleteQuote, revokeQuoteSignature, sendQuoteForSignature, setQuoteStatus } from "../actions";

export const metadata: Metadata = { title: "Quote" };

const btn = "h-10 px-4";
const primary = "h-10 bg-ink px-5 text-paper hover:bg-ink/85";
const LABEL: Partial<Record<QuoteStatus, string>> = { sent: "Mark sent", accepted: "Mark accepted", declined: "Mark declined", draft: "Revise (back to draft)" };

export default async function QuotePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; invoiced?: string; notice?: string }> }) {
  const ws = await requireWorkspace({ module: "crm" });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const sp = await searchParams;
  const orgId = ws.org.id;
  const [q] = await db.select().from(schema.quotes).where(and(eq(schema.quotes.id, id), eq(schema.quotes.orgId, orgId))).limit(1);
  if (!q) notFound();

  const [lines, company, deal, invoice] = await Promise.all([
    db.select().from(schema.quoteLines).where(and(eq(schema.quoteLines.quoteId, id), eq(schema.quoteLines.orgId, orgId))).orderBy(schema.quoteLines.sortOrder),
    q.companyId ? db.select().from(schema.companies).where(and(eq(schema.companies.id, q.companyId), eq(schema.companies.orgId, orgId))).limit(1).then((r) => r[0]) : undefined,
    q.dealId ? db.select({ id: schema.deals.id, title: schema.deals.title }).from(schema.deals).where(and(eq(schema.deals.id, q.dealId), eq(schema.deals.orgId, orgId))).limit(1).then((r) => r[0]) : undefined,
    q.invoiceId ? db.select({ id: schema.invoices.id, number: schema.invoices.number }).from(schema.invoices).where(and(eq(schema.invoices.id, q.invoiceId), eq(schema.invoices.orgId, orgId))).limit(1).then((r) => r[0]) : undefined,
  ]);

  const cur = ws.org.currency;
  const display = quoteDisplayStatus(q, todayYmd());
  const financeOn = planModules(ws).includes("finance");
  const moves = (["sent", "accepted", "declined", "draft"] as const).filter((s) => canMoveQuote(display, s));
  const signing = await quoteSigningState(orgId, q);
  const activeLink = signing.req && !signing.req.revokedAt && q.status === "sent" ? signing.req : null;
  const canSend = (q.status === "draft" || q.status === "sent") && display !== "expired";
  const sign = signing.signature;
  const origin = await appOrigin();

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title={q.number}
          description={
            <span className="inline-flex flex-wrap items-center gap-2">
              <QuoteStatusBadge status={display} /> {q.customerName}
              {deal && (
                <Link href={`/app/crm/deals/${deal.id}`} className="text-ink-mute underline-offset-2 hover:underline">
                  · Deal: {deal.title}
                </Link>
              )}
            </span>
          }
          tabs={CRM_TABS("quotes")}
          actions={
            <>
              <PrintButton />
              {q.status === "draft" && (
                <Link href={`/app/crm/quotes/${id}/edit`} className="inline-flex h-10 items-center rounded-full border border-ink/20 px-4 text-sm hover:border-ink">
                  Edit
                </Link>
              )}
              {moves.map((s) => (
                <form key={s} action={setQuoteStatus}>
                  <input type="hidden" name="id" value={id} />
                  <input type="hidden" name="status" value={s} />
                  <button className={`inline-flex items-center rounded-full border border-line text-sm font-medium transition hover:border-ink ${s === "sent" || s === "accepted" ? primary : btn}`}>{LABEL[s]}</button>
                </form>
              ))}
              {canConvertQuote(display) && financeOn && (
                <ActionButton action={convertQuote} fields={{ id }} confirm={`Create a draft invoice from ${q.number}?`} className={primary}>
                  Convert to invoice
                </ActionButton>
              )}
              {q.status !== "invoiced" && (
                <ActionButton action={deleteQuote} fields={{ id }} confirm={`Delete ${q.number}?`} className={`${btn} text-signal`}>
                  Delete
                </ActionButton>
              )}
            </>
          }
        />
        {sp.error && (
          <p role="alert" className="mb-5 rounded-xl bg-signal/10 px-4 py-2.5 text-sm text-signal">
            {sp.error}
          </p>
        )}
        {canConvertQuote(display) && !financeOn && (
          <p className="mb-5 rounded-xl bg-butter/60 px-4 py-2.5 text-sm">
            Converting quotes into invoices needs the Finance module, which isn&apos;t active in this workspace.{" "}
            <Link href="/app/settings" className="font-medium underline">
              Enable it in settings
            </Link>{" "}
            or{" "}
            <Link href="/app/billing" className="font-medium underline">
              upgrade your plan
            </Link>
            .
          </p>
        )}
        {display === "expired" && <p className="mb-5 rounded-xl bg-butter/60 px-4 py-2.5 text-sm">This quote passed its validity date. Revise it to draft to extend the date and resend.</p>}
        {invoice && (
          <p className="mb-5 rounded-xl bg-mint/60 px-4 py-2.5 text-sm">
            {sp.invoiced ? "Converted into draft invoice " : "Invoiced as "}
            {canUseModule(ws, "finance") ? (
              <Link href={`/app/finance/invoices/${invoice.id}`} className="font-medium underline">
                {invoice.number}
              </Link>
            ) : (
              <strong>{invoice.number}</strong>
            )}
            .
          </p>
        )}
        {sp.notice === "sent" && <p className="mb-5 rounded-xl bg-mint/60 px-4 py-2.5 text-sm">Signing link emailed to {signing.req?.signerEmail}.</p>}
        {sp.notice === "nomail" && (
          <p className="mb-5 rounded-xl bg-butter/60 px-4 py-2.5 text-sm">The email could not be sent (email may not be configured). Copy the signing link below and share it yourself.</p>
        )}
        {sp.notice === "revoked" && <p className="mb-5 rounded-xl bg-butter/60 px-4 py-2.5 text-sm">Signing link revoked. The customer can no longer open it.</p>}

        <Card title="Customer e-signature" className="mb-6">
          {sign ? (
            <p className="mb-3 text-sm">
              <strong>{sign.decision === "accepted" ? "Accepted and signed" : "Declined"}</strong> by {sign.signerName} ({sign.signerEmail}) on {formatDate(sign.createdAt)}
              {sign.ip ? ` · IP ${sign.ip}` : ""} · {describeUserAgent(sign.userAgent)}. The signature block and audit trail appear below and on the printed quote.
            </p>
          ) : activeLink ? (
            <div className="mb-4 space-y-2">
              <p className="text-sm">
                Awaiting signature from <strong>{activeLink.signerEmail}</strong>
                {activeLink.viewedAt ? ` · opened ${formatDate(activeLink.viewedAt)}` : " · not opened yet"}
                {activeLink.emailSent ? "" : " · email not delivered"}.
              </p>
              <CopyLink url={signingUrl(origin, activeLink.token)} />
              <p className="text-xs text-ink-mute">Anyone with this link can sign for the customer, and it stops working after {formatDate(q.validUntil)}.</p>
            </div>
          ) : (
            <p className="mb-3 text-sm text-ink-soft">
              {signing.req?.revokedAt ? "The previous link was revoked. " : ""}Email the customer a private link to review this quote and accept it with a drawn signature, or decline with a reason.
            </p>
          )}
          {canSend && (
            <form action={sendQuoteForSignature} className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="id" value={id} />
              <label className="block min-w-60 flex-1">
                <span className="mb-1 block text-xs font-medium text-ink-soft">Send to</span>
                <input name="email" type="email" required defaultValue={q.customerEmail ?? ""} placeholder="customer@example.com" className="h-10 w-full rounded-xl border border-line bg-paper/60 px-3 text-sm outline-none focus:border-ink" />
              </label>
              <label className="block min-w-60 flex-[2]">
                <span className="mb-1 block text-xs font-medium text-ink-soft">Message (optional)</span>
                <input name="message" maxLength={500} className="h-10 w-full rounded-xl border border-line bg-paper/60 px-3 text-sm outline-none focus:border-ink" />
              </label>
              <button className="inline-flex h-10 items-center rounded-full bg-ink px-5 text-sm font-medium text-paper hover:bg-ink/85">{activeLink ? "Resend with a new link" : "Send for signature"}</button>
            </form>
          )}
          {activeLink && (
            <div className="mt-3">
              <ActionButton action={revokeQuoteSignature} fields={{ id }} confirm="Revoke the signing link? The customer will no longer be able to open it." className="text-signal">
                Revoke link
              </ActionButton>
            </div>
          )}
        </Card>
      </div>

      <QuoteDocument
        org={{ name: ws.org.name, gstin: ws.org.gstin, address: ws.org.address, state: ws.org.state, currency: cur, country: ws.org.country }}
        quote={q}
        lines={lines}
        company={company}
        signed={signing.signature ? { signature: signing.signature, request: signing.signedRequest } : undefined}
      />
    </>
  );
}
