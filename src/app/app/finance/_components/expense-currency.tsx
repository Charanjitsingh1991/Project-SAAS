"use client";

import { useState } from "react";
import { Input, Select } from "@/components/app/forms";
import { CURRENCY_OPTIONS, formatRate } from "@/lib/fx";
import type { RateMap } from "./invoice-form";

/** Vendor picker plus bill currency and exchange rate; a vendor's default currency pre-selects the currency. */
export function ExpenseVendorCurrency({
  vendors,
  baseCurrency,
  lastRates,
}: {
  vendors: { id: number; name: string; defaultCurrency: string | null }[];
  baseCurrency: string;
  lastRates: RateMap;
}) {
  const [vendorId, setVendorId] = useState("");
  const [currency, setCurrency] = useState(baseCurrency);
  const [rate, setRate] = useState("");
  const foreign = currency !== baseCurrency;

  const choose = (code: string) => {
    setCurrency(code);
    setRate(code === baseCurrency ? "" : lastRates[code] ? formatRate(lastRates[code].rate) : "");
  };

  return (
    <>
      <Select
        label="Vendor"
        name="vendorId"
        placeholder="— None —"
        options={vendors.map((v) => ({ value: v.id, label: v.name }))}
        value={vendorId}
        onChange={(e) => {
          setVendorId(e.target.value);
          const v = vendors.find((x) => String(x.id) === e.target.value);
          if (v?.defaultCurrency) choose(v.defaultCurrency);
        }}
      />
      <div className="grid grid-cols-2 gap-3">
        <Select label="Currency" name="currency" options={CURRENCY_OPTIONS} value={currency} onChange={(e) => choose(e.target.value)} />
        {foreign && (
          <Input
            label={`1 ${currency} = ? ${baseCurrency}`}
            name="exchangeRate"
            inputMode="decimal"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            placeholder={lastRates[currency] ? formatRate(lastRates[currency].rate) : "0.00"}
            required
          />
        )}
      </div>
      {foreign && <p className="text-xs text-ink-mute">Amounts below are in {currency}; the ledger records them in {baseCurrency} at this rate.</p>}
    </>
  );
}
