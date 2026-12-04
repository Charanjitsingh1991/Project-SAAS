import { ActionForm, Input, SubmitButton, Textarea } from "@/components/app/forms";
import { Card } from "@/components/app/ui";
import { IRP_SUPPLY_LABEL, IRP_SUPPLY_TYPES } from "@/lib/einvoice-in";
import { clearIrpResponseAction, saveAspReferenceAction, saveIrpResponseAction } from "../einvoice/actions";
import { ConfirmAction } from "./confirm-action";

type Issue = { field: string; message: string };

const btn = "inline-flex h-9 items-center rounded-full border border-ink/20 px-4 text-sm font-medium hover:border-ink";

/** Invoice-page card: validation of the e-invoice export plus the stored IRP / ASP response. Export only. */
export function EinvoiceCard({
  invoiceId,
  country,
  status,
  errors,
  warnings,
  irn,
  ackNo,
  ackDate,
  hasQr,
  uuid,
  aspRef,
}: {
  invoiceId: number;
  country: string;
  status: string;
  errors: Issue[];
  warnings: Issue[];
  irn: string | null;
  ackNo: string | null;
  ackDate: string | null;
  hasQr: boolean;
  uuid: string | null;
  aspRef: string | null;
}) {
  const isIN = country === "IN";
  const href = `/app/finance/invoices/${invoiceId}/einvoice`;
  const posted = status !== "draft" && status !== "void";
  const ready = errors.length === 0;

  return (
    <Card title={isIN ? "E-invoice (IRP)" : "E-invoice (PINT AE)"}>
      <div className="space-y-3 text-sm">
        {!posted ? (
          <p className="text-ink-soft">Send the invoice to generate its e-invoice file.</p>
        ) : ready ? (
          <p className="rounded-xl bg-mint/60 px-3 py-2">Ready to export — all mandatory fields are present.</p>
        ) : (
          <div className="rounded-xl bg-signal/10 px-3 py-2">
            <p className="font-medium text-signal">{errors.length} thing{errors.length === 1 ? "" : "s"} to fix before export</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-ink-soft">
              {errors.map((e, i) => (
                <li key={i}>{e.message}</li>
              ))}
            </ul>
          </div>
        )}
        {warnings.length > 0 && posted && (
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-ink-mute">
            {warnings.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        )}

        {posted && isIN && (
          <form action={href} method="get" className="flex flex-wrap items-center gap-2">
            <select name="type" defaultValue="B2B" aria-label="Supply type" className="h-9 rounded-full border border-ink/20 bg-card px-3 text-sm">
              {IRP_SUPPLY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {IRP_SUPPLY_LABEL[t]}
                </option>
              ))}
            </select>
            <button type="submit" className={btn}>
              Download IRP JSON
            </button>
          </form>
        )}
        {posted && !isIN && (
          <div className="space-y-1">
            <a href={href} className={btn}>
              Download PINT AE XML
            </a>
            {uuid && <p className="font-mono text-[10px] break-all text-ink-mute">UUID {uuid}</p>}
          </div>
        )}
        <p className="text-xs text-ink-mute">
          {isIN
            ? "Export only: upload the JSON on the IRP portal or through your GSP — direct submission needs GSP credentials that aren't set up here."
            : "Export only: submit the XML through your Accredited Service Provider — direct Peppol submission needs ASP credentials that aren't set up here."}
        </p>

        {posted && isIN && (
          <div className="border-t border-line pt-3">
            {irn ? (
              <div className="space-y-1 text-xs">
                <p className="font-medium">Stored IRP response</p>
                <p className="font-mono break-all">IRN {irn}</p>
                <p>
                  Ack No. {ackNo} · {ackDate}
                </p>
                <p className="text-ink-mute">{hasQr ? "The signed QR code prints on the invoice." : "No signed QR stored."}</p>
                <ConfirmAction action={clearIrpResponseAction} fields={{ invoiceId }} confirm="Remove the stored IRN details?" variant="danger" className="h-7 px-3 text-xs">
                  Remove
                </ConfirmAction>
              </div>
            ) : (
              <ActionForm action={saveIrpResponseAction} resetOnSuccess={false} className="space-y-3">
                <input type="hidden" name="invoiceId" value={invoiceId} />
                <p className="font-medium">After uploading, paste the IRP response</p>
                <Input label="IRN (64 characters)" name="irn" className="[&_input]:font-mono [&_input]:text-xs" />
                <div className="grid grid-cols-2 gap-3">
                  <Input label="Ack No." name="ackNo" inputMode="numeric" />
                  <Input label="Ack date" name="ackDate" placeholder="2026-11-30 14:25:00" />
                </div>
                <Textarea label="Signed QR code (JWT)" name="signedQr" rows={4} className="[&_textarea]:font-mono [&_textarea]:text-[10px]" />
                <SubmitButton className="w-full" variant="outline">
                  Save IRP response
                </SubmitButton>
              </ActionForm>
            )}
          </div>
        )}
        {posted && !isIN && (
          <ActionForm action={saveAspReferenceAction} resetOnSuccess={false} className="space-y-3 border-t border-line pt-3">
            <input type="hidden" name="invoiceId" value={invoiceId} />
            <Input label="ASP submission reference" name="ref" defaultValue={aspRef ?? ""} placeholder="Reference returned by your ASP" />
            <SubmitButton className="w-full" variant="outline">
              Save reference
            </SubmitButton>
          </ActionForm>
        )}
      </div>
    </Card>
  );
}
