import { admsAck, admsHandshake, parseAttlog, validSerial } from "@/lib/biometric";
import { clientIp, MAX_BODY_BYTES, plain, readLimited } from "@/lib/biometric-http";
import { deviceBySerial, hrmEnabledFor, ingestPunches, touchDevice } from "@/lib/biometric-data";

/*
 * ZKTeco / eSSL "ADMS" push endpoint. The terminal initiates everything (Cloud Server / ADMS settings point at this host):
 *   GET  /iclock/cdata?SN=…&options=all  → registration + option block
 *   POST /iclock/cdata?SN=…&table=ATTLOG → tab-separated punch lines, answered with "OK:<n>"
 * The device is identified by its serial number, registered in a workspace under HRM → Attendance → Biometric.
 * This path is deliberately outside the proxy matcher: devices carry no session cookie.
 */

const snOf = (url: URL) => url.searchParams.get("SN") ?? url.searchParams.get("sn");

export async function GET(req: Request) {
  const sn = snOf(new URL(req.url));
  if (!validSerial(sn)) return plain("ERROR: SN required", 400);
  const dev = await deviceBySerial(sn);
  if (!dev || !hrmEnabledFor(dev.org)) return plain("ERROR: Unknown device", 404);
  await touchDevice(dev.device.id, clientIp(req));
  return plain(admsHandshake(sn, dev.device.attlogStamp));
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  const sn = snOf(url);
  if (!validSerial(sn)) return plain("ERROR: SN required", 400);
  const dev = await deviceBySerial(sn);
  if (!dev || !hrmEnabledFor(dev.org)) return plain("ERROR: Unknown device", 404);

  const body = await readLimited(req, MAX_BODY_BYTES);
  if (body === null) return plain("ERROR: Payload too large", 413);

  const table = (url.searchParams.get("table") ?? "").toUpperCase();
  if (table === "ATTLOG") {
    const { punches } = parseAttlog(body, dev.org.timezone);
    await ingestPunches(dev, punches, "adms");
    await touchDevice(dev.device.id, clientIp(req), url.searchParams.get("Stamp"));
    return plain(admsAck(punches.length));
  }
  // OPERLOG (user/operation records), photos and the rest are acknowledged but not stored.
  await touchDevice(dev.device.id, clientIp(req));
  return plain(table === "OPERLOG" ? admsAck(body.split(/\r?\n/).filter(Boolean).length) : admsAck(null));
}
