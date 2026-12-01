import { and, asc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { channelSettings, helpdeskOrgBySlug, ingestInbound } from "@/lib/helpdesk-inbound";
import { clientIpFrom } from "@/lib/email-verification";
import { consume } from "@/lib/throttle";

/*
 * Public live-chat API used by the /chat/[slug] widget (short polling, no websockets).
 * A visitor's session is the ticket's secret public token; every query is scoped to that ticket and its workspace.
 * Inputs are validated and size-limited, and creation is rate-limited per IP and per workspace.
 */

const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();

const NewSchema = z.object({
  name: z.string().transform(clean).pipe(z.string().min(1).max(80)),
  email: z.string().transform((s) => s.trim().toLowerCase()).pipe(z.string().max(200).pipe(z.email())),
  message: z.string().transform(clean).pipe(z.string().min(1).max(2000)),
});
const ReplySchema = z.object({ token: z.string().min(20).max(80), message: NewSchema.shape.message });

async function chatOrg(slug: string) {
  const org = await helpdeskOrgBySlug(slug);
  if (!org || !(await channelSettings(org.id)).chatEnabled) return null;
  return org;
}

async function sessionTicket(orgId: number, token: string) {
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) return undefined;
  const [t] = await db
    .select()
    .from(schema.tickets)
    .where(and(eq(schema.tickets.orgId, orgId), eq(schema.tickets.publicToken, token), eq(schema.tickets.channel, "chat")))
    .limit(1);
  return t;
}

async function visibleMessages(orgId: number, ticketId: number, after = 0) {
  const M = schema.ticketMessages;
  const rows = await db
    .select({ id: M.id, authorType: M.authorType, body: M.body, createdAt: M.createdAt })
    .from(M)
    .where(and(eq(M.orgId, orgId), eq(M.ticketId, ticketId), eq(M.internal, false), gt(M.id, after)))
    .orderBy(asc(M.id))
    .limit(200);
  return rows.filter((r) => r.authorType !== "system").map((r) => ({ id: r.id, from: r.authorType === "agent" ? ("agent" as const) : ("you" as const), body: r.body, at: r.createdAt.getTime() }));
}

export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const org = await chatOrg(slug);
  if (!org) return json({ error: "Chat is unavailable." }, 404);
  const q = new URL(req.url).searchParams;
  const t = await sessionTicket(org.id, q.get("token") ?? "");
  if (!t) {
    // Only failed lookups are counted, so valid polling stays cheap while token guessing is throttled.
    if (!(await consume(`chat-bad:${clientIpFrom(req.headers)}`, 30, 10 * 60_000))) return json({ error: "Too many requests." }, 429);
    return json({ error: "Session not found.", reset: true }, 404);
  }
  const after = Math.max(0, Number(q.get("after")) || 0);
  return json({ messages: await visibleMessages(org.id, t.id, after), status: t.status });
}

export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  if (Number(req.headers.get("content-length") ?? 0) > 8192) return json({ error: "Message too large." }, 413);
  const org = await chatOrg(slug);
  if (!org) return json({ error: "Chat is unavailable." }, 404);

  let body: unknown;
  try {
    const raw = await req.text();
    if (raw.length > 8192) return json({ error: "Message too large." }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const input = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  if (typeof input.website === "string" && input.website) return json({ token: "", messages: [] }); // honeypot
  const ip = clientIpFrom(req.headers);

  if (typeof input.token === "string" && input.token) {
    const p = ReplySchema.safeParse(input);
    if (!p.success) return json({ error: "Write a message (up to 2000 characters)." }, 400);
    const t = await sessionTicket(org.id, p.data.token);
    if (!t) return json({ error: "Session not found.", reset: true }, 404);
    if (t.status === "closed") return json({ error: "This conversation has ended. Start a new chat.", reset: true }, 409);
    if (!(await consume(`chat-msg:${t.id}`, 30, 60_000))) return json({ error: "You're sending messages too fast. Please wait a moment." }, 429);
    await ingestInbound({ orgId: org.id, channel: "chat", name: t.requesterName, email: t.requesterEmail, subject: t.subject, body: p.data.message, ticketId: t.id });
    return json({ token: t.publicToken, messages: await visibleMessages(org.id, t.id) });
  }

  const p = NewSchema.safeParse(input);
  if (!p.success) return json({ error: "Please enter your name, a valid email and a message." }, 400);
  if (!(await consume(`chat-new:${ip}`, 5, 10 * 60_000)) || !(await consume(`chat-org:${org.id}`, 200, 60 * 60_000))) {
    return json({ error: "Too many new chats right now. Please try again later." }, 429);
  }
  const res = await ingestInbound({
    orgId: org.id,
    channel: "chat",
    name: p.data.name,
    email: p.data.email,
    subject: `Chat with ${p.data.name}`,
    body: p.data.message,
  });
  return json({ token: res.publicToken, messages: await visibleMessages(org.id, res.ticketId) }, 201);
}
