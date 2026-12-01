/** Pure helpers for quote e-signature (no I/O): signature validation, link state, content hash. */
import { createHash } from "node:crypto";

export const SIGNATURE_W = 600;
export const SIGNATURE_H = 200;
export const MAX_SIGNATURE_PATH = 20_000;

/**
 * Accepts only a compact polyline path ("M x y L x y L x y …") inside the 600×200 canvas and returns it
 * normalised, so it is safe to render as an SVG path attribute. Returns null for anything else.
 */
export function normalizeSignaturePath(raw: string | null | undefined) {
  if (!raw || raw.length > MAX_SIGNATURE_PATH) return null;
  const tokens = raw.match(/[ML]|-?\d+(?:\.\d+)?/g);
  if (!tokens || tokens[0] !== "M" || tokens.join("") !== raw.replace(/\s+/g, "")) return null;
  const nums: number[] = [];
  for (const t of tokens) {
    if (t === "M" || t === "L") continue;
    const n = Number(t);
    if (!Number.isFinite(n) || n < -10 || n > SIGNATURE_W + 10) return null;
    nums.push(n);
  }
  if (nums.length % 2 !== 0) return null;
  const xs = nums.filter((_, i) => i % 2 === 0);
  const ys = nums.filter((_, i) => i % 2 === 1);
  if (ys.some((y) => y > SIGNATURE_H + 10)) return null;
  // Require real ink: enough points spanning a visible area (rejects a dot or a stray click).
  const span = Math.max(...xs) - Math.min(...xs) + (Math.max(...ys) - Math.min(...ys));
  if (xs.length < 6 || span < 40) return null;
  return tokens.join(" ");
}

export type SignLinkState = "ready" | "signed" | "declined" | "revoked" | "expired" | "unavailable";

/** What the public signing page should show for a link. */
export function signLinkState(opts: {
  revokedAt: Date | null;
  quoteStatus: string;
  validUntil: string;
  today: string;
  decision: "accepted" | "declined" | null;
}): SignLinkState {
  if (opts.decision) {
    // A quote revised back to draft after signing no longer matches what was signed: don't present it as signed.
    if (!["accepted", "declined", "invoiced"].includes(opts.quoteStatus)) return "unavailable";
    return opts.decision === "accepted" ? "signed" : "declined";
  }
  if (opts.revokedAt) return "revoked";
  if (opts.quoteStatus !== "sent") return "unavailable";
  if (opts.validUntil < opts.today) return "expired";
  return "ready";
}

/** SHA-256 over the commercial content of a quote, so the signed version can be proven later. */
export function quoteDocumentHash(
  q: { number: string; customerName: string; issueDate: string; validUntil: string; subtotal: number; taxTotal: number; total: number; terms: string | null },
  lines: { description: string; quantity: number; unitPrice: number; discountPercent: number; taxRate: number; amount: number; taxAmount: number }[],
) {
  const body = JSON.stringify({
    q: [q.number, q.customerName, q.issueDate, q.validUntil, q.subtotal, q.taxTotal, q.total, q.terms ?? ""],
    l: lines.map((l) => [l.description, l.quantity, l.unitPrice, l.discountPercent, l.taxRate, l.amount, l.taxAmount]),
  });
  return createHash("sha256").update(body).digest("hex");
}

/** Short browser description from a user agent string, for the audit trail. */
export function describeUserAgent(ua: string | null | undefined) {
  if (!ua) return "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\/|Opera/.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad|iOS/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "unknown OS";
  return `${browser} on ${os}`;
}
