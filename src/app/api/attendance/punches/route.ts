import { punchesFromJson, MAX_PUNCHES_PER_REQUEST } from "@/lib/biometric";
import { MAX_BODY_BYTES, clientIp, readLimited } from "@/lib/biometric-http";
import { deviceBySecret, hrmEnabledFor, ingestPunches, touchDevice } from "@/lib/biometric-data";

/**
 * Generic punch push for vendors/middleware.
 *   POST /api/attendance/punches   Authorization: Bearer <device secret>
 *   { "punches": [{ "pin": "1001", "timestamp": "2026-12-01T09:02:11+05:30", "status": 0 }] }
 * Timestamps with an offset/Z are converted to the workspace timezone; bare "YYYY-MM-DD HH:MM[:SS]" is taken as workspace local time.
 * The secret identifies the device, so a request can only ever write to the workspace that device belongs to.
 */
export async function POST(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const secret = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
  const dev = secret ? await deviceBySecret(secret) : null;
  if (!dev || !hrmEnabledFor(dev.org)) return Response.json({ ok: false, error: "Invalid or inactive device secret." }, { status: 401 });

  const raw = await readLimited(req, MAX_BODY_BYTES);
  if (raw === null) return Response.json({ ok: false, error: "Payload too large." }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ ok: false, error: "Body must be JSON." }, { status: 400 });
  }
  const { punches, invalid } = punchesFromJson(body, dev.org.timezone);
  if (!punches.length) return Response.json({ ok: false, error: "No valid punches. Expected { punches: [{ pin, timestamp }] }.", invalid }, { status: 400 });
  if (punches.length > MAX_PUNCHES_PER_REQUEST) return Response.json({ ok: false, error: `Send at most ${MAX_PUNCHES_PER_REQUEST} punches per request.` }, { status: 413 });

  const res = await ingestPunches(dev, punches, "api");
  await touchDevice(dev.device.id, clientIp(req));
  return Response.json({ ok: true, ...res, invalid });
}
