import { ActionForm, Input, Select, SubmitButton, Textarea } from "@/components/app/forms";
import { fromMinor } from "@/lib/format";
import { saveBomAction } from "../mfg-actions";
import { BomLinesEditor, type BomEditorLine, type BomEditorProduct } from "./bom-lines-editor";

export type BomFormValues = {
  id: number;
  productId: number;
  name: string;
  outputQty: number;
  labourPerUnit: number;
  overheadPerUnit: number;
  active: boolean;
  notes: string | null;
  lines: BomEditorLine[];
};

export function BomForm({ products, bom, currency }: { products: BomEditorProduct[]; bom?: BomFormValues; currency: string }) {
  return (
    <ActionForm action={saveBomAction} resetOnSuccess={false} className="space-y-4">
      {bom && <input type="hidden" name="id" value={bom.id} />}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Select label="Finished product" name="productId" placeholder="Select product…" options={products.map((p) => ({ value: p.id, label: `${p.name} (${p.sku})` }))} defaultValue={bom?.productId ?? ""} className="lg:col-span-2" />
        <Input label="BOM name" name="name" defaultValue={bom?.name} placeholder="e.g. Standard build" />
        <Input label="Output quantity" name="outputQty" inputMode="decimal" defaultValue={bom?.outputQty ?? 1} />
        <Input label={`Labour per unit (${currency})`} name="labour" inputMode="decimal" defaultValue={bom ? fromMinor(bom.labourPerUnit) : ""} placeholder="0.00" />
        <Input label={`Overhead per unit (${currency})`} name="overhead" inputMode="decimal" defaultValue={bom ? fromMinor(bom.overheadPerUnit) : ""} placeholder="0.00" />
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" name="active" defaultChecked={bom?.active ?? true} className="size-4 rounded border-line accent-ink" /> Active
        </label>
      </div>
      <p className="text-xs text-ink-mute">Component quantities are for one run of this BOM (the output quantity above). A component that is itself manufactured makes this a multi-level BOM.</p>
      <BomLinesEditor products={products} initial={bom?.lines} />
      <Textarea label="Notes" name="notes" defaultValue={bom?.notes ?? ""} />
      <SubmitButton>{bom ? "Save BOM" : "Create BOM"}</SubmitButton>
    </ActionForm>
  );
}
