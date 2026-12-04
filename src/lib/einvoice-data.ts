import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { buildPintAeInvoice, type AeInvoiceInput, type AeResult } from "./einvoice-ae";
import { buildIrpInvoice, irpBulkJson, pincodeIn, splitAddress, UQC_OF_UNIT, type IrpInvoice, type IrpInvoiceInput, type IrpResult, type IrpSupplyType } from "./einvoice-in";
import { baseLines } from "./fx";

type Org = typeof schema.organizations.$inferSelect;
type InvoiceRow = typeof schema.invoices.$inferSelect;
export type EinvoiceSettings = typeof schema.einvoiceSettings.$inferSelect;

export async function einvoiceSettings(orgId: number): Promise<EinvoiceSettings | null> {
  const [row] = await db.select().from(schema.einvoiceSettings).where(eq(schema.einvoiceSettings.orgId, orgId)).limit(1);
  return row ?? null;
}

async function linesFor(orgId: number, invoiceIds: number[]) {
  if (!invoiceIds.length) return new Map<number, { lines: (typeof schema.invoiceLines.$inferSelect)[]; units: Map<number, string> }>();
  const lines = await db
    .select()
    .from(schema.invoiceLines)
    .where(and(eq(schema.invoiceLines.orgId, orgId), inArray(schema.invoiceLines.invoiceId, invoiceIds)))
    .orderBy(asc(schema.invoiceLines.sortOrder), asc(schema.invoiceLines.id));
  const productIds = [...new Set(lines.map((l) => l.productId).filter((x): x is number => !!x))];
  const prods = productIds.length
    ? await db.select({ id: schema.products.id, unit: schema.products.unit }).from(schema.products).where(and(eq(schema.products.orgId, orgId), inArray(schema.products.id, productIds)))
    : [];
  const units = new Map(prods.map((p) => [p.id, p.unit as string]));
  const out = new Map<number, { lines: typeof lines; units: Map<number, string> }>();
  for (const l of lines) {
    const e = out.get(l.invoiceId) ?? { lines: [], units };
    e.lines.push(l);
    out.set(l.invoiceId, e);
  }
  return out;
}

type LineBundle = { lines: (typeof schema.invoiceLines.$inferSelect)[]; units: Map<number, string> };

function irpInput(org: Org, s: EinvoiceSettings | null, inv: InvoiceRow, bundle: LineBundle, supplyType: IrpSupplyType, companyCity: string | null): IrpInvoiceInput {
  const base = inv.currency ? { subtotal: inv.baseSubtotal ?? 0, taxTotal: inv.baseTaxTotal ?? 0 } : { subtotal: inv.subtotal, taxTotal: inv.taxTotal };
  const lines = inv.currency ? baseLines(bundle.lines, inv.currency, org.currency, inv.exchangeRate, base) : bundle.lines;
  const orgAddr = splitAddress(org.address);
  const buyerAddr = splitAddress(inv.billingAddress);
  return {
    number: inv.number,
    date: inv.issueDate,
    status: inv.status,
    supplyType,
    baseCurrency: org.currency,
    placeOfSupply: inv.placeOfSupply,
    buyerCountry: inv.customerCountry ?? null,
    foreignCurrency: inv.currency ? { code: inv.currency, total: inv.total } : null,
    seller: {
      gstin: org.gstin ?? "",
      legalName: s?.legalName || org.name,
      tradeName: s?.tradeName || (s?.legalName && s.legalName !== org.name ? org.name : null),
      address1: s?.addressLine1 || orgAddr.line1,
      address2: s?.addressLine2 || orgAddr.line2,
      location: s?.city ?? "",
      pincode: s?.pincode || pincodeIn(org.address) || "",
      state: org.state,
      phone: s?.phone || org.phone,
      email: s?.email,
    },
    buyer: {
      gstin: inv.customerGstin ?? "",
      legalName: inv.customerName,
      address1: buyerAddr.line1,
      address2: buyerAddr.line2,
      location: inv.customerCity || companyCity || "",
      pincode: inv.customerPincode || pincodeIn(inv.billingAddress) || "",
      state: inv.placeOfSupply,
      email: inv.customerEmail,
    },
    lines: lines.map((l, i) => {
      const src = bundle.lines[i];
      return {
        description: l.description ?? src.description,
        hsn: src.hsnCode,
        quantity: src.quantity,
        unit: src.productId ? (UQC_OF_UNIT[bundle.units.get(src.productId) ?? ""] ?? "OTH") : "OTH",
        amount: l.amount,
        taxAmount: l.taxAmount,
        taxRate: src.taxRate,
      };
    }),
  };
}

async function companyCity(orgId: number, companyId: number | null) {
  if (!companyId) return null;
  const [c] = await db.select({ city: schema.companies.city }).from(schema.companies).where(and(eq(schema.companies.id, companyId), eq(schema.companies.orgId, orgId))).limit(1);
  return c?.city ?? null;
}

export type IrpExport = { kind: "IN"; invoice: InvoiceRow; result: IrpResult };
export type AeExport = { kind: "AE"; invoice: InvoiceRow; result: AeResult };

/** Build (and validate) the IRP payload for one invoice of the org. Null when the invoice isn't found. */
export async function irpForInvoice(org: Org, invoiceId: number, supplyType: IrpSupplyType = "B2B"): Promise<IrpExport | null> {
  const [inv] = await db.select().from(schema.invoices).where(and(eq(schema.invoices.id, invoiceId), eq(schema.invoices.orgId, org.id))).limit(1);
  if (!inv) return null;
  const [s, bundles, city] = await Promise.all([einvoiceSettings(org.id), linesFor(org.id, [inv.id]), companyCity(org.id, inv.companyId)]);
  const bundle: LineBundle = bundles.get(inv.id) ?? { lines: [], units: new Map() };
  return { kind: "IN", invoice: inv, result: buildIrpInvoice(irpInput(org, s, inv, bundle, supplyType, city)) };
}

/** Every sent/partial/paid invoice issued in [from, to], each validated for the IRP. */
export async function irpForRange(org: Org, from: string, to: string, supplyType: IrpSupplyType = "B2B") {
  const invs = await db
    .select()
    .from(schema.invoices)
    .where(and(eq(schema.invoices.orgId, org.id), inArray(schema.invoices.status, ["sent", "partial", "paid"])))
    .orderBy(asc(schema.invoices.issueDate), asc(schema.invoices.id));
  const inRange = invs.filter((i) => i.issueDate >= from && i.issueDate <= to);
  const [s, bundles] = await Promise.all([einvoiceSettings(org.id), linesFor(org.id, inRange.map((i) => i.id))]);
  const companies = await db.select({ id: schema.companies.id, city: schema.companies.city }).from(schema.companies).where(eq(schema.companies.orgId, org.id));
  const cityOf = new Map(companies.map((c) => [c.id, c.city]));
  const rows: IrpExport[] = inRange.map((inv) => ({
    kind: "IN",
    invoice: inv,
    result: buildIrpInvoice(irpInput(org, s, inv, bundles.get(inv.id) ?? { lines: [], units: new Map() }, supplyType, inv.companyId ? (cityOf.get(inv.companyId) ?? null) : null)),
  }));
  const valid = rows.filter((r) => r.result.json).map((r) => r.result.json as IrpInvoice);
  return { rows, valid, json: irpBulkJson(valid) };
}

/** Build (and validate) the PINT AE XML for one invoice. Stamps a UUID on first use when `stamp` is set. */
export async function pintForInvoice(org: Org, invoiceId: number, opts: { stamp?: boolean } = {}): Promise<AeExport | null> {
  const [inv0] = await db.select().from(schema.invoices).where(and(eq(schema.invoices.id, invoiceId), eq(schema.invoices.orgId, org.id))).limit(1);
  if (!inv0) return null;
  let inv = inv0;
  if (!inv.einvoiceUuid && opts.stamp) {
    const uuid = randomUUID();
    await db.update(schema.invoices).set({ einvoiceUuid: uuid }).where(and(eq(schema.invoices.id, inv.id), eq(schema.invoices.orgId, org.id)));
    inv = { ...inv, einvoiceUuid: uuid };
  }
  const [s, bundles, city] = await Promise.all([einvoiceSettings(org.id), linesFor(org.id, [inv.id]), companyCity(org.id, inv.companyId)]);
  const bundle = bundles.get(inv.id) ?? { lines: [], units: new Map<number, string>() };
  const orgAddr = splitAddress(org.address);
  const currency = inv.currency ?? org.currency;
  const buyerCountry = inv.customerCountry || "AE";
  const input: AeInvoiceInput = {
    number: inv.number,
    // Placeholder until stamped on first export so the page can still validate everything else.
    uuid: inv.einvoiceUuid ?? "00000000-0000-4000-8000-000000000000",
    status: inv.status,
    issueDate: inv.issueDate,
    dueDate: inv.dueDate,
    currency,
    exchangeRate: inv.currency ? inv.exchangeRate : 1,
    note: inv.notes,
    iban: s?.iban,
    seller: {
      name: s?.legalName || org.name,
      trn: org.gstin,
      street: s?.addressLine1 || orgAddr.line1,
      city: s?.city ?? null,
      emirate: org.state,
      postcode: s?.pincode,
      country: "AE",
      legalIdType: s?.legalIdType,
      legalId: s?.legalId,
      legalAuthority: s?.legalAuthority,
      phone: s?.phone || org.phone,
      email: s?.email,
    },
    buyer: {
      name: inv.customerName,
      trn: inv.customerGstin,
      street: splitAddress(inv.billingAddress).line1,
      city: inv.customerCity || city,
      emirate: inv.placeOfSupply,
      postcode: inv.customerPincode,
      country: buyerCountry,
      email: inv.customerEmail,
    },
    lines: bundle.lines.map((l) => ({
      description: l.description,
      quantity: l.quantity,
      unit: l.productId ? (bundle.units.get(l.productId) ?? null) : null,
      unitPrice: l.unitPrice,
      amount: l.amount,
      taxAmount: l.taxAmount,
      taxRate: l.taxRate,
      taxCode: l.taxCode,
      hsn: l.hsnCode,
      isGoods: !!l.productId,
    })),
  };
  return { kind: "AE", invoice: inv, result: buildPintAeInvoice(input) };
}

export async function markExported(orgId: number, invoiceId: number) {
  await db.update(schema.invoices).set({ einvoiceExportedAt: new Date() }).where(and(eq(schema.invoices.id, invoiceId), eq(schema.invoices.orgId, orgId)));
}
