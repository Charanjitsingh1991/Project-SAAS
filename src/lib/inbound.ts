/*
 * Pure helpers for inbound helpdesk channels (email via Resend Receiving, WhatsApp Cloud API).
 * No I/O and no "server-only" import, so they are unit-testable.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/* ───────────── constant-time compare ───────────── */

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/* ───────────── webhook signatures ───────────── */

export const SVIX_TOLERANCE_SEC = 5 * 60;

/**
 * Svix-style signature check used by Resend webhooks: HMAC-SHA256 over `${id}.${timestamp}.${body}`
 * keyed by the base64 part of a `whsec_…` secret. The header may carry several space-separated `v1,<sig>` entries.
 */
export function verifySvixSignature(opts: {
  secret: string;
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  body: string;
  nowMs?: number;
  toleranceSec?: number;
}) {
  const { secret, id, timestamp, signature, body } = opts;
  if (!secret || !id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  const now = (opts.nowMs ?? Date.now()) / 1000;
  if (Math.abs(now - ts) > (opts.toleranceSec ?? SVIX_TOLERANCE_SEC)) return false;
  const key = secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret, "utf8");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return signature
    .split(" ")
    .map((part) => part.trim())
    .filter(Boolean)
    .some((part) => {
      const [version, sig] = part.split(",");
      return version === "v1" && !!sig && safeEqual(sig, expected);
    });
}

/** Meta webhook signature: `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body, keyed by the app secret>`. */
export function verifyMetaSignature(opts: { appSecret: string; header: string | null; body: string }) {
  const { appSecret, header, body } = opts;
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(body).digest("hex");
  return safeEqual(header.slice(7).toLowerCase(), expected);
}

/* ───────────── email ───────────── */

/** `[#TCK-1042]` — appended to outbound subjects so replies thread back onto the ticket. */
export const ticketToken = (number: string) => `[#${number}]`;

const TOKEN_RE = /\[#([A-Za-z]{2,6}-\d{1,9})\]/;

export function extractTicketNumber(subject: string | null | undefined) {
  const m = TOKEN_RE.exec(subject ?? "");
  return m ? m[1].toUpperCase() : null;
}

/** Subject without reply/forward prefixes, ticket token or control characters. */
export function cleanSubject(subject: string | null | undefined) {
  let s = (subject ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(new RegExp(TOKEN_RE.source, "g"), "");
  for (;;) {
    const next = s.replace(/^\s*(re|fwd?|aw|sv|antw)\s*:\s*/i, "");
    if (next === s) break;
    s = next;
  }
  s = s.replace(/\s+/g, " ").trim().slice(0, 200);
  return s || "(no subject)";
}

export const emailSubjectFor = (subject: string, number: string) => `Re: ${cleanSubject(subject)} ${ticketToken(number)}`;

export type Address = { name: string; email: string };

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

/** "Jane Doe <jane@x.com>" | "jane@x.com" → { name, email } (email lower-cased); null when no valid address. */
export function parseAddress(raw: string | null | undefined): Address | null {
  if (!raw) return null;
  const m = /^(.*?)<([^<>]+)>\s*$/.exec(raw.trim());
  const email = (m ? m[2] : raw).trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 200) return null;
  const name = (m ? m[1] : "").replace(/^["'\s]+|["'\s]+$/g, "").slice(0, 120);
  return { name: name || email.split("@")[0], email };
}

/** Workspace slugs addressed by `<slug>[+tag]@<inboundDomain>` among the recipients. */
export function slugsFromRecipients(recipients: (string | null | undefined)[], inboundDomain: string) {
  const domain = inboundDomain.trim().toLowerCase();
  const out: string[] = [];
  for (const r of recipients) {
    const a = parseAddress(r);
    if (!a) continue;
    const [local, host] = a.email.split("@");
    if (host !== domain) continue;
    const slug = local.split("+")[0];
    if (/^[a-z0-9-]{1,80}$/.test(slug) && !out.includes(slug)) out.push(slug);
  }
  return out;
}

const getHeader = (headers: Record<string, unknown> | null | undefined, name: string) => {
  if (!headers) return "";
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== name) continue;
    return Array.isArray(v) ? v.map(String).join(" ") : typeof v === "string" ? v : "";
  }
  return "";
};

export const normalizeMessageId = (id: string) => id.trim().replace(/^<|>$/g, "").toLowerCase();

/** Message-IDs this email replies to (In-Reply-To + References), normalised. */
export function referencedMessageIds(headers: Record<string, unknown> | null | undefined) {
  const raw = `${getHeader(headers, "in-reply-to")} ${getHeader(headers, "references")}`;
  const ids = raw.match(/<[^<>\s]+>/g) ?? [];
  return [...new Set(ids.map(normalizeMessageId))].slice(0, 20);
}

/** Auto-responders, bounces and bulk mail must not open tickets (they would loop with our own replies). */
export function isAutoReply(headers: Record<string, unknown> | null | undefined, from: string | null | undefined) {
  const auto = getHeader(headers, "auto-submitted").trim().toLowerCase();
  if (auto && auto !== "no") return true;
  if (/^(bulk|junk|list|auto_reply)$/i.test(getHeader(headers, "precedence").trim())) return true;
  if (getHeader(headers, "x-autoreply") || getHeader(headers, "x-autorespond")) return true;
  const addr = parseAddress(from)?.email ?? "";
  return /^(mailer-daemon|postmaster)@/.test(addr);
}

export function htmlToText(html: string) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Drops the quoted earlier conversation ("On … wrote:", Outlook headers, "> " blocks) from a reply. */
export function stripQuotedReply(text: string) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    const joined = `${l} ${lines[i + 1]?.trim() ?? ""}`;
    const isWrote = /^On .{5,300}wrote:\s*$/i.test(l) || (/^On\s/i.test(l) && /wrote:\s*$/i.test(joined) && l.length < 200);
    const isOriginal = /^-{2,}\s*(original message|forwarded message)\s*-{2,}/i.test(l) || /^_{8,}$/.test(l);
    const isOutlook = /^From:\s.+/i.test(l) && /^(sent|date):\s/i.test(lines[i + 1]?.trim() ?? "");
    if (isWrote || isOriginal || isOutlook) {
      cut = i;
      break;
    }
  }
  const head = lines.slice(0, cut);
  while (head.length && (head[head.length - 1].trim() === "" || head[head.length - 1].trim().startsWith(">"))) head.pop();
  const result = head.join("\n").trim();
  return result || text.trim();
}

/** Email body → plain message text (capped). */
export function emailBodyText(email: { text?: string | null; html?: string | null }, max = 20_000) {
  const raw = email.text?.trim() ? email.text : email.html ? htmlToText(email.html) : "";
  return stripQuotedReply(raw).slice(0, max);
}

/* ───────────── Resend Receiving payload ───────────── */

export type ResendInbound = {
  emailId: string;
  from: string;
  recipients: string[];
  subject: string;
  messageId: string | null;
  attachmentNames: string[];
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Metadata from an `email.received` webhook; null for other events or malformed payloads. */
export function parseResendInbound(payload: unknown): ResendInbound | null {
  if (!isObj(payload) || payload.type !== "email.received" || !isObj(payload.data)) return null;
  const d = payload.data;
  if (typeof d.email_id !== "string" || !d.email_id || typeof d.from !== "string") return null;
  return {
    emailId: d.email_id,
    from: d.from,
    recipients: [...strs(d.to), ...strs(d.cc), ...strs(d.bcc), ...strs(d.received_for)],
    subject: typeof d.subject === "string" ? d.subject : "",
    messageId: typeof d.message_id === "string" && d.message_id ? normalizeMessageId(d.message_id) : null,
    attachmentNames: Array.isArray(d.attachments) ? d.attachments.flatMap((a) => (isObj(a) && typeof a.filename === "string" ? [a.filename.slice(0, 120)] : [])) : [],
  };
}

/* ───────────── WhatsApp Cloud API ───────────── */

export const WHATSAPP_WINDOW_MS = 24 * 3_600_000;

/** Free-form replies are allowed only within 24 hours of the customer's last message. */
export function whatsappWindowOpen(lastInboundAt: Date | null | undefined, now = new Date()) {
  return !!lastInboundAt && now.getTime() - lastInboundAt.getTime() < WHATSAPP_WINDOW_MS;
}

export function whatsappWindowClosesAt(lastInboundAt: Date) {
  return new Date(lastInboundAt.getTime() + WHATSAPP_WINDOW_MS);
}

/** wa_id ("919876543210") → "+919876543210". */
export function waPhone(waId: string) {
  const digits = waId.replace(/\D/g, "");
  return digits ? `+${digits}` : "";
}

export type WaIncoming = { phoneNumberId: string; from: string; name: string | null; id: string; at: Date; text: string };
export type WaStatus = { phoneNumberId: string; id: string; status: string; recipient: string; error: string | null };

function waBody(m: Record<string, unknown>): string {
  const type = typeof m.type === "string" ? m.type : "";
  const pick = (k: string) => (isObj(m[k]) ? (m[k] as Record<string, unknown>) : null);
  if (type === "text") return String(pick("text")?.body ?? "");
  if (type === "button") return String(pick("button")?.text ?? "");
  if (type === "interactive") {
    const i = pick("interactive");
    const reply = isObj(i?.button_reply) ? i.button_reply : isObj(i?.list_reply) ? i.list_reply : null;
    return String(reply?.title ?? "");
  }
  if (type === "location") {
    const l = pick("location");
    return `📍 Location${l?.name ? `: ${String(l.name)}` : ""}${l?.latitude != null ? ` (${String(l.latitude)}, ${String(l.longitude)})` : ""}`;
  }
  if (["image", "video", "audio", "document", "sticker", "voice"].includes(type)) {
    const caption = String(pick(type)?.caption ?? "");
    return `[${type} received — open WhatsApp to view]${caption ? `\n${caption}` : ""}`;
  }
  return type ? `[${type} message received]` : "";
}

/** Flattens a Meta `messages` webhook into incoming messages and delivery statuses. Unknown shapes are ignored. */
export function parseWhatsAppPayload(payload: unknown): { messages: WaIncoming[]; statuses: WaStatus[] } {
  const out = { messages: [] as WaIncoming[], statuses: [] as WaStatus[] };
  if (!isObj(payload) || payload.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) return out;
  for (const entry of payload.entry) {
    if (!isObj(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (!isObj(change) || change.field !== "messages" || !isObj(change.value)) continue;
      const v = change.value;
      const phoneNumberId = isObj(v.metadata) && typeof v.metadata.phone_number_id === "string" ? v.metadata.phone_number_id : "";
      if (!phoneNumberId) continue;
      const names = new Map<string, string>();
      for (const c of Array.isArray(v.contacts) ? v.contacts : []) {
        if (isObj(c) && typeof c.wa_id === "string" && isObj(c.profile) && typeof c.profile.name === "string") names.set(c.wa_id, c.profile.name);
      }
      for (const m of Array.isArray(v.messages) ? v.messages : []) {
        if (!isObj(m) || typeof m.id !== "string" || typeof m.from !== "string") continue;
        const text = waBody(m).trim().slice(0, 4000);
        if (!text) continue;
        const ts = Number(m.timestamp);
        out.messages.push({ phoneNumberId, from: m.from, name: names.get(m.from) ?? null, id: m.id, at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(), text });
      }
      for (const s of Array.isArray(v.statuses) ? v.statuses : []) {
        if (!isObj(s) || typeof s.id !== "string" || typeof s.status !== "string") continue;
        const err = Array.isArray(s.errors) && isObj(s.errors[0]) ? s.errors[0] : null;
        out.statuses.push({
          phoneNumberId,
          id: s.id,
          status: s.status,
          recipient: typeof s.recipient_id === "string" ? s.recipient_id : "",
          error: err ? String(err.title ?? err.message ?? err.code ?? "Delivery failed").slice(0, 300) : null,
        });
      }
    }
  }
  return out;
}

/** Friendly text for a Graph API send error. 131047 = outside the 24-hour customer-service window. */
export function whatsappSendError(code: number | null, message: string | null) {
  if (code === 131047 || code === 131051) return "WhatsApp only allows free-form replies within 24 hours of the customer's last message. Ask the customer to message again, or send an approved template from Meta Business Manager.";
  if (code === 190) return "The WhatsApp access token was rejected or has expired. Reconnect WhatsApp under Integrations.";
  if (code === 131030) return "That number is not on the allowed recipient list for this WhatsApp app (test mode).";
  return `WhatsApp could not send the message${message ? `: ${message.slice(0, 200)}` : "."}`;
}
