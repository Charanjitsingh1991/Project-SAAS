"use server";

import { refresh } from "next/cache";
import type { FormState } from "@/lib/definitions";
import { clientIp } from "@/lib/throttle";
import { acknowledgePo, markShipped, resolvePortal, updateDelivery, type PortalResult } from "@/lib/vendor-portal";

/*
 * Public vendor portal actions. Authorisation is the secret token in the form: it is re-validated on every call and every
 * purchase order is looked up by (workspace, vendor, id), so a token can never reach another vendor's or workspace's data.
 */

async function portalFor(formData: FormData) {
  const ip = await clientIp();
  const { portal, limited } = await resolvePortal(String(formData.get("token") ?? ""), ip);
  return { portal, limited, ip };
}

const poIdOf = (formData: FormData) => Number(formData.get("poId"));

async function run(formData: FormData, fn: (portal: NonNullable<Awaited<ReturnType<typeof portalFor>>["portal"]>, ip: string, poId: number) => Promise<PortalResult>): Promise<FormState> {
  const { portal, limited, ip } = await portalFor(formData);
  if (limited) return { message: "Too many attempts. Please try again later." };
  if (!portal) return { message: "This link is no longer valid." };
  const poId = poIdOf(formData);
  if (!Number.isInteger(poId) || poId <= 0) return { message: "Purchase order not found." };
  const res = await fn(portal, ip, poId);
  if (res.ok) refresh();
  return res.ok ? { ok: true, message: res.message } : { message: res.message };
}

export async function acknowledgeAction(_: FormState, formData: FormData): Promise<FormState> {
  return run(formData, (portal, ip, poId) => acknowledgePo(portal, ip, poId));
}

export async function deliveryAction(_: FormState, formData: FormData): Promise<FormState> {
  return run(formData, (portal, ip, poId) => updateDelivery(portal, ip, poId, { date: formData.get("date"), notes: formData.get("notes") }));
}

export async function shipAction(_: FormState, formData: FormData): Promise<FormState> {
  return run(formData, (portal, ip, poId) => {
    const quantities: Record<number, unknown> = {};
    for (const [k, v] of formData.entries()) {
      const m = /^q_(\d+)$/.exec(k);
      if (m) quantities[Number(m[1])] = v;
    }
    return markShipped(portal, ip, poId, { carrier: formData.get("carrier"), trackingNo: formData.get("trackingNo"), note: formData.get("note"), quantities });
  });
}
