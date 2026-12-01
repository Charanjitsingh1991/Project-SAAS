"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { db, schema } from "@/db";
import { ctxOf, logActivity } from "@/lib/activity";
import { generateDeviceSecret, hashSecret, MAX_PUNCHES_PER_REQUEST, punchesFromCsvRows, secretHint, validSerial } from "@/lib/biometric";
import { ingestPunches } from "@/lib/biometric-data";
import { CSV_MAX_BYTES, CSV_MAX_ROWS, parseCsv } from "@/lib/csv";
import type { FormState } from "@/lib/definitions";
import { requireWorkspace } from "@/lib/tenancy";

const secretMessage = (secret: string) => `Secret key (copy it now — it is shown only once): ${secret}`;

export async function addDevice(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "hrm" });
  const name = String(fd.get("name") ?? "").trim();
  const serial = String(fd.get("serialNumber") ?? "").trim();
  const errors: Record<string, string[]> = {};
  if (name.length < 2 || name.length > 80) errors.name = ["Enter a device name."];
  if (!validSerial(serial)) errors.serialNumber = ["Enter the serial number printed on the device (letters, digits, - . _)."];
  if (Object.keys(errors).length) return { errors };
  const [taken] = await db.select({ id: schema.attendanceDevices.id }).from(schema.attendanceDevices).where(eq(schema.attendanceDevices.serialNumber, serial)).limit(1);
  if (taken) return { errors: { serialNumber: ["This serial number is already registered."] } };
  const secret = generateDeviceSecret();
  const [row] = await db
    .insert(schema.attendanceDevices)
    .values({ orgId: ws.org.id, name, serialNumber: serial, secretHash: hashSecret(secret), secretHint: secretHint(secret) })
    .returning({ id: schema.attendanceDevices.id });
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "attendance_device", entityId: row.id, action: "created", summary: `Registered attendance device ${name} (${serial})` });
  refresh();
  return { ok: true, message: `Device added. ${secretMessage(secret)}` };
}

export async function regenerateDeviceSecret(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "hrm" });
  const id = Number(fd.get("id"));
  const [device] = await db.select().from(schema.attendanceDevices).where(and(eq(schema.attendanceDevices.id, id), eq(schema.attendanceDevices.orgId, ws.org.id))).limit(1);
  if (!device) return { message: "Device not found." };
  const secret = generateDeviceSecret();
  await db
    .update(schema.attendanceDevices)
    .set({ secretHash: hashSecret(secret), secretHint: secretHint(secret) })
    .where(and(eq(schema.attendanceDevices.id, device.id), eq(schema.attendanceDevices.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "attendance_device", entityId: device.id, action: "secret_rotated", summary: `Rotated secret of ${device.name}` });
  refresh();
  return { ok: true, message: `New key generated; the old one no longer works. ${secretMessage(secret)}` };
}

export async function toggleDevice(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const id = Number(fd.get("id"));
  const [device] = await db.select().from(schema.attendanceDevices).where(and(eq(schema.attendanceDevices.id, id), eq(schema.attendanceDevices.orgId, ws.org.id))).limit(1);
  if (!device) return;
  await db.update(schema.attendanceDevices).set({ active: !device.active }).where(and(eq(schema.attendanceDevices.id, device.id), eq(schema.attendanceDevices.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "attendance_device", entityId: device.id, action: device.active ? "disabled" : "enabled", summary: `${device.active ? "Disabled" : "Enabled"} device ${device.name}` });
  refresh();
}

export async function deleteDevice(fd: FormData) {
  const ws = await requireWorkspace({ module: "hrm" });
  const id = Number(fd.get("id"));
  const [device] = await db.select().from(schema.attendanceDevices).where(and(eq(schema.attendanceDevices.id, id), eq(schema.attendanceDevices.orgId, ws.org.id))).limit(1);
  if (!device) return;
  await db.delete(schema.attendanceDevices).where(and(eq(schema.attendanceDevices.id, device.id), eq(schema.attendanceDevices.orgId, ws.org.id)));
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "attendance_device", entityId: device.id, action: "deleted", summary: `Removed device ${device.name} and its punch log` });
  refresh();
}

/** Imports a punch-log CSV (pin + timestamp columns) as if the chosen device had pushed it. */
export async function importPunchesCsv(_: FormState, fd: FormData): Promise<FormState> {
  const ws = await requireWorkspace({ module: "hrm" });
  const deviceId = Number(fd.get("deviceId"));
  const [device] = await db.select().from(schema.attendanceDevices).where(and(eq(schema.attendanceDevices.id, deviceId), eq(schema.attendanceDevices.orgId, ws.org.id))).limit(1);
  if (!device) return { errors: { deviceId: ["Choose the device these punches came from."] } };

  const file = fd.get("file");
  let text = "";
  if (file instanceof File && file.size > 0) {
    if (file.size > CSV_MAX_BYTES) return { message: "That file is larger than 2 MiB. Split it and import in parts." };
    text = await file.text();
  } else text = String(fd.get("csv") ?? "");
  if (!text.trim()) return { message: "Choose a CSV file or paste its contents." };

  const { headers, rows } = parseCsv(text);
  if (rows.length === 0) return { message: "The CSV has no data rows." };
  if (rows.length > Math.min(CSV_MAX_ROWS * 5, MAX_PUNCHES_PER_REQUEST)) return { message: `Import at most ${Math.min(CSV_MAX_ROWS * 5, MAX_PUNCHES_PER_REQUEST)} rows at a time.` };
  const known = ["pin", "user_id", "userid", "biometric_id", "employee_id", "emp_code"];
  if (!headers.some((h) => known.includes(h)) || !headers.some((h) => ["timestamp", "datetime", "date_time", "punch_time", "time_stamp", "date"].includes(h))) {
    return { message: "Columns not recognised. Use a header row like: pin,timestamp (or pin,date,time)." };
  }
  const { punches, invalid } = punchesFromCsvRows(rows, ws.org.timezone);
  if (!punches.length) return { message: `No valid punches found (${invalid} unreadable row(s)). Timestamps look like 2026-12-01 09:02:11 or 01/12/2026 09:02.` };

  const res = await ingestPunches({ device, org: ws.org }, punches, "csv");
  await logActivity(ctxOf(ws), { module: "hrm", entityType: "attendance_device", entityId: device.id, action: "csv_import", summary: `Imported ${res.stored} punch(es) from CSV for ${device.name}` });
  refresh();
  return {
    ok: true,
    message: `Imported ${res.stored} new punch(es) · ${res.duplicates} already present · ${res.unmatched} with no matching biometric ID${invalid ? ` · ${invalid} unreadable row(s)` : ""}. ${res.daysUpdated} attendance day(s) updated.`,
  };
}
