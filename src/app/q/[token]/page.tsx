import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { CheckCircle2, XCircle } from "lucide-react";
import { db, schema } from "@/db";
import { logActivity } from "@/lib/activity";
import { formatDate } from "@/lib/format";
import { loadSigningContext } from "@/lib/quote-sign";
import { QuoteDocument } from "@/app/app/crm/_components/quote-document";
import { PrintQuoteButton, SignPanel } from "../_components/sign-panel";

export const metadata: Metadata = { title: "Review and sign" };

const MESSAGES = {
  revoked: ["This link is no longer active", "The sender revoked this signing link. Please ask for a new one."],
  unavailable: ["This quote is not open for signing", "It has been changed or withdrawn. Please contact the sender for the latest version."],
  expired: ["This quote has expired", "Its validity date has passed. Please ask the sender for a new quote."],
} as const;

export default async function SignQuotePage({ params }: PageProps<"/q/[token]">) {
  const { token } = await params;
  const ctx = await loadSigningContext(token);
  if (!ctx) notFound();
  const { org, quote, req, signature, state } = ctx;

  if (state === "ready" && !req.viewedAt) {
    const claimed = await db
      .update(schema.quoteSignatureRequests)
      .set({ viewedAt: new Date() })
      .where(and(eq(schema.quoteSignatureRequests.id, req.id), isNull(schema.quoteSignatureRequests.viewedAt)))
      .returning({ id: schema.quoteSignatureRequests.id });
    if (claimed.length) await logActivity({ orgId: org.id, userId: null }, { module: "crm", entityType: "quote", entityId: quote.id, action: "viewed", summary: `Quote ${quote.number} opened by the customer` });
  }

  const shell = (body: React.ReactNode) => (
    <div className="min-h-dvh bg-paper">
      <header className="border-b border-line bg-card/60 print:hidden">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4 px-5 py-4">
          <span className="font-display text-xl font-bold tracking-tight">{org.name}</span>
          <span className="font-mono text-xs tracking-widest text-ink-mute uppercase">Quote {quote.number}</span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-4xl px-5 py-8">{body}</main>
      <footer className="py-6 text-center text-xs text-ink-mute print:hidden">Secure e-signature by saasmodels.tech</footer>
    </div>
  );

  if (state === "revoked" || state === "unavailable" || state === "expired") {
    const [title, body] = MESSAGES[state];
    return shell(
      <div className="mx-auto max-w-md rounded-[20px] border border-line bg-card p-8 text-center">
        <h1 className="font-display text-2xl font-bold">{title}</h1>
        <p className="mt-2 text-sm text-ink-soft">{body}</p>
      </div>,
    );
  }

  const doc = (
    <QuoteDocument
      org={{ name: org.name, gstin: org.gstin, address: org.address, state: org.state, currency: org.currency, country: org.country }}
      quote={quote}
      lines={ctx.lines}
      company={ctx.company}
      signed={signature ? { signature, request: req } : undefined}
    />
  );

  if (signature) {
    const accepted = signature.decision === "accepted";
    return shell(
      <>
        <div className={`mb-6 flex items-start gap-3 rounded-2xl px-5 py-4 print:hidden ${accepted ? "bg-mint/60" : "bg-butter/60"}`}>
          {accepted ? <CheckCircle2 className="mt-0.5 size-5 shrink-0" /> : <XCircle className="mt-0.5 size-5 shrink-0" />}
          <div className="flex-1 text-sm">
            <p className="font-medium">{accepted ? "You accepted this quote" : "You declined this quote"}</p>
            <p className="text-ink-soft">
              Recorded on {formatDate(signature.createdAt)} for {signature.signerName}. {org.name} has been notified.
            </p>
          </div>
          <PrintQuoteButton />
        </div>
        {doc}
      </>,
    );
  }

  return shell(
    <>
      <h1 className="mb-1 font-display text-2xl font-bold">Review and sign your quote</h1>
      <p className="mb-6 text-sm text-ink-soft">Valid until {formatDate(quote.validUntil)}. Read the details below, then accept with your signature or decline.</p>
      {doc}
      <SignPanel token={token} defaultName={req.signerEmail === quote.customerEmail ? quote.customerName : ""} />
    </>,
  );
}
