import { validSerial } from "@/lib/biometric";
import { clientIp, plain } from "@/lib/biometric-http";
import { deviceBySerial, hrmEnabledFor, touchDevice } from "@/lib/biometric-data";

/** Command poll: devices ask every few seconds whether the server has work for them. We never queue commands, so the answer is always "OK". */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const sn = url.searchParams.get("SN") ?? url.searchParams.get("sn");
  if (!validSerial(sn)) return plain("ERROR: SN required", 400);
  const dev = await deviceBySerial(sn);
  if (!dev || !hrmEnabledFor(dev.org)) return plain("ERROR: Unknown device", 404);
  await touchDevice(dev.device.id, clientIp(req));
  return plain("OK");
}
