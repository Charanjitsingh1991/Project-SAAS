import type { Metadata } from "next";
import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { ActionForm, Input, Select, SubmitButton } from "@/components/app/forms";
import { Badge, Card, PageHeader } from "@/components/app/ui";
import { db, schema } from "@/db";
import { digestModules, MODULE_TITLES } from "@/lib/digest";
import { formatDate } from "@/lib/format";
import { describeSchedule, parseReportModules, WEEKDAYS } from "@/lib/report-schedule";
import { requireWorkspace } from "@/lib/tenancy";
import { saveReportAction, sendTestReportAction } from "./actions";

export const metadata: Metadata = { title: "Scheduled reports" };

export default async function ReportsPage() {
  const ws = await requireWorkspace();
  const [sub] = await db
    .select()
    .from(schema.reportSubscriptions)
    .where(and(eq(schema.reportSubscriptions.orgId, ws.org.id), eq(schema.reportSubscriptions.userId, ws.user.id)))
    .limit(1);
  const modules = digestModules(ws.org, ws.role);
  const picked = sub ? parseReportModules(sub.modules) : modules;

  return (
    <>
      <PageHeader
        title="Scheduled reports"
        description="An email digest of KPIs and insights for the modules you can access. Sent in the early morning (workspace time zone) from the daily job."
        actions={
          <Link href="/app/analytics" className="text-sm text-ink-soft hover:text-ink">
            Back to analytics
          </Link>
        }
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Your subscription" actions={sub?.active ? <Badge tone="mint">Active</Badge> : <Badge>Not subscribed</Badge>}>
          {modules.length === 0 ? (
            <p className="text-sm text-ink-soft">None of the modules in this workspace are available to your role, so there is nothing to report on.</p>
          ) : (
            <ActionForm action={saveReportAction} resetOnSuccess={false} className="space-y-4">
              <Select label="How often" name="frequency" options={["daily", "weekly", "monthly"]} defaultValue={sub?.frequency ?? "weekly"} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Select label="Weekday (weekly reports)" name="weekday" options={WEEKDAYS.map((d, i) => ({ value: i, label: d }))} defaultValue={String(sub?.weekday ?? 1)} />
                <Input label="Day of month (monthly reports, 1–28)" name="dayOfMonth" type="number" min={1} max={28} defaultValue={sub?.dayOfMonth ?? 1} />
              </div>
              <fieldset>
                <legend className="mb-1.5 text-xs font-medium text-ink-soft">Include</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {modules.map((m) => (
                    <label key={m} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="modules" value={m} defaultChecked={picked.includes(m)} /> {MODULE_TITLES[m]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" name="active" defaultChecked={sub?.active ?? true} /> Email me this report at {ws.user.email}
              </label>
              <SubmitButton>Save subscription</SubmitButton>
            </ActionForm>
          )}
          {sub && (
            <p className="mt-4 border-t border-line pt-3 text-xs text-ink-mute">
              {sub.active ? `Sent ${describeSchedule(sub)}.` : "Paused."} {sub.lastSentAt ? `Last sent ${formatDate(sub.lastSentAt)}.` : "Nothing sent yet."}
              {sub.lastError ? ` Last attempt failed: ${sub.lastError}` : ""}
            </p>
          )}
        </Card>

        <Card title="Send me a test now">
          <p className="mb-3 text-sm text-ink-soft">Emails the report to {ws.user.email} right away, using your saved settings (or weekly with every module if you haven&apos;t saved yet). Scheduled sending is unaffected.</p>
          <ActionForm action={sendTestReportAction} resetOnSuccess={false}>
            <SubmitButton variant="outline">Send me a test now</SubmitButton>
          </ActionForm>
          <p className="mt-4 text-xs text-ink-mute">Each report only contains modules your role can open and your plan includes. Daily reports cover the last day, weekly the last 7 days, monthly the last 30.</p>
        </Card>
      </div>
    </>
  );
}
