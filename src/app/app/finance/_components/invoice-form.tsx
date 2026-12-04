"use client";

import { useState } from "react";
import { ActionForm, Input, Select, SubmitButton, Textarea } from "@/components/app/forms";
import { Card } from "@/components/app/ui";
import { InvoiceLinesEditor, type EditorLine, type EditorProduct } from "@/components/app/invoice-lines-editor";
import { countryPack } from "@/lib/countries";
import type { FormState } from "@/lib/definitions";
import { CURRENCY_OPTIONS, formatRate } from "@/lib/fx";

export type CustomerOption = { id: number; name: string; taxId: string; address: string; region: string; email: string; city?: string; defaultCurrency?: string | null };

/** Last rate used per currency in this workspace (1 unit of currency = rate in the workspace currency). */
export type RateMap = Record<string, { rate: number; date: string }>;

export type InvoiceFormValues = {
  id?: number;
  companyId: number | null;
  customerName: string;
  customerEmail: string;
  customerGstin: string;
  billingAddress: string;
  customerCity?: string;
  customerPincode?: string;
  customerCountry?: string;
  placeOfSupply: string;
  issueDate: string;
  dueDate: string;
  notes: string;
  /** Document currency (workspace currency when not foreign) and exchange rate text. */
  currency?: string;
  exchangeRate?: string;
  lines: EditorLine[];
};

export function InvoiceForm({
  action,
  values,
  customers,
  products,
  currency: baseCurrency,
  country,
  cancelHref,
  extra,
  submitLabel,
  lastRates = {},
}: {
  action: (state: FormState, formData: FormData) => Promise<FormState>;
  values: InvoiceFormValues;
  customers: CustomerOption[];
  products: EditorProduct[];
  /** Workspace (base) currency. */
  currency: string;
  country: string;
  cancelHref: string;
  /** Extra cards rendered before the submit button (e.g. a recurring schedule). */
  extra?: React.ReactNode;
  submitLabel?: string;
  lastRates?: RateMap;
}) {
  const pack = countryPack(country);
  const [companyId, setCompanyId] = useState(values.companyId ? String(values.companyId) : "");
  const [name, setName] = useState(values.customerName);
  const [email, setEmail] = useState(values.customerEmail);
  const [gstin, setGstin] = useState(values.customerGstin);
  const [address, setAddress] = useState(values.billingAddress);
  const [city, setCity] = useState(values.customerCity ?? "");
  const [pin, setPin] = useState(values.customerPincode ?? "");
  const [buyerCountry, setBuyerCountry] = useState(values.customerCountry ?? pack.code);
  const [state, setState] = useState(values.placeOfSupply);
  const [issue, setIssue] = useState(values.issueDate);
  const [due, setDue] = useState(values.dueDate);
  const [notes, setNotes] = useState(values.notes);
  const [docCurrency, setDocCurrency] = useState(values.currency || baseCurrency);
  const [rate, setRate] = useState(values.exchangeRate ?? "");
  const foreign = docCurrency !== baseCurrency;

  const chooseCurrency = (code: string) => {
    setDocCurrency(code);
    if (code === baseCurrency) return setRate("");
    const last = lastRates[code];
    setRate(last ? formatRate(last.rate) : "");
  };

  const pick = (v: string) => {
    setCompanyId(v);
    const c = customers.find((x) => String(x.id) === v);
    if (!c) return;
    setName(c.name);
    setGstin(c.taxId);
    setAddress(c.address);
    setState(c.region);
    if (c.city) setCity(c.city);
    if (c.email) setEmail(c.email);
    if (c.defaultCurrency) chooseCurrency(c.defaultCurrency);
  };

  return (
    <ActionForm action={action} resetOnSuccess={false} className="space-y-6">
      {values.id && <input type="hidden" name="id" value={values.id} />}
      <Card title="Customer">
        <div className="grid gap-4 md:grid-cols-2">
          <Select
            label="CRM company (optional)"
            name="companyId"
            placeholder="— Type a customer below —"
            options={customers.map((c) => ({ value: c.id, label: c.name }))}
            value={companyId}
            onChange={(e) => pick(e.target.value)}
          />
          <Input label="Customer name" name="customerName" value={name} onChange={(e) => setName(e.target.value)} required />
          <Input label="Customer email" name="customerEmail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input
            label={`Customer ${pack.tax.idLabel} (optional)`}
            name="customerGstin"
            value={gstin}
            onChange={(e) => setGstin(e.target.value)}
            placeholder={pack.tax.idExample}
            className="[&_input]:uppercase"
          />
          <Textarea label="Billing address" name="billingAddress" value={address} onChange={(e) => setAddress(e.target.value)} />
          <div className="grid grid-cols-3 gap-3">
            <Input label="City" name="customerCity" value={city} onChange={(e) => setCity(e.target.value)} />
            <Input label={pack.code === "IN" ? "PIN code" : "Postcode"} name="customerPincode" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} />
            <Input label="Country code" name="customerCountry" maxLength={2} value={buyerCountry} onChange={(e) => setBuyerCountry(e.target.value.toUpperCase())} className="[&_input]:uppercase" />
          </div>
          <Select
            label={`Place of supply (${pack.regionLabel.toLowerCase()})`}
            name="placeOfSupply"
            placeholder={`— Select ${pack.regionLabel.toLowerCase()} —`}
            options={pack.regions.map((s) => ({ value: s, label: s }))}
            value={state}
            onChange={(e) => setState(e.target.value)}
          />
          <Input label="Issue date" name="issueDate" type="date" value={issue} onChange={(e) => setIssue(e.target.value)} required />
          <Input label="Due date" name="dueDate" type="date" value={due} onChange={(e) => setDue(e.target.value)} required />
        </div>
      </Card>

      <Card title="Currency">
        <div className="grid gap-4 md:grid-cols-2">
          <Select label="Invoice currency" name="currency" options={CURRENCY_OPTIONS} value={docCurrency} onChange={(e) => chooseCurrency(e.target.value)} />
          {foreign ? (
            <Input
              label={`Exchange rate: 1 ${docCurrency} = ? ${baseCurrency}`}
              name="exchangeRate"
              inputMode="decimal"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              placeholder={lastRates[docCurrency] ? formatRate(lastRates[docCurrency].rate) : "0.00"}
              required
            />
          ) : (
            <p className="self-end pb-2 text-sm text-ink-soft">Workspace currency ({baseCurrency}): no conversion needed.</p>
          )}
        </div>
        {foreign && (
          <p className="mt-3 text-xs text-ink-mute">
            Amounts on the invoice are in {docCurrency}. The ledger, tax returns and reports use {baseCurrency}, converted at this rate when the invoice is sent.
            {lastRates[docCurrency] && ` Last rate used for ${docCurrency}: ${formatRate(lastRates[docCurrency].rate)} (${lastRates[docCurrency].date}).`}
          </p>
        )}
      </Card>

      <Card title="Line items">
        <InvoiceLinesEditor products={products} initial={values.lines} currency={docCurrency} country={country} showHsn={pack.code === "IN"} />
      </Card>

      <Card title="Notes">
        <Textarea label="Notes / payment terms (shown on the invoice)" name="notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Card>

      {extra}

      <div className="flex items-center gap-3">
        <SubmitButton>{submitLabel ?? (values.id ? "Save changes" : "Save draft")}</SubmitButton>
        <a href={cancelHref} className="text-sm text-ink-soft hover:text-ink">
          Cancel
        </a>
      </div>
    </ActionForm>
  );
}
