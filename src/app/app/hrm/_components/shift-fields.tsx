import { Input, Select } from "@/components/app/forms";
import type { schema } from "@/db";
import { SHIFT_COLORS } from "@/lib/shifts";

type Shift = typeof schema.shifts.$inferSelect;

export function ShiftFields({ s }: { s?: Shift }) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Input label="Name" name="name" defaultValue={s?.name} placeholder="General" className="sm:col-span-2" />
      <Select label="Colour" name="color" options={[...SHIFT_COLORS]} defaultValue={s?.color ?? "sky"} />
      <Input label="Start" name="startTime" type="time" defaultValue={s?.startTime ?? "09:00"} />
      <Input label="End" name="endTime" type="time" defaultValue={s?.endTime ?? "18:00"} />
      <Input label="Break (min)" name="breakMinutes" type="number" min={0} max={240} defaultValue={s?.breakMinutes ?? 60} />
      <Input label="Grace (min)" name="graceMinutes" type="number" min={0} max={120} defaultValue={s?.graceMinutes ?? 10} />
      <p className="self-end pb-2 text-xs text-ink-mute sm:col-span-2">An end time earlier than the start makes it an overnight shift (ends next day).</p>
    </div>
  );
}
