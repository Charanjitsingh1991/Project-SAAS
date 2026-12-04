import { ActionForm, Input, Select, SubmitButton } from "@/components/app/forms";
import { createProductionOrderAction } from "../mfg-actions";

export function ProductionOrderForm({ boms, warehouses, defaultBomId }: { boms: { id: number; label: string }[]; warehouses: { id: number; name: string }[]; defaultBomId?: number }) {
  return (
    <ActionForm action={createProductionOrderAction} resetOnSuccess={false} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Select label="Bill of materials" name="bomId" placeholder="Select BOM…" options={boms.map((b) => ({ value: b.id, label: b.label }))} defaultValue={defaultBomId ?? ""} />
        <Input label="Quantity to produce" name="quantity" inputMode="decimal" placeholder="0" />
        <Select label="Produce in warehouse" name="warehouseId" options={warehouses.map((w) => ({ value: w.id, label: w.name }))} defaultValue={warehouses[0]?.id} />
        <Input label="Planned date" name="plannedDate" type="date" />
      </div>
      <Input label="Note" name="note" placeholder="Optional" />
      <SubmitButton>Create production order</SubmitButton>
    </ActionForm>
  );
}
