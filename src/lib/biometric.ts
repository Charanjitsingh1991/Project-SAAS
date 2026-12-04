import { createHash, randomBytes } from "node:crypto";
import { toMinutes } from "./shifts";

/*
 * Pure biometric-attendance helpers (parsing, normalising, folding punches into days).
 * Punch times are wall-clock "YYYY-MM-DD HH:MM:SS" in the workspace timezone — what terminals report.
 */

export const SECRET_PREFIX = "hrmdev_";
export const MAX_PUNCHES_PER_REQUEST = 5000;
/** A second scan this close to the first is a double-tap, not a check-out. */
export const MIN_CHECKOUT_GAP_MINUTES = 2;
/** After an overnight shift ends, early-morning punches up to this many minutes later still belong to it. */
export const OVERNIGHT_TAIL_MINUTES = 360;

export function generateDeviceSecret() {
  return `${SECRET_PREFIX}${randomBytes(24).toString("hex")}`;
}

export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

export const secretHint = (secret: string) => `…${secret.slice(-4)}`;

export type ParsedPunch = { pin: string; time: string; state: number | null; verify: number | null };

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;
const DMY = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

const pad = (n: number | string, w = 2) => String(n).padStart(w, "0");

function validWall(y: number, mo: number, d: number, h: number, mi: number, s: number) {
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 59) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

/** Wall-clock "YYYY-MM-DD HH:MM:SS" of an instant in an IANA timezone. */
export function wallClockIn(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

/**
 * Normalises a punch timestamp to workspace wall-clock "YYYY-MM-DD HH:MM:SS".
 * Accepts "YYYY-MM-DD HH:MM[:SS]", ISO with Z/offset (converted into the workspace timezone) and DD/MM/YYYY HH:MM[:SS].
 * Returns null when it can't be read.
 */
export function normalizePunchTime(input: string, timeZone: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (HAS_OFFSET.test(s) && /^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : wallClockIn(new Date(t), timeZone);
  }
  let m = WALL_CLOCK.exec(s);
  if (m) {
    const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number);
    return validWall(y, mo, d, h, mi, sec) ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${pad(sec)}` : null;
  }
  m = DMY.exec(s);
  if (m) {
    const [d, mo, y, h, mi, sec] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number);
    return validWall(y, mo, d, h, mi, sec) ? `${y}-${pad(mo)}-${pad(d)} ${pad(h)}:${pad(mi)}:${pad(sec)}` : null;
  }
  return null;
}

export type ParseResult = { punches: ParsedPunch[]; invalid: number };

const intOrNull = (v: string | undefined) => (v !== undefined && /^-?\d+$/.test(v.trim()) ? Number(v) : null);

/**
 * Parses an ADMS `table=ATTLOG` body: one punch per line, tab-separated
 * `PIN  YYYY-MM-DD HH:MM:SS  status  verify  workcode ...` (status 0 = check-in, 1 = check-out, … ; verify 1 = fingerprint, 15 = face, …).
 * Space-separated lines are tolerated; unreadable lines are counted, not fatal.
 */
export function parseAttlog(body: string, timeZone = "UTC"): ParseResult {
  const punches: ParsedPunch[] = [];
  let invalid = 0;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, "").trim();
    if (!line) continue;
    let pin: string | undefined;
    let time: string | undefined;
    let rest: string[] = [];
    if (line.includes("\t")) {
      const f = line.replace(/^ATTLOG\s+/i, "").split("\t").map((x) => x.trim());
      [pin, time, ...rest] = f;
    } else {
      const m = /^(?:ATTLOG\s+)?(\S+)\s+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s*(.*)$/.exec(line);
      if (m) {
        pin = m[1];
        time = m[2];
        rest = m[3].split(/\s+/).filter(Boolean);
      }
    }
    const t = pin && time ? normalizePunchTime(time, timeZone) : null;
    if (!pin || !t || pin.length > 40) {
      invalid += 1;
      continue;
    }
    punches.push({ pin, time: t, state: intOrNull(rest[0]), verify: intOrNull(rest[1]) });
  }
  return { punches, invalid };
}

/** Punch rows from a CSV (already header-keyed by parseCsv): columns pin/user_id/employee_id/biometric_id + timestamp or date + time. */
export function punchesFromCsvRows(rows: Record<string, string>[], timeZone: string): ParseResult {
  const punches: ParsedPunch[] = [];
  let invalid = 0;
  for (const r of rows) {
    const pin = (r.pin ?? r.user_id ?? r.userid ?? r.biometric_id ?? r.employee_id ?? r.emp_code ?? "").trim();
    const stamp = r.timestamp ?? r.datetime ?? r.date_time ?? r.punch_time ?? r.time_stamp ?? (r.date && r.time ? `${r.date} ${r.time}` : "");
    const time = normalizePunchTime(stamp ?? "", timeZone);
    if (!pin || pin.length > 40 || !time) {
      invalid += 1;
      continue;
    }
    punches.push({ pin, time, state: intOrNull(r.status ?? r.state), verify: intOrNull(r.verify ?? r.verify_mode) });
  }
  return { punches, invalid };
}

/** JSON push API body → punches. Accepts `{ punches: [...] }`, `{ records: [...] }` or a bare array; items use pin|userId|employeeCode and timestamp|time. */
export function punchesFromJson(body: unknown, timeZone: string): ParseResult {
  const list = Array.isArray(body) ? body : Array.isArray((body as { punches?: unknown })?.punches) ? (body as { punches: unknown[] }).punches : Array.isArray((body as { records?: unknown })?.records) ? (body as { records: unknown[] }).records : null;
  if (!list) return { punches: [], invalid: 0 };
  const punches: ParsedPunch[] = [];
  let invalid = 0;
  for (const it of list) {
    const o = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    const pinRaw = o.pin ?? o.userId ?? o.user_id ?? o.employeeCode ?? o.employee_code ?? o.biometricId;
    const stamp = o.timestamp ?? o.time ?? o.punchTime ?? o.punch_time ?? o.datetime;
    const pin = typeof pinRaw === "string" || typeof pinRaw === "number" ? String(pinRaw).trim() : "";
    const time = typeof stamp === "string" ? normalizePunchTime(stamp, timeZone) : typeof stamp === "number" ? wallClockIn(new Date(stamp < 1e12 ? stamp * 1000 : stamp), timeZone) : null;
    const state = typeof o.status === "number" ? o.status : typeof o.state === "number" ? o.state : null;
    const verify = typeof o.verify === "number" ? o.verify : typeof o.verifyMode === "number" ? o.verifyMode : null;
    if (!pin || pin.length > 40 || !time) {
      invalid += 1;
      continue;
    }
    punches.push({ pin, time, state, verify });
  }
  return { punches, invalid };
}

export type FoldShift = { startTime: string; endTime: string; overnight: boolean };
export type FoldedDay = { date: string; checkIn: string; checkOut: string | null; punches: number };

const ymdAdd = (ymd: string, n: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/**
 * Folds one employee's punch times into work days: first punch = check-in, last = check-out.
 * A punch in the early hours after an overnight shift belongs to the previous day's shift.
 */
export function foldPunches(times: readonly string[], shiftFor: (date: string) => FoldShift | null): FoldedDay[] {
  const groups = new Map<string, string[]>();
  for (const t of [...new Set(times)].sort()) {
    const date = t.slice(0, 10);
    const minute = toMinutes(t.slice(11, 16));
    const prev = ymdAdd(date, -1);
    const ps = shiftFor(prev);
    const day = ps?.overnight && minute <= toMinutes(ps.endTime) + OVERNIGHT_TAIL_MINUTES ? prev : date;
    const g = groups.get(day);
    if (g) g.push(t);
    else groups.set(day, [t]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, g]) => {
      const first = g[0];
      const last = g[g.length - 1];
      const gap = (Date.parse(`${last.replace(" ", "T")}Z`) - Date.parse(`${first.replace(" ", "T")}Z`)) / 60000;
      return { date, checkIn: first.slice(11, 16), checkOut: g.length > 1 && gap >= MIN_CHECKOUT_GAP_MINUTES ? last.slice(11, 16) : null, punches: g.length };
    });
}

/* ───── ZKTeco / eSSL ADMS ("push SDK") responses ───── */

/**
 * Body of `GET /iclock/cdata?SN=…` (device registration / heartbeat). Both the v2.2-style `Stamp`/`OpStamp` and the
 * newer `ATTLOGStamp`/`OPERLOGStamp` keys are sent so mixed firmware fleets work; unknown keys are ignored by devices.
 * `stamp` = the last ATTLOG stamp the device reported ("None" makes it send everything; duplicates are discarded server-side).
 */
export function admsHandshake(sn: string, stamp: string | null) {
  const s = stamp && /^[\w:+-]+$/.test(stamp) ? stamp : "None";
  return [
    `GET OPTION FROM: ${sn}`,
    `ATTLOGStamp=${s}`,
    "OPERLOGStamp=9999",
    "ATTPHOTOStamp=None",
    `Stamp=${s}`,
    "OpStamp=9999",
    "PhotoStamp=None",
    "ErrorDelay=30",
    "Delay=10",
    "TransTimes=00:00;14:05",
    "TransInterval=1",
    "TransFlag=TransData AttLog\tOpLog",
    "Realtime=1",
    "Encrypt=0",
    "",
  ].join("\n");
}

/** Reply to a table POST: `OK:<records processed>` for ATTLOG/OPERLOG, plain `OK` otherwise. */
export const admsAck = (count: number | null) => (count === null ? "OK" : `OK:${count}`);

export function validSerial(sn: string | null | undefined): sn is string {
  return !!sn && /^[A-Za-z0-9._-]{3,64}$/.test(sn);
}

/** A device counts as online when it reported in within the last ten minutes. */
export function deviceOnline(lastSeenAt: Date | null | undefined, active = true) {
  return active && !!lastSeenAt && Date.now() - lastSeenAt.getTime() < 10 * 60_000;
}
