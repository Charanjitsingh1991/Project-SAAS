import Link from "next/link";
import { and, count, desc, eq, isNull, ne } from "drizzle-orm";
import { ActionButton, ActionForm, Input, SubmitButton } from "@/components/app/forms";
import { Badge, Card, EmptyState, Stat, Table, Td, Th } from "@/components/app/ui";
import { db, schema } from "@/db";
import { timeAgo } from "@/lib/format";
import { appOrigin } from "@/lib/url";
import { addDevice, deleteDevice, importPunchesCsv, regenerateDeviceSecret, toggleDevice } from "../biometric-actions";

const STATE_LABEL: Record<number, string> = { 0: "In", 1: "Out", 2: "Break out", 3: "Break in", 4: "OT in", 5: "OT out" };
const ONLINE_MS = 10 * 60_000;

const field = "w-full rounded-xl border border-line bg-paper/60 px-3 text-sm outline-none focus:border-ink";

export async function BiometricView({ orgId }: { orgId: number }) {
  const [devices, recent, [unmapped], [unlinked], origin] = await Promise.all([
    db.select().from(schema.attendanceDevices).where(eq(schema.attendanceDevices.orgId, orgId)).orderBy(desc(schema.attendanceDevices.createdAt)),
    db
      .select({ p: schema.attendancePunches, device: schema.attendanceDevices.name, emp: schema.employees.name, code: schema.employees.code })
      .from(schema.attendancePunches)
      .innerJoin(schema.attendanceDevices, eq(schema.attendancePunches.deviceId, schema.attendanceDevices.id))
      .leftJoin(schema.employees, eq(schema.attendancePunches.employeeId, schema.employees.id))
      .where(eq(schema.attendancePunches.orgId, orgId))
      .orderBy(desc(schema.attendancePunches.punchTime), desc(schema.attendancePunches.id))
      .limit(30),
    db.select({ n: count() }).from(schema.employees).where(and(eq(schema.employees.orgId, orgId), ne(schema.employees.status, "exited"), isNull(schema.employees.biometricId))),
    db.select({ n: count() }).from(schema.attendancePunches).where(and(eq(schema.attendancePunches.orgId, orgId), isNull(schema.attendancePunches.employeeId))),
    appOrigin(),
  ]);
  const host = new URL(origin);
  const port = host.port || (host.protocol === "https:" ? "443" : "80");
  const online = devices.filter((d) => d.active && d.lastSeenAt && Date.now() - d.lastSeenAt.getTime() < ONLINE_MS).length;
  const punchCounts = new Map<number, number>();
  if (devices.length) {
    const rows = await db
      .select({ deviceId: schema.attendancePunches.deviceId, n: count() })
      .from(schema.attendancePunches)
      .where(eq(schema.attendancePunches.orgId, orgId))
      .groupBy(schema.attendancePunches.deviceId);
    for (const r of rows) punchCounts.set(r.deviceId, Number(r.n));
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Devices" value={devices.length} hint={`${online} online now`} tone="sky" />
        <Stat label="Employees without a biometric ID" value={Number(unmapped?.n ?? 0)} hint="Set it on the employee's Job tab" tone={Number(unmapped?.n ?? 0) ? "butter" : "card"} />
        <Stat label="Unmatched punches" value={Number(unlinked?.n ?? 0)} hint="Kept; linked once the ID is assigned" tone={Number(unlinked?.n ?? 0) ? "peach" : "card"} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.7fr_1fr]">
        <Card title="Attendance devices">
          {devices.length === 0 ? (
            <EmptyState title="No devices registered">Add your terminal&apos;s serial number to start receiving punches.</EmptyState>
          ) : (
            <div className="space-y-4">
              <Table>
                <thead>
                  <tr>
                    <Th>Device</Th>
                    <Th>Serial</Th>
                    <Th>Last seen</Th>
                    <Th className="text-right">Punches</Th>
                    <Th />
                  </tr>
                </thead>
                <tbody>
                  {devices.map((d) => {
                    const isOnline = d.active && !!d.lastSeenAt && Date.now() - d.lastSeenAt.getTime() < ONLINE_MS;
                    return (
                      <tr key={d.id} className={d.active ? "" : "opacity-50"}>
                        <Td>
                          <span className="font-medium">{d.name}</span>{" "}
                          <Badge tone={!d.active ? "card" : isOnline ? "mint" : "butter"}>{!d.active ? "disabled" : isOnline ? "online" : "idle"}</Badge>
                          <span className="block font-mono text-[10px] text-ink-mute">API key {d.secretHint}</span>
                        </Td>
                        <Td className="font-mono text-xs">{d.serialNumber}</Td>
                        <Td className="whitespace-nowrap">{d.lastSeenAt ? timeAgo(d.lastSeenAt) : "never"}</Td>
                        <Td className="text-right tabular-nums">{punchCounts.get(d.id) ?? 0}</Td>
                        <Td>
                          <div className="flex justify-end gap-1.5">
                            <ActionButton action={toggleDevice} fields={{ id: d.id }}>{d.active ? "Disable" : "Enable"}</ActionButton>
                            <ActionButton action={deleteDevice} fields={{ id: d.id }} confirm={`Remove ${d.name} and its punch log? Attendance already recorded stays.`}>Remove</ActionButton>
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
              <div className="mt-8 space-y-2">
                {devices.map((d) => (
                  <ActionForm key={d.id} action={regenerateDeviceSecret} resetOnSuccess={false} className="flex flex-wrap items-center gap-3 text-sm">
                    <input type="hidden" name="id" value={d.id} />
                    <span className="min-w-40 text-ink-soft">{d.name}</span>
                    <SubmitButton variant="outline" className="h-8 px-3 text-xs">Generate new API key</SubmitButton>
                  </ActionForm>
                ))}
              </div>
            </div>
          )}
        </Card>

        <Card title="Add a device" className="h-fit">
          <ActionForm action={addDevice} resetOnSuccess={false} className="space-y-3">
            <Input label="Name" name="name" placeholder="Main entrance" />
            <Input label="Serial number" name="serialNumber" placeholder="CQK8211260045" autoComplete="off" />
            <SubmitButton>Register device</SubmitButton>
          </ActionForm>
          <p className="mt-3 text-xs text-ink-mute">The API key (for the JSON push API) is shown once after registering.</p>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Connect a ZKTeco / eSSL terminal">
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-soft">
            <li>Register the terminal above using the serial number from its Device Info menu.</li>
            <li>
              On the device open <strong>Menu → Comm. → Cloud Server Setting</strong> (ADMS) and enter:
              <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-xl bg-paper-2 p-3 font-mono text-xs text-ink">
                <dt>Server address</dt>
                <dd>{host.hostname}</dd>
                <dt>Server port</dt>
                <dd>{port}</dd>
                <dt>HTTPS</dt>
                <dd>{host.protocol === "https:" ? "On (only if the firmware supports it)" : "Off"}</dd>
              </dl>
            </li>
            <li>
              Set each employee&apos;s <strong>Biometric ID</strong> (the PIN enrolled on the device) in their profile.
            </li>
            <li>The device reports in within a minute; punches are folded into daily attendance automatically.</li>
          </ol>
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer font-medium">Other vendors / middleware: JSON push API</summary>
            <pre className="mt-2 overflow-x-auto rounded-xl bg-paper-2 p-3 text-[11px] leading-relaxed">{`curl -X POST ${origin}/api/attendance/punches \\
  -H "Authorization: Bearer <device API key>" \\
  -H "Content-Type: application/json" \\
  -d '{"punches":[{"pin":"1001","timestamp":"2026-12-01T09:02:11+05:30","status":0}]}'`}</pre>
            <p className="mt-2 text-xs text-ink-mute">Timestamps without an offset are read as workspace local time. Repeated punches (same device, PIN and time) are ignored.</p>
          </details>
        </Card>

        <Card title="Import punch log (CSV)">
          {devices.length === 0 ? (
            <p className="text-sm text-ink-soft">Register a device first — imported punches are filed under it.</p>
          ) : (
            <ActionForm action={importPunchesCsv} resetOnSuccess={false} className="space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-soft">Device</span>
                <select name="deviceId" className={`${field} h-10`}>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.serialNumber})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-soft">CSV file with columns pin,timestamp (or pin,date,time)</span>
                <input type="file" name="file" accept=".csv,text/csv" className={`${field} py-2`} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-soft">…or paste CSV</span>
                <textarea name="csv" rows={4} spellCheck={false} placeholder={"pin,timestamp\n1001,2026-12-01 09:02:11"} className={`${field} py-2 font-mono text-xs`} />
              </label>
              <SubmitButton>Import punches</SubmitButton>
            </ActionForm>
          )}
        </Card>
      </div>

      <Card title="Recent punches">
        {recent.length === 0 ? (
          <EmptyState title="No punches yet" />
        ) : (
          <Table>
            <thead>
              <tr>
                <Th>Time</Th>
                <Th>Employee</Th>
                <Th>PIN</Th>
                <Th>Type</Th>
                <Th>Device</Th>
                <Th>Via</Th>
              </tr>
            </thead>
            <tbody>
              {recent.map(({ p, device, emp, code }) => (
                <tr key={p.id}>
                  <Td className="whitespace-nowrap font-mono text-xs">{p.punchTime}</Td>
                  <Td>{emp ? <>{emp} <span className="font-mono text-[10px] text-ink-mute">{code}</span></> : <Badge tone="peach">unmapped</Badge>}</Td>
                  <Td className="font-mono text-xs">{p.pin}</Td>
                  <Td>{p.state !== null ? (STATE_LABEL[p.state] ?? `Status ${p.state}`) : "—"}</Td>
                  <Td>{device}</Td>
                  <Td className="uppercase text-ink-mute text-xs">{p.source}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <p className="mt-6 text-xs text-ink-mute">
          Times are workspace local time. Missing a name? <Link href="/app/hrm" className="underline">Open the directory</Link> and set the employee&apos;s biometric ID.
        </p>
      </Card>
    </div>
  );
}
