import type { schema } from "@/db";
import { packOf } from "@/lib/countries";
import { formatDate, formatMoney } from "@/lib/format";
import { amountInWords } from "@/lib/money";
import { describeUserAgent, SIGNATURE_H, SIGNATURE_W } from "@/lib/quote-signing";
import { quoteTaxLines } from "@/lib/quotes";

type Quote = typeof schema.quotes.$inferSelect;
type Line = typeof schema.quoteLines.$inferSelect;
type Signature = typeof schema.quoteSignatures.$inferSelect;
type SigningRequest = typeof schema.quoteSignatureRequests.$inferSelect;

export type QuoteDocOrg = { name: string; gstin: string | null; address: string | null; state: string | null; currency: string; country: "IN" | "AE" };

const stamp = (d: Date) =>
  `${d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: process.env.APP_TIMEZONE || "Asia/Kolkata" })} (${process.env.APP_TIMEZONE || "Asia/Kolkata"})`;

/** The printable quotation, shared by the workspace quote page and the customer's public signing page. */
export function QuoteDocument({
  org,
  quote: q,
  lines,
  company,
  signed,
}: {
  org: QuoteDocOrg;
  quote: Quote;
  lines: Line[];
  company?: { gstin: string | null; billingAddress: string | null } | null;
  signed?: { signature: Signature; request: SigningRequest | undefined };
}) {
  const pack = packOf(org);
  const cur = org.currency;
  const taxLines = quoteTaxLines(pack, lines, q.placeOfSupply, org.state);
  const hasDiscount = lines.some((l) => l.discountPercent > 0);

  return (
    <article className="rounded-[20px] border border-line bg-card p-6 md:p-10 print:border-0 print:p-0">
      <header className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <p className="font-mono text-[11px] tracking-widest text-ink-mute uppercase">Quotation</p>
          <h2 className="font-display text-3xl font-bold">{q.number}</h2>
        </div>
        <dl className="text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-ink-soft">Date</dt>
            <dd>{formatDate(q.issueDate)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-ink-soft">Valid until</dt>
            <dd>{formatDate(q.validUntil)}</dd>
          </div>
          {q.placeOfSupply && (
            <div className="flex justify-between gap-4">
              <dt className="text-ink-soft">Place of supply</dt>
              <dd>{q.placeOfSupply}</dd>
            </div>
          )}
        </dl>
      </header>

      <div className="mt-8 grid gap-6 sm:grid-cols-2">
        <div>
          <p className="font-mono text-[11px] tracking-widest text-ink-mute uppercase">From</p>
          <p className="font-medium">{org.name}</p>
          {org.gstin && (
            <p className="font-mono text-xs">
              {pack.tax.idLabel} {org.gstin}
            </p>
          )}
          {org.address && <p className="whitespace-pre-line text-sm text-ink-soft">{org.address}</p>}
        </div>
        <div>
          <p className="font-mono text-[11px] tracking-widest text-ink-mute uppercase">Quote for</p>
          <p className="font-medium">{q.customerName}</p>
          {company?.gstin && (
            <p className="font-mono text-xs">
              {pack.tax.idLabel} {company.gstin}
            </p>
          )}
          {company?.billingAddress && <p className="whitespace-pre-line text-sm text-ink-soft">{company.billingAddress}</p>}
          {q.customerEmail && <p className="text-sm text-ink-soft">{q.customerEmail}</p>}
        </div>
      </div>

      <div className="mt-8 overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-ink text-left font-mono text-[11px] tracking-widest text-ink-mute uppercase">
              <th className="py-2 pr-3 font-normal">#</th>
              <th className="py-2 pr-3 font-normal">Item</th>
              <th className="py-2 pr-3 text-right font-normal">Qty</th>
              <th className="py-2 pr-3 text-right font-normal">Unit price</th>
              {hasDiscount && <th className="py-2 pr-3 text-right font-normal">Disc.</th>}
              <th className="py-2 pr-3 text-right font-normal">{pack.tax.name}</th>
              <th className="py-2 text-right font-normal">Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.id} className="border-b border-line">
                <td className="py-2.5 pr-3 text-ink-mute">{i + 1}</td>
                <td className="py-2.5 pr-3">{l.description}</td>
                <td className="py-2.5 pr-3 text-right tabular-nums">{l.quantity}</td>
                <td className="py-2.5 pr-3 text-right tabular-nums">{formatMoney(l.unitPrice, cur)}</td>
                {hasDiscount && <td className="py-2.5 pr-3 text-right tabular-nums">{l.discountPercent ? `${l.discountPercent}%` : "—"}</td>}
                <td className="py-2.5 pr-3 text-right tabular-nums">
                  {pack.tax.rates.find((r) => r.code === l.taxCode)?.label ?? `${l.taxRate}%`}
                  {l.taxAmount > 0 && <span className="text-ink-mute"> ({formatMoney(l.taxAmount, cur)})</span>}
                </td>
                <td className="py-2.5 text-right tabular-nums">{formatMoney(l.amount, cur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-6 flex flex-wrap items-start justify-between gap-6">
        <p className="max-w-sm text-sm text-ink-soft">
          <span className="font-medium text-ink">Amount in words:</span> {amountInWords(q.total, cur)}
        </p>
        <dl className="min-w-60 space-y-1 text-sm">
          <div className="flex justify-between gap-6">
            <dt className="text-ink-soft">Subtotal</dt>
            <dd className="tabular-nums">{formatMoney(q.subtotal, cur)}</dd>
          </div>
          {taxLines.length ? (
            taxLines.map((t, i) => (
              <div key={i} className="flex justify-between gap-6">
                <dt className="text-ink-soft">{t.label}</dt>
                <dd className="tabular-nums">{formatMoney(t.amount, cur)}</dd>
              </div>
            ))
          ) : (
            <div className="flex justify-between gap-6">
              <dt className="text-ink-soft">{pack.tax.name}</dt>
              <dd className="tabular-nums">{formatMoney(q.taxTotal, cur)}</dd>
            </div>
          )}
          <div className="flex justify-between gap-6 border-t border-ink pt-1 text-base font-semibold">
            <dt>Total</dt>
            <dd className="tabular-nums">{formatMoney(q.total, cur)}</dd>
          </div>
        </dl>
      </div>

      {q.terms && (
        <p className="mt-8 border-t border-line pt-4 text-sm whitespace-pre-line text-ink-soft">
          <span className="font-medium text-ink">Terms:</span> {q.terms}
        </p>
      )}
      <p className="mt-6 text-xs text-ink-mute">This quotation is not a {pack.tax.invoiceTitle.toLowerCase()}. Prices are valid until {formatDate(q.validUntil)}.</p>

      {signed && <SignatureBlock signature={signed.signature} request={signed.request} />}
    </article>
  );
}

/** Customer's drawn signature (when accepted) with the audit trail that makes it verifiable. */
export function SignatureBlock({ signature: s, request }: { signature: Signature; request: SigningRequest | undefined }) {
  const accepted = s.decision === "accepted";
  return (
    <section className="mt-8 break-inside-avoid border-t-2 border-ink pt-5">
      <p className="font-mono text-[11px] tracking-widest text-ink-mute uppercase">{accepted ? "Accepted and signed" : "Declined"}</p>
      <div className="mt-3 grid gap-6 sm:grid-cols-2">
        <div>
          {accepted && s.signaturePath ? (
            <svg viewBox={`0 0 ${SIGNATURE_W} ${SIGNATURE_H}`} role="img" aria-label={`Signature of ${s.signerName}`} className="h-24 w-full max-w-[300px] border-b border-ink">
              <path d={s.signaturePath} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <p className="max-w-[300px] border-b border-ink pb-2 text-sm whitespace-pre-line text-ink-soft">{s.declineReason ? `Reason: ${s.declineReason}` : "No reason given."}</p>
          )}
          <p className="mt-2 font-medium">{s.signerName}</p>
          <p className="text-xs text-ink-soft">
            {s.signerEmail} · {formatDate(s.createdAt)}
          </p>
        </div>
        <div>
          <p className="mb-2 text-xs font-medium text-ink-soft">Audit trail</p>
          <ol className="space-y-1.5 text-xs text-ink-soft">
            {request && <li>Sent for signature to {request.signerEmail} · {stamp(request.createdAt)}</li>}
            {request?.viewedAt && <li>Opened by the customer · {stamp(request.viewedAt)}</li>}
            <li>
              {accepted ? "Accepted" : "Declined"} by {s.signerName}
              {s.consent ? " (consent to e-sign confirmed)" : ""} · {stamp(s.createdAt)}
            </li>
            <li>
              IP {s.ip ?? "unknown"} · {describeUserAgent(s.userAgent)}
            </li>
            <li className="font-mono break-all text-[10px]">Document SHA-256 {s.documentHash}</li>
          </ol>
        </div>
      </div>
    </section>
  );
}
