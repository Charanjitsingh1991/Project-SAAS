import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { logActivity } from "./activity";
import { orgEntitlements } from "./entitlements";
import { sendEmail } from "./email";
import { formatDate, formatMoney, todayYmd } from "./format";
import { normalizeSignaturePath, quoteDocumentHash, signLinkState } from "./quote-signing";

type Quote = typeof schema.quotes.$inferSelect;

export const newSigningToken = () => randomBytes(24).toString("base64url");
export const signingUrl = (origin: string, token: string) => `${origin}/q/${token}`;

/** Email the signing link to the customer. Returns whether the mail provider accepted it. */
export async function emailSigningLink(opts: { orgName: string; currency: string; quote: Quote; to: string; url: string; message?: string }) {
  const { quote: q } = opts;
  const res = await sendEmail({
    to: opts.to,
    subject: `Quote ${q.number} from ${opts.orgName}: please review and sign`,
    paragraphs: [
      `Hello ${q.customerName},`,
      `${opts.orgName} has sent you quote ${q.number} for ${formatMoney(q.total, opts.currency)}, valid until ${formatDate(q.validUntil)}.`,
      ...(opts.message ? [opts.message] : []),
      "Open the secure link below to review the quote, then accept it with your signature or decline it.",
    ],
    action: { label: "Review and sign quote", url: opts.url },
  });
  return res.sent;
}

/**
 * Start (or restart) signing for a quote: revokes any open link, mints a new secret one and records it.
 * The caller emails it and moves the quote to "sent".
 */
export async function createSigningRequest(orgId: number, quoteId: number, signerEmail: string, sentById: number | null) {
  await db
    .update(schema.quoteSignatureRequests)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.quoteSignatureRequests.orgId, orgId), eq(schema.quoteSignatureRequests.quoteId, quoteId), isNull(schema.quoteSignatureRequests.revokedAt)));
  const token = newSigningToken();
  const [row] = await db
    .insert(schema.quoteSignatureRequests)
    .values({ orgId, quoteId, token, signerEmail, sentById })
    .returning({ id: schema.quoteSignatureRequests.id });
  return { id: row.id, token };
}

/** Everything the public page needs, or null when the link or its workspace is not valid. Exposes only this quote's data. */
export async function loadSigningContext(token: string) {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return null;
  const [req] = await db.select().from(schema.quoteSignatureRequests).where(eq(schema.quoteSignatureRequests.token, token)).limit(1);
  if (!req) return null;
  const orgId = req.orgId;
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, orgId)).limit(1);
  const [quote] = await db.select().from(schema.quotes).where(and(eq(schema.quotes.id, req.quoteId), eq(schema.quotes.orgId, orgId))).limit(1);
  if (!org || !quote) return null;
  const [lines, company, signature] = await Promise.all([
    db.select().from(schema.quoteLines).where(and(eq(schema.quoteLines.quoteId, quote.id), eq(schema.quoteLines.orgId, orgId))).orderBy(asc(schema.quoteLines.sortOrder)),
    quote.companyId ? db.select().from(schema.companies).where(and(eq(schema.companies.id, quote.companyId), eq(schema.companies.orgId, orgId))).limit(1).then((r) => r[0]) : undefined,
    db.select().from(schema.quoteSignatures).where(and(eq(schema.quoteSignatures.requestId, req.id), eq(schema.quoteSignatures.orgId, orgId))).orderBy(desc(schema.quoteSignatures.id)).limit(1).then((r) => r[0]),
  ]);
  const available = orgEntitlements(org).allows("crm");
  const state = !available
    ? ("unavailable" as const)
    : signLinkState({ revokedAt: req.revokedAt, quoteStatus: quote.status, validUntil: quote.validUntil, today: todayYmd(), decision: signature?.decision ?? null });
  return { req, org, quote, lines, company, signature, state };
}

/** Who should hear about the customer's decision: deal owner → company owner → contact owner → workspace owner. */
async function salesOwnerEmail(orgId: number, q: Quote, orgOwnerId: number) {
  let ownerId: number | null = null;
  if (q.dealId) ownerId = (await db.select({ o: schema.deals.ownerId }).from(schema.deals).where(and(eq(schema.deals.id, q.dealId), eq(schema.deals.orgId, orgId))).limit(1))[0]?.o ?? null;
  if (!ownerId && q.companyId) ownerId = (await db.select({ o: schema.companies.ownerId }).from(schema.companies).where(and(eq(schema.companies.id, q.companyId), eq(schema.companies.orgId, orgId))).limit(1))[0]?.o ?? null;
  if (!ownerId && q.contactId) ownerId = (await db.select({ o: schema.contacts.ownerId }).from(schema.contacts).where(and(eq(schema.contacts.id, q.contactId), eq(schema.contacts.orgId, orgId))).limit(1))[0]?.o ?? null;
  const [u] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, ownerId ?? orgOwnerId)).limit(1);
  return u?.email ?? null;
}

export type SignInput = {
  token: string;
  decision: "accepted" | "declined";
  name: string;
  signaturePath?: string | null;
  reason?: string | null;
  consent: boolean;
  ip: string | null;
  userAgent: string | null;
  origin: string;
};

/** Record the customer's decision. Atomic: only a quote still "sent" can be claimed, once. */
export async function finalizeSignature(input: SignInput): Promise<{ ok: true } | { ok: false; message: string }> {
  const ctx = await loadSigningContext(input.token);
  if (!ctx) return { ok: false, message: "This signing link is not valid." };
  const { req, org, quote, lines } = ctx;
  if (ctx.state === "signed" || ctx.state === "declined") return { ok: false, message: "This quote has already been answered." };
  if (ctx.state === "expired") return { ok: false, message: `This quote expired on ${formatDate(quote.validUntil)}. Please ask ${org.name} for a new one.` };
  if (ctx.state !== "ready") return { ok: false, message: "This signing link is no longer active. Please ask for a new one." };

  const path = input.decision === "accepted" ? normalizeSignaturePath(input.signaturePath) : null;
  if (input.decision === "accepted" && !path) return { ok: false, message: "Please draw your signature in the box." };

  const claimed = await db
    .update(schema.quotes)
    .set({ status: input.decision })
    .where(and(eq(schema.quotes.id, quote.id), eq(schema.quotes.orgId, org.id), eq(schema.quotes.status, "sent")))
    .returning({ id: schema.quotes.id });
  if (!claimed.length) return { ok: false, message: "This quote is no longer open for signature." };

  try {
    await db.insert(schema.quoteSignatures).values({
      orgId: org.id,
      quoteId: quote.id,
      requestId: req.id,
      decision: input.decision,
      signerName: input.name,
      signerEmail: req.signerEmail,
      signaturePath: path,
      declineReason: input.decision === "declined" ? (input.reason ?? null) : null,
      consent: input.consent,
      ip: input.ip,
      userAgent: input.userAgent?.slice(0, 400) ?? null,
      documentHash: quoteDocumentHash(quote, lines),
    });
  } catch (e) {
    console.error("quote signature insert failed", e);
    await db.update(schema.quotes).set({ status: "sent" }).where(and(eq(schema.quotes.id, quote.id), eq(schema.quotes.orgId, org.id)));
    return { ok: false, message: "We couldn't record your response. Please try again." };
  }

  const accepted = input.decision === "accepted";
  await logActivity(
    { orgId: org.id, userId: null },
    { module: "crm", entityType: "quote", entityId: quote.id, action: accepted ? "signed" : "declined_online", summary: `Quote ${quote.number} ${accepted ? "accepted" : "declined"} online by ${input.name} (${req.signerEmail})` },
  );

  try {
    const to = await salesOwnerEmail(org.id, quote, org.ownerId);
    if (to) {
      await sendEmail({
        to,
        subject: `Quote ${quote.number} ${accepted ? "accepted" : "declined"} by ${quote.customerName}`,
        paragraphs: [
          `${input.name} (${req.signerEmail}) ${accepted ? "accepted" : "declined"} quote ${quote.number} for ${formatMoney(quote.total, org.currency)}.`,
          ...(!accepted && input.reason ? [`Reason: ${input.reason}`] : []),
          accepted ? "The signed quote, with its audit trail, is on the quote page." : "You can revise the quote and send it again.",
        ],
        action: { label: "Open quote", url: `${input.origin}/app/crm/quotes/${quote.id}` },
      });
    }
  } catch (e) {
    console.error("quote decision notification failed", e);
  }
  return { ok: true };
}


/**
 * Signing state for the internal quote page: the latest link, plus the customer decision that the quote
 * currently reflects (a revised quote starts over, so older decisions are not shown as current).
 */
export async function quoteSigningState(orgId: number, quote: Pick<Quote, "id" | "status">) {
  const [req] = await db
    .select()
    .from(schema.quoteSignatureRequests)
    .where(and(eq(schema.quoteSignatureRequests.orgId, orgId), eq(schema.quoteSignatureRequests.quoteId, quote.id)))
    .orderBy(desc(schema.quoteSignatureRequests.id))
    .limit(1);
  if (!["accepted", "declined", "invoiced"].includes(quote.status)) return { req, signature: undefined, signedRequest: undefined };
  const [signature] = await db
    .select()
    .from(schema.quoteSignatures)
    .where(and(eq(schema.quoteSignatures.orgId, orgId), eq(schema.quoteSignatures.quoteId, quote.id)))
    .orderBy(desc(schema.quoteSignatures.id))
    .limit(1);
  const signedRequest = signature
    ? (await db.select().from(schema.quoteSignatureRequests).where(and(eq(schema.quoteSignatureRequests.id, signature.requestId), eq(schema.quoteSignatureRequests.orgId, orgId))).limit(1))[0]
    : undefined;
  return { req, signature, signedRequest };
}
