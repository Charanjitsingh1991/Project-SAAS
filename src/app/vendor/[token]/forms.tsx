import { ActionForm, Input, SubmitButton, Textarea } from "@/components/app/forms";
import { fmtQty } from "@/lib/inventory";
import { acknowledgeAction, deliveryAction, shipAction } from "./actions";

type Ids = { token: string; poId: number };

const hidden = ({ token, poId }: Ids) => (
  <>
    <input type="hidden" name="token" value={token} />
    <input type="hidden" name="poId" value={poId} />
  </>
);

export function AcknowledgeForm(ids: Ids) {
  return (
    <ActionForm action={acknowledgeAction} resetOnSuccess={false}>
      {hidden(ids)}
      <SubmitButton>Acknowledge order</SubmitButton>
    </ActionForm>
  );
}

export function DeliveryForm({ expected, current, ...ids }: Ids & { expected: string | null; current: string | null }) {
  return (
    <ActionForm action={deliveryAction} resetOnSuccess={false} className="space-y-3">
      {hidden(ids)}
      <Input label="Delivery date you can commit to" name="date" type="date" defaultValue={current ?? expected ?? ""} />
      <Textarea label="Note to the buyer (optional)" name="notes" rows={2} maxLength={1000} placeholder="e.g. partial delivery, substitution, delay reason" />
      <SubmitButton variant="outline">Send delivery update</SubmitButton>
    </ActionForm>
  );
}

export function ShipForm({ lines, ...ids }: Ids & { lines: { id: number; name: string; sku: string; unit: string; remaining: number }[] }) {
  const open = lines.filter((l) => l.remaining > 0);
  if (open.length === 0) return <p className="text-sm text-ink-soft">Everything on this order has been marked as shipped.</p>;
  return (
    <ActionForm action={shipAction} resetOnSuccess={false} className="space-y-3">
      {hidden(ids)}
      <div className="space-y-2">
        {open.map((l) => (
          <label key={l.id} className="flex items-center justify-between gap-3 text-sm">
            <span>
              {l.name} <span className="font-mono text-xs text-ink-mute">{l.sku}</span>
              <span className="block text-xs text-ink-mute">
                {fmtQty(l.remaining)} {l.unit} still to ship
              </span>
            </span>
            <input name={`q_${l.id}`} inputMode="decimal" defaultValue={l.remaining} aria-label={`Shipped quantity for ${l.name}`} className="h-9 w-24 rounded-lg border border-line bg-paper/60 px-2 text-right text-sm tabular-nums outline-none focus:border-ink" />
          </label>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Carrier" name="carrier" maxLength={60} placeholder="e.g. Blue Dart" />
        <Input label="Tracking number" name="trackingNo" maxLength={80} />
      </div>
      <Input label="Shipping note (optional)" name="note" maxLength={500} />
      <SubmitButton variant="outline">Mark items shipped</SubmitButton>
    </ActionForm>
  );
}
