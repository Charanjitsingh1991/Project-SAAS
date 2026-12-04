import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import {
  cleanSubject,
  emailBodyText,
  emailSubjectFor,
  extractTicketNumber,
  isAutoReply,
  parseAddress,
  parseResendInbound,
  parseWhatsAppPayload,
  referencedMessageIds,
  slugsFromRecipients,
  stripQuotedReply,
  verifyMetaSignature,
  verifySvixSignature,
  waPhone,
  whatsappSendError,
  whatsappWindowClosesAt,
  whatsappWindowOpen,
  WHATSAPP_WINDOW_MS,
} from "../inbound";
import { isDigestDue, lastScheduledYmd, localYmd, parseReportModules, periodDaysFor } from "../report-schedule";
import { describeUserAgent, normalizeSignaturePath, quoteDocumentHash, signLinkState } from "../quote-signing";

/* ───────── subject-token threading ───────── */

test("subject token: outbound subject carries [#TCK-1042] and survives a Re:/Fwd: chain", () => {
  const subject = emailSubjectFor("Invoice copy", "TCK-1042");
  assert.equal(subject, "Re: Invoice copy [#TCK-1042]");
  assert.equal(extractTicketNumber(subject), "TCK-1042");
  assert.equal(extractTicketNumber("RE: Fwd: " + subject), "TCK-1042");
  assert.equal(extractTicketNumber("re: invoice copy [#tck-7]"), "TCK-7");
});

test("subject token: no token, malformed token and look-alikes are ignored", () => {
  assert.equal(extractTicketNumber("Invoice copy"), null);
  assert.equal(extractTicketNumber("Order #TCK-1042 status"), null);
  assert.equal(extractTicketNumber("[TCK-1042]"), null);
  assert.equal(extractTicketNumber("[#12345]"), null);
  assert.equal(extractTicketNumber(null), null);
});

test("cleanSubject strips prefixes, tokens and control characters, and never returns empty", () => {
  assert.equal(cleanSubject("Re: RE: Fwd: Hello [#TCK-1]"), "Hello");
  assert.equal(cleanSubject("  \u0000\n  "), "(no subject)");
  assert.equal(cleanSubject(undefined), "(no subject)");
  assert.equal(cleanSubject("x".repeat(500)).length, 200);
});

test("outbound subject is idempotent: replying to a reply does not stack prefixes or tokens", () => {
  const once = emailSubjectFor("Re: Invoice copy [#TCK-1042]", "TCK-1042");
  assert.equal(once, "Re: Invoice copy [#TCK-1042]");
});

test("In-Reply-To / References become normalised Message-IDs", () => {
  const ids = referencedMessageIds({ "In-Reply-To": "<A1@Mail.example>", References: ["<a0@mail.example> <A1@mail.example>"] });
  assert.deepEqual(ids, ["a1@mail.example", "a0@mail.example"]);
  assert.deepEqual(referencedMessageIds({}), []);
  assert.deepEqual(referencedMessageIds(undefined), []);
});

test("inbound recipients map to workspace slugs only on the inbound domain", () => {
  const slugs = slugsFromRecipients(["Support <acme@support.saasmodels.tech>", "other@gmail.com", "acme+billing@SUPPORT.saasmodels.tech", "x@evil.support.saasmodels.tech", "bad slug@support.saasmodels.tech"], "support.saasmodels.tech");
  assert.deepEqual(slugs, ["acme"]);
  assert.deepEqual(slugsFromRecipients(["acme@support.saasmodels.tech"], "other.example"), []);
});

test("address parsing", () => {
  assert.deepEqual(parseAddress('"Jane Doe" <Jane@X.com>'), { name: "Jane Doe", email: "jane@x.com" });
  assert.deepEqual(parseAddress("jane@x.com"), { name: "jane", email: "jane@x.com" });
  assert.equal(parseAddress("not an email"), null);
  assert.equal(parseAddress(""), null);
});

test("auto-replies and bounces are detected", () => {
  assert.equal(isAutoReply({ "Auto-Submitted": "auto-replied" }, "a@b.co"), true);
  assert.equal(isAutoReply({ "auto-submitted": "no" }, "a@b.co"), false);
  assert.equal(isAutoReply({ Precedence: "bulk" }, "a@b.co"), true);
  assert.equal(isAutoReply({}, "MAILER-DAEMON@x.com"), true);
  assert.equal(isAutoReply({}, "customer@x.com"), false);
});

test("quoted reply text is removed, but a message that is only a quote is kept", () => {
  const reply = "Thanks, that fixed it!\n\nOn Mon, 3 Nov 2026 at 10:00, Support <s@x.com> wrote:\n> Did it work?\n> Let us know.";
  assert.equal(stripQuotedReply(reply), "Thanks, that fixed it!");
  assert.equal(stripQuotedReply("Yes\n\n-----Original Message-----\nFrom: a\nSent: b"), "Yes");
  assert.equal(stripQuotedReply("Fine.\n\nFrom: Support\nSent: Monday\nTo: me"), "Fine.");
  assert.equal(stripQuotedReply("On Mon, 3 Nov 2026 at 10:00, S <s@x.com> wrote:\n> only a quote"), "On Mon, 3 Nov 2026 at 10:00, S <s@x.com> wrote:\n> only a quote");
});

test("email body falls back from text to html and is capped", () => {
  assert.equal(emailBodyText({ text: null, html: "<p>Hello&nbsp;there</p><p>Second &amp; last</p>" }), "Hello there\nSecond & last");
  assert.equal(emailBodyText({ text: "plain", html: "<b>html</b>" }), "plain");
  assert.equal(emailBodyText({ text: "a".repeat(30_000) }, 100).length, 100);
});

test("Resend email.received payload is parsed; other events are rejected", () => {
  const ok = parseResendInbound({
    type: "email.received",
    data: { email_id: "abc", from: "a@b.co", to: ["acme@support.x.dev"], cc: ["c@d.co"], bcc: [], received_for: ["fwd@b.co"], message_id: "<M1@x>", subject: "Hi", attachments: [{ filename: "a.png" }] },
  });
  assert.deepEqual(ok, { emailId: "abc", from: "a@b.co", recipients: ["acme@support.x.dev", "c@d.co", "fwd@b.co"], subject: "Hi", messageId: "m1@x", attachmentNames: ["a.png"] });
  assert.equal(parseResendInbound({ type: "email.sent", data: {} }), null);
  assert.equal(parseResendInbound({ type: "email.received", data: { from: "a@b.co" } }), null);
  assert.equal(parseResendInbound("nope"), null);
});

/* ───────── webhook signatures ───────── */

const SECRET_RAW = Buffer.from("super-secret-signing-key-123456").toString("base64");
const SECRET = `whsec_${SECRET_RAW}`;
const NOW = 1_800_000_000_000;
const svixSig = (id: string, ts: string, body: string, secret = SECRET) =>
  `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;

test("svix/Resend signature: valid, tampered, stale, wrong secret and missing headers", () => {
  const body = '{"type":"email.received"}';
  const id = "msg_1";
  const ts = String(NOW / 1000);
  const sig = svixSig(id, ts, body);
  const base = { secret: SECRET, id, timestamp: ts, signature: sig, body, nowMs: NOW };
  assert.equal(verifySvixSignature(base), true);
  assert.equal(verifySvixSignature({ ...base, body: body + " " }), false);
  assert.equal(verifySvixSignature({ ...base, id: "msg_2" }), false);
  assert.equal(verifySvixSignature({ ...base, secret: `whsec_${Buffer.from("another-secret-key-000000000").toString("base64")}` }), false);
  assert.equal(verifySvixSignature({ ...base, nowMs: NOW + 6 * 60_000 }), false, "older than 5 minutes");
  assert.equal(verifySvixSignature({ ...base, nowMs: NOW - 6 * 60_000 }), false, "from the future");
  assert.equal(verifySvixSignature({ ...base, signature: null }), false);
  assert.equal(verifySvixSignature({ ...base, id: null }), false);
  assert.equal(verifySvixSignature({ ...base, timestamp: "abc" }), false);
  assert.equal(verifySvixSignature({ ...base, secret: "" }), false);
});

test("svix signature header may carry several signatures (key rotation)", () => {
  const body = "{}";
  const ts = String(NOW / 1000);
  const good = svixSig("m", ts, body);
  const header = `v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= ${good}`;
  assert.equal(verifySvixSignature({ secret: SECRET, id: "m", timestamp: ts, signature: header, body, nowMs: NOW }), true);
  assert.equal(verifySvixSignature({ secret: SECRET, id: "m", timestamp: ts, signature: good.replace("v1,", "v2,"), body, nowMs: NOW }), false);
});

test("Meta X-Hub-Signature-256: valid, wrong secret, tampered body, malformed header", () => {
  const body = '{"object":"whatsapp_business_account"}';
  const secret = "0123456789abcdef0123456789abcdef";
  const header = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  assert.equal(verifyMetaSignature({ appSecret: secret, header, body }), true);
  assert.equal(verifyMetaSignature({ appSecret: secret, header: header.toUpperCase().replace("SHA256=", "sha256="), body }), true, "hex case does not matter");
  assert.equal(verifyMetaSignature({ appSecret: "wrong", header, body }), false);
  assert.equal(verifyMetaSignature({ appSecret: secret, header, body: body + "x" }), false);
  assert.equal(verifyMetaSignature({ appSecret: secret, header: header.slice(7), body }), false);
  assert.equal(verifyMetaSignature({ appSecret: secret, header: null, body }), false);
  assert.equal(verifyMetaSignature({ appSecret: "", header, body }), false);
  assert.equal(verifyMetaSignature({ appSecret: secret, header: "sha256=zz", body }), false);
});

/* ───────── WhatsApp ───────── */

const wrap = (value: Record<string, unknown>) => ({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550783881", phone_number_id: "106540352242922" }, ...value } }] }] });

test("WhatsApp: incoming text message with contact name", () => {
  const { messages, statuses } = parseWhatsAppPayload(
    wrap({ contacts: [{ profile: { name: "Sheena Nelson" }, wa_id: "16505551234" }], messages: [{ from: "16505551234", id: "wamid.A", timestamp: "1749416383", type: "text", text: { body: "Does it come in another color?" } }] }),
  );
  assert.equal(statuses.length, 0);
  assert.equal(messages.length, 1);
  assert.deepEqual({ ...messages[0], at: messages[0].at.getTime() }, { phoneNumberId: "106540352242922", from: "16505551234", name: "Sheena Nelson", id: "wamid.A", at: 1749416383_000, text: "Does it come in another color?" });
  assert.equal(waPhone("16505551234"), "+16505551234");
  assert.equal(waPhone("abc"), "");
});

test("WhatsApp: buttons, interactive replies, media and locations become readable text", () => {
  const { messages } = parseWhatsAppPayload(
    wrap({
      messages: [
        { from: "1", id: "b", timestamp: "1", type: "button", button: { text: "Yes please" } },
        { from: "1", id: "i", timestamp: "1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "x", title: "Track order" } } },
        { from: "1", id: "m", timestamp: "1", type: "image", image: { id: "img", caption: "Damaged box" } },
        { from: "1", id: "l", timestamp: "1", type: "location", location: { latitude: 12.9, longitude: 77.6, name: "Home" } },
        { from: "1", id: "e", timestamp: "1", type: "text", text: { body: "   " } },
      ],
    }),
  );
  assert.deepEqual(
    messages.map((m) => m.text),
    ["Yes please", "Track order", "[image received — open WhatsApp to view]\nDamaged box", "📍 Location: Home (12.9, 77.6)"],
  );
});

test("WhatsApp: delivery statuses, with the first error", () => {
  const { messages, statuses } = parseWhatsAppPayload(
    wrap({
      statuses: [
        { id: "wamid.S1", status: "delivered", timestamp: "1", recipient_id: "919800000000" },
        { id: "wamid.S2", status: "failed", timestamp: "1", recipient_id: "919800000000", errors: [{ code: 131047, title: "Re-engagement message" }] },
      ],
    }),
  );
  assert.equal(messages.length, 0);
  assert.deepEqual(statuses, [
    { phoneNumberId: "106540352242922", id: "wamid.S1", status: "delivered", recipient: "919800000000", error: null },
    { phoneNumberId: "106540352242922", id: "wamid.S2", status: "failed", recipient: "919800000000", error: "Re-engagement message" },
  ]);
});

test("WhatsApp: malformed or foreign payloads yield nothing", () => {
  for (const bad of [null, "x", {}, { object: "page", entry: [] }, { object: "whatsapp_business_account" }, { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: {} }] }] }, wrap({ messages: [{ from: "1", type: "text" }] })]) {
    const r = parseWhatsAppPayload(bad);
    assert.equal(r.messages.length + r.statuses.length, 0);
  }
  const noPhone = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: {}, messages: [{ from: "1", id: "a", timestamp: "1", type: "text", text: { body: "hi" } }] } }] }] };
  assert.equal(parseWhatsAppPayload(noPhone).messages.length, 0);
});

test("WhatsApp 24-hour customer-service window", () => {
  const last = new Date("2026-11-30T10:00:00Z");
  assert.equal(WHATSAPP_WINDOW_MS, 86_400_000);
  assert.equal(whatsappWindowOpen(last, new Date("2026-11-30T10:00:01Z")), true);
  assert.equal(whatsappWindowOpen(last, new Date("2026-12-01T09:59:59Z")), true);
  assert.equal(whatsappWindowOpen(last, new Date("2026-12-01T10:00:00Z")), false, "closed exactly at 24h");
  assert.equal(whatsappWindowOpen(last, new Date("2026-12-02T10:00:00Z")), false);
  assert.equal(whatsappWindowOpen(null), false, "no inbound message yet");
  assert.equal(whatsappWindowClosesAt(last).toISOString(), "2026-12-01T10:00:00.000Z");
  assert.match(whatsappSendError(131047, null), /24 hours/);
  assert.match(whatsappSendError(190, "x"), /access token/);
  assert.match(whatsappSendError(1, "boom"), /boom/);
});

/* ───────── digest schedule ───────── */

const sub = (o: Partial<Parameters<typeof isDigestDue>[0]> = {}) => ({ frequency: "weekly" as const, weekday: 1, dayOfMonth: 1, active: true, lastSentAt: null, createdAt: new Date("2026-10-01T00:00:00Z"), ...o });
const IST = "Asia/Kolkata";

test("digest: daily is due once per local day", () => {
  const s = sub({ frequency: "daily", lastSentAt: new Date("2026-11-30T01:00:00Z") });
  assert.equal(isDigestDue(s, new Date("2026-12-01T01:00:00Z"), IST), true);
  assert.equal(isDigestDue({ ...s, lastSentAt: new Date("2026-12-01T01:00:00Z") }, new Date("2026-12-01T13:00:00Z"), IST), false);
});

test("digest: weekly fires on the chosen weekday and is caught up if the cron missed it", () => {
  // 2026-12-01 is a Tuesday; Monday was 2026-11-30.
  const s = sub({ weekday: 1, lastSentAt: new Date("2026-11-23T01:00:00Z") });
  assert.equal(isDigestDue(s, new Date("2026-11-30T01:00:00Z"), IST), true, "Monday");
  assert.equal(isDigestDue({ ...s, lastSentAt: new Date("2026-11-30T01:00:00Z") }, new Date("2026-11-30T20:00:00Z"), IST), false, "already sent Monday");
  assert.equal(isDigestDue({ ...s, lastSentAt: new Date("2026-11-30T01:00:00Z") }, new Date("2026-12-01T01:00:00Z"), IST), false, "Tuesday: wait for next Monday");
  assert.equal(isDigestDue(s, new Date("2026-12-01T01:00:00Z"), IST), true, "missed Monday, catch up Tuesday");
  assert.equal(isDigestDue({ ...s, lastSentAt: new Date("2026-11-30T01:00:00Z") }, new Date("2026-12-07T01:00:00Z"), IST), true, "next Monday");
});

test("digest: monthly day, capped to the month length", () => {
  assert.equal(lastScheduledYmd({ frequency: "monthly", weekday: 1, dayOfMonth: 15 }, "2026-12-20"), "2026-12-15");
  assert.equal(lastScheduledYmd({ frequency: "monthly", weekday: 1, dayOfMonth: 15 }, "2026-12-10"), "2026-11-15");
  assert.equal(lastScheduledYmd({ frequency: "monthly", weekday: 1, dayOfMonth: 15 }, "2026-01-10"), "2025-12-15");
  assert.equal(lastScheduledYmd({ frequency: "monthly", weekday: 1, dayOfMonth: 28 }, "2027-02-28"), "2027-02-28");
  const s = sub({ frequency: "monthly", dayOfMonth: 1, lastSentAt: new Date("2026-11-01T01:00:00Z") });
  assert.equal(isDigestDue(s, new Date("2026-11-20T01:00:00Z"), IST), false);
  assert.equal(isDigestDue(s, new Date("2026-12-01T01:00:00Z"), IST), true);
});

test("digest: a new subscription does not fire the day it was created, only at its next slot", () => {
  const created = new Date("2026-12-01T07:00:00Z"); // Tuesday
  const daily = sub({ frequency: "daily", createdAt: created });
  assert.equal(isDigestDue(daily, new Date("2026-12-01T10:00:00Z"), IST), false);
  assert.equal(isDigestDue(daily, new Date("2026-12-02T01:00:00Z"), IST), true);
  const weekly = sub({ weekday: 3, createdAt: created }); // Wednesday
  assert.equal(isDigestDue(weekly, new Date("2026-12-01T10:00:00Z"), IST), false);
  assert.equal(isDigestDue(weekly, new Date("2026-12-02T01:00:00Z"), IST), true);
});

test("digest: paused subscriptions never fire; schedule is evaluated in the workspace time zone", () => {
  assert.equal(isDigestDue(sub({ frequency: "daily", active: false }), new Date("2026-12-05T01:00:00Z"), IST), false);
  // 20:00 UTC on Nov 30 is already Dec 1 in Dubai and Kolkata, still Nov 30 in New York.
  assert.equal(localYmd(new Date("2026-11-30T20:00:00Z"), "Asia/Dubai"), "2026-12-01");
  assert.equal(localYmd(new Date("2026-11-30T20:00:00Z"), "America/New_York"), "2026-11-30");
  assert.equal(localYmd(new Date("2026-11-30T20:00:00Z"), "Not/AZone"), "2026-11-30");
  assert.equal(periodDaysFor("daily"), 1);
  assert.equal(periodDaysFor("weekly"), 7);
  assert.equal(periodDaysFor("monthly"), 30);
  assert.deepEqual(parseReportModules('["crm","bogus","helpdesk"]'), ["crm", "helpdesk"]);
  assert.deepEqual(parseReportModules("not json"), []);
});

/* ───────── quote e-signature ───────── */

test("signature path: accepts a real polyline, rejects injection, dots and out-of-canvas points", () => {
  const good = "M 40 130 L 52 96 66 70 80 104 92 138 108 92";
  assert.equal(normalizeSignaturePath(good), good);
  assert.equal(normalizeSignaturePath("M40 130L52 96 66 70 80 104 92 138 108 92"), good, "compact form is normalised");
  assert.equal(normalizeSignaturePath('M 0 0" onload="alert(1) L 1 1 2 2 3 3'), null);
  assert.equal(normalizeSignaturePath("M 10 10 L 11 11"), null, "too few points");
  assert.equal(normalizeSignaturePath("M 10 10 L 11 11 12 12 13 13 14 14 15 15"), null, "too small to be a signature");
  assert.equal(normalizeSignaturePath("M 40 130 L 52 96 66 70 80 104 92 138 9999 92"), null, "outside the canvas");
  assert.equal(normalizeSignaturePath("L 40 130 52 96 66 70 80 104 92 138 108 92"), null, "must start with M");
  assert.equal(normalizeSignaturePath("M 40 130 L 52 96 66 70 80 104 92"), null, "odd coordinate count");
  assert.equal(normalizeSignaturePath("M 1 1 L " + "5 5 ".repeat(6000)), null, "size limit");
  assert.equal(normalizeSignaturePath(""), null);
  assert.equal(normalizeSignaturePath(null), null);
});

test("signing link state: revoked, expired, wrong status and finished links", () => {
  const base = { revokedAt: null, quoteStatus: "sent", validUntil: "2026-12-31", today: "2026-12-01", decision: null as "accepted" | "declined" | null };
  assert.equal(signLinkState(base), "ready");
  assert.equal(signLinkState({ ...base, validUntil: "2026-12-01" }), "ready", "valid through its last day");
  assert.equal(signLinkState({ ...base, validUntil: "2026-11-30" }), "expired");
  assert.equal(signLinkState({ ...base, revokedAt: new Date() }), "revoked");
  assert.equal(signLinkState({ ...base, quoteStatus: "draft" }), "unavailable");
  assert.equal(signLinkState({ ...base, quoteStatus: "accepted" }), "unavailable");
  assert.equal(signLinkState({ ...base, decision: "accepted", quoteStatus: "accepted" }), "signed");
  assert.equal(signLinkState({ ...base, decision: "declined", quoteStatus: "declined", revokedAt: new Date() }), "declined");
  assert.equal(signLinkState({ ...base, decision: "accepted", quoteStatus: "invoiced" }), "signed", "still signed once invoiced");
  assert.equal(signLinkState({ ...base, decision: "accepted", quoteStatus: "draft" }), "unavailable", "revised after signing");
});

test("quote document hash changes with any commercial change and is stable otherwise", () => {
  const q = { number: "QT-0001", customerName: "Acme", issueDate: "2026-12-01", validUntil: "2026-12-31", subtotal: 1000, taxTotal: 180, total: 1180, terms: null };
  const lines = [{ description: "Work", quantity: 1, unitPrice: 1000, discountPercent: 0, taxRate: 18, amount: 1000, taxAmount: 180 }];
  const h = quoteDocumentHash(q, lines);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(quoteDocumentHash({ ...q }, lines.map((l) => ({ ...l }))), h);
  assert.notEqual(quoteDocumentHash({ ...q, total: 1181 }, lines), h);
  assert.notEqual(quoteDocumentHash(q, [{ ...lines[0], quantity: 2 }]), h);
  assert.equal(describeUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/124.0 Safari/537.36"), "Chrome on Windows");
  assert.equal(describeUserAgent(null), "Unknown device");
});
