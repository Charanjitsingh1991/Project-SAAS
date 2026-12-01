import "server-only";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { db, schema } from "@/db";
import { logActivity } from "./activity";
import { orgEntitlements } from "./entitlements";
import { sendEmail } from "./email";
import { createTicket, setTicketStatus } from "./helpdesk-data";
import { emailSubjectFor, whatsappWindowClosesAt, whatsappWindowOpen } from "./inbound";
import { sendWhatsAppText } from "./whatsapp";

/*
 * Omnichannel helpdesk plumbing: workspace channel settings, routing a public slug to a workspace,
 * turning inbound messages (email, WhatsApp, chat) into tickets or thread replies, and outbound replies.
 */

type Ticket = typeof schema.tickets.$inferSelect;
type Org = typeof schema.organizations.$inferSelect;

export type InboundChannel = "email" | "whatsapp" | "chat";

/** Domain that receives helpdesk email (set INBOUND_EMAIL_DOMAIN, e.g. support.saasmodels.tech). */
export const inboundDomain = () => process.env.INBOUND_EMAIL_DOMAIN?.trim().toLowerCase().replace(/^@/, "") || null;

export function inboundAddress(slug: string) {
  const d = inboundDomain();
  return d ? `${slug}@${d}` : null;
}

export async function channelSettings(orgId: number) {
  const [r] = await db.select().from(schema.helpdeskChannels).where(eq(schema.helpdeskChannels.orgId, orgId)).limit(1);
  return { emailEnabled: r?.emailEnabled ?? true, chatEnabled: r?.chatEnabled ?? false, chatGreeting: r?.chatGreeting ?? null };
}

/** Workspace by public slug when its plan includes the helpdesk and it isn't locked. Never reveals why it failed. */
export async function helpdeskOrgBySlug(slug: string): Promise<Org | null> {
  if (!/^[a-z0-9-]{1,80}$/i.test(slug)) return null;
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.slug, slug.toLowerCase())).limit(1);
  return org && orgEntitlements(org).allows("helpdesk") ? org : null;
}

export async function helpdeskOrgById(orgId: number): Promise<Org | null> {
  const [org] = await db.select().from(schema.organizations).where(eq(schema.organizations.id, orgId)).limit(1);
  return org && orgEntitlements(org).allows("helpdesk") ? org : null;
}

/* ───────────── inbound ───────────── */

export type InboundMessage = {
  orgId: number;
  channel: InboundChannel;
  name: string;
  email: string;
  phone?: string | null;
  subject: string;
  body: string;
  /** Dedup key, unique per workspace (prefixed by channel). */
  externalId?: string | null;
  /** Email: the ticket's number from the subject token and Message-IDs the email replies to. */
  ticketNumber?: string | null;
  referencedExternalIds?: string[];
  /** Chat: the ticket this session already belongs to. */
  ticketId?: number | null;
  at?: Date;
  /** Internal notes to leave on the ticket (e.g. attachments that were not stored). */
  notes?: string[];
  /** Email only: sender failed authentication, so never thread it onto an existing ticket. */
  untrusted?: boolean;
};

export type Ingested = { ticketId: number; number: string; publicToken: string; created: boolean; duplicate: boolean };

const isUniqueViolation = (e: unknown) => /UNIQUE|constraint/i.test(String((e as { message?: string; cause?: { message?: string } })?.message ?? "") + String((e as { cause?: { message?: string } })?.cause?.message ?? ""));

async function ticketById(orgId: number, id: number) {
  const [t] = await db.select().from(schema.tickets).where(and(eq(schema.tickets.id, id), eq(schema.tickets.orgId, orgId))).limit(1);
  return t;
}

/** The ticket an inbound message belongs to, or undefined to open a new one. Closed tickets are never reopened. */
async function findThread(m: InboundMessage): Promise<Ticket | undefined> {
  const T = schema.tickets;
  const openOnly = ne(T.status, "closed");
  if (m.ticketId) {
    const t = await ticketById(m.orgId, m.ticketId);
    return t && t.status !== "closed" ? t : undefined;
  }
  if (m.channel === "whatsapp" && m.phone) {
    const [t] = await db
      .select()
      .from(T)
      .where(and(eq(T.orgId, m.orgId), eq(T.channel, "whatsapp"), eq(T.channelRef, m.phone), openOnly))
      .orderBy(desc(T.id))
      .limit(1);
    return t;
  }
  if (m.channel === "email" && !m.untrusted) {
    let t: Ticket | undefined;
    if (m.ticketNumber) [t] = await db.select().from(T).where(and(eq(T.orgId, m.orgId), eq(T.number, m.ticketNumber), openOnly)).limit(1);
    if (!t && m.referencedExternalIds?.length) {
      const [hit] = await db
        .select({ ticketId: schema.ticketMessages.ticketId })
        .from(schema.ticketMessages)
        .where(and(eq(schema.ticketMessages.orgId, m.orgId), inArray(schema.ticketMessages.externalId, m.referencedExternalIds.map((id) => `email:${id}`))))
        .limit(1);
      if (hit) t = await ticketById(m.orgId, hit.ticketId);
    }
    // Only the original requester may add to a ticket by email: a guessed ticket number must not let a stranger inject messages.
    return t && t.status !== "closed" && t.requesterEmail.toLowerCase() === m.email.toLowerCase() ? t : undefined;
  }
  return undefined;
}

/** Append to the right ticket (reopening it if it was waiting or resolved) or open a new one. Idempotent per externalId. */
export async function ingestInbound(m: InboundMessage): Promise<Ingested> {
  const now = m.at ?? new Date();
  if (m.externalId) {
    const [dup] = await db
      .select({ ticketId: schema.ticketMessages.ticketId })
      .from(schema.ticketMessages)
      .where(and(eq(schema.ticketMessages.orgId, m.orgId), eq(schema.ticketMessages.externalId, m.externalId)))
      .limit(1);
    if (dup) {
      const t = await ticketById(m.orgId, dup.ticketId);
      if (t) return { ticketId: t.id, number: t.number, publicToken: t.publicToken, created: false, duplicate: true };
    }
  }

  const thread = await findThread(m);
  let result: Ingested;
  if (thread) {
    try {
      await db.insert(schema.ticketMessages).values({ orgId: m.orgId, ticketId: thread.id, authorType: "requester", body: m.body, internal: false, externalId: m.externalId ?? null, createdAt: now });
    } catch (e) {
      if (isUniqueViolation(e)) return { ticketId: thread.id, number: thread.number, publicToken: thread.publicToken, created: false, duplicate: true };
      throw e;
    }
    await db.update(schema.tickets).set({ updatedAt: now }).where(and(eq(schema.tickets.id, thread.id), eq(schema.tickets.orgId, m.orgId)));
    if (thread.status === "pending" || thread.status === "resolved") await setTicketStatus(m.orgId, thread, "open", { userId: null, name: thread.requesterName });
    await logActivity({ orgId: m.orgId, userId: null }, { module: "helpdesk", entityType: "ticket", entityId: thread.id, action: "requester_reply", summary: `${thread.requesterName} replied to ${thread.number} by ${m.channel}` });
    result = { ticketId: thread.id, number: thread.number, publicToken: thread.publicToken, created: false, duplicate: false };
  } else {
    const t = await createTicket(
      m.orgId,
      {
        subject: m.subject,
        description: m.body,
        requesterName: m.name,
        requesterEmail: m.email,
        requesterPhone: m.phone ?? null,
        channel: m.channel,
        priority: "medium",
        channelRef: m.channel === "whatsapp" ? (m.phone ?? null) : (m.externalId ?? null),
        externalId: m.externalId ?? null,
        autoContact: true,
      },
      { actor: m.name, createdAt: now },
    );
    result = { ticketId: t.id, number: t.number, publicToken: t.publicToken, created: true, duplicate: false };
  }

  for (const note of m.notes ?? []) {
    await db.insert(schema.ticketMessages).values({ orgId: m.orgId, ticketId: result.ticketId, authorType: "system", body: note, internal: true, createdAt: now });
  }
  return result;
}

/* ───────────── outbound agent replies ───────────── */

export type ReplyDelivery = { ok: true; externalId: string | null; status: string | null } | { ok: false; message: string };

/** Last message the customer sent on this ticket (opens the 24-hour WhatsApp window). */
export async function lastRequesterMessageAt(orgId: number, ticketId: number) {
  const [r] = await db
    .select({ at: schema.ticketMessages.createdAt })
    .from(schema.ticketMessages)
    .where(and(eq(schema.ticketMessages.orgId, orgId), eq(schema.ticketMessages.ticketId, ticketId), eq(schema.ticketMessages.authorType, "requester")))
    .orderBy(desc(schema.ticketMessages.createdAt))
    .limit(1);
  return r?.at ?? null;
}

/** WhatsApp state for a ticket's composer: whether free-form replies are allowed and until when. */
export async function whatsappWindow(orgId: number, ticketId: number, now = new Date()) {
  const last = await lastRequesterMessageAt(orgId, ticketId);
  return { open: whatsappWindowOpen(last, now), closesAt: last ? whatsappWindowClosesAt(last) : null };
}

/** Send an agent's public reply over WhatsApp (window enforced); nothing is stored when it fails. */
export async function deliverWhatsAppReply(t: Ticket, body: string): Promise<ReplyDelivery> {
  if (!t.requesterPhone) return { ok: false, message: "This ticket has no WhatsApp number." };
  const w = await whatsappWindow(t.orgId, t.id);
  if (!w.open) {
    return { ok: false, message: "The 24-hour WhatsApp window has closed: free-form replies are only allowed within 24 hours of the customer's last message. Ask them to message again, or send an approved template from Meta Business Manager." };
  }
  const res = await sendWhatsAppText(t.orgId, t.requesterPhone, body);
  return res.ok ? { ok: true, externalId: res.messageId ? `wa:${res.messageId}` : null, status: "sent" } : res;
}

/** Email the agent's public reply with the ticket token in the subject and Reply-To set to the inbound address. */
export async function deliverEmailReply(org: Pick<Org, "slug" | "name">, t: Ticket, body: string, agentName: string) {
  const paragraphs = body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const res = await sendEmail({
    to: t.requesterEmail,
    subject: emailSubjectFor(t.subject, t.number),
    paragraphs: [...paragraphs, `${agentName}\n${org.name} support`],
    replyTo: inboundAddress(org.slug) ?? undefined,
  });
  return res;
}

