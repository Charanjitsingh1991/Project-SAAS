import "server-only";

/** ADMS devices expect bare text/plain bodies; no caching, no HTML wrappers. */
export function plain(body: string, status = 200) {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

export function clientIp(req: Request) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null;
}

/** Reads a request body as text, refusing anything larger than `max` bytes (null when too large). */
export async function readLimited(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > max) return null;
  const text = await req.text();
  return text.length > max ? null : text;
}

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
