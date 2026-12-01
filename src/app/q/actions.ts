"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import type { FormState } from "@/lib/definitions";
import { formObject } from "@/lib/format";
import { MAX_SIGNATURE_PATH } from "@/lib/quote-signing";
import { finalizeSignature } from "@/lib/quote-sign";
import { clientIpFrom } from "@/lib/email-verification";
import { consume } from "@/lib/throttle";
import { appOrigin } from "@/lib/url";

const fail = (e: z.ZodError): FormState => {
  const errors = z.flattenError(e).fieldErrors as Record<string, string[] | undefined>;
  return { errors, message: Object.values(errors).find((v) => v?.length)?.[0] ?? "Please check the form." };
};

const Token = z.string().min(20).max(80);

const AcceptSchema = z.object({
  token: Token,
  name: z.string().trim().min(2, "Type your full name.").max(120),
  signature: z.string().min(10, "Please draw your signature in the box.").max(MAX_SIGNATURE_PATH, "That signature is too large. Clear it and sign again."),
  consent: z.literal("on", { error: "Please tick the box to confirm." }),
});

const DeclineSchema = z.object({
  token: Token,
  name: z.string().trim().min(2, "Type your full name.").max(120),
  reason: z.string().trim().min(3, "Please tell us why you are declining.").max(1000),
});

async function context() {
  const h = await headers();
  const ip = clientIpFrom(h);
  return { ip, userAgent: h.get("user-agent"), origin: await appOrigin(), allowed: await consume(`quote-sign:${ip}`, 20, 10 * 60_000) };
}

export async function acceptQuoteAction(_: FormState, fd: FormData): Promise<FormState> {
  const p = AcceptSchema.safeParse(formObject(fd));
  if (!p.success) return fail(p.error);
  const c = await context();
  if (!c.allowed) return { message: "Too many attempts. Please wait a few minutes and try again." };
  const res = await finalizeSignature({ token: p.data.token, decision: "accepted", name: p.data.name, signaturePath: p.data.signature, consent: true, ip: c.ip, userAgent: c.userAgent, origin: c.origin });
  if (!res.ok) return { message: res.message };
  refresh();
  return { ok: true, message: "Thank you. Your acceptance has been recorded." };
}

export async function declineQuoteAction(_: FormState, fd: FormData): Promise<FormState> {
  const p = DeclineSchema.safeParse(formObject(fd));
  if (!p.success) return fail(p.error);
  const c = await context();
  if (!c.allowed) return { message: "Too many attempts. Please wait a few minutes and try again." };
  const res = await finalizeSignature({ token: p.data.token, decision: "declined", name: p.data.name, reason: p.data.reason, consent: false, ip: c.ip, userAgent: c.userAgent, origin: c.origin });
  if (!res.ok) return { message: res.message };
  refresh();
  return { ok: true, message: "Your response has been recorded." };
}
