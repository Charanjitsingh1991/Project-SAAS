/**
 * UAE e-invoice (PINT AE) UBL 2.1 XML builder and validator — pure, client-safe, no DB.
 *
 * Sources (checked Dec 2026):
 *  - OpenPeppol "United Arab Emirates electronic document specifications", Invoice transaction (PINT AE):
 *    https://docs.peppol.eu/poac/ae/pint-ae/trn-invoice/ (semantic model, UBL syntax, AE jurisdiction rules,
 *    https://docs.peppol.eu/poac/ae/pint-ae/trn-invoice/rule/PINT-jurisdiction-aligned-rules/).
 *  - UAE Ministry of Finance e-Invoicing data dictionary (PINT AE) consultation paper:
 *    https://mof.gov.ae/wp-content/uploads/2025/02/UAE-eInvoicing-Public-Consultation-document.pdf
 *  - Specification identifier urn:peppol:pint:billing-1@ae-1 and process urn:peppol:bis:billing; transaction-type flags
 *    (BTAE-02), TIN-based electronic address scheme 0235 (TIN = first 10 digits of the TRN), TRN format rule IBR-132-AE
 *    (15 digits, starts with 1, ends with 03), emirate codes AUH/DXB/SHJ/UAQ/FUJ/AJM/RAK, exchange rate required when the
 *    invoice is not in AED, and per-line AED amounts (BTAE-08/BTAE-10).
 *
 * This is an export: the XML is handed to an Accredited Service Provider (ASP) for validation and transmission over
 * Peppol. The ASP's schematron is the final authority; unresolved points are flagged as warnings.
 */
import { convertMinor } from "./fx";
import { minorDigits } from "./money";

export const PINT_AE_CUSTOMIZATION_ID = "urn:peppol:pint:billing-1@ae-1";
export const PINT_AE_PROFILE_ID = "urn:peppol:bis:billing";
export const UAE_TIN_SCHEME = "0235";

/** Emirate → ISO 3166-2:AE style subdivision code required by IBT-039/IBT-054. */
export const EMIRATE_CODES: Record<string, string> = {
  "Abu Dhabi": "AUH",
  Dubai: "DXB",
  Sharjah: "SHJ",
  Ajman: "AJM",
  "Umm Al Quwain": "UAQ",
  "Ras Al Khaimah": "RAK",
  Fujairah: "FUJ",
};

/** Legal registration identifier types (BTAE-15 / BTAE-16). */
export const LEGAL_ID_TYPES = [
  { value: "TL", label: "Trade licence" },
  { value: "EID", label: "Emirates ID" },
  { value: "PAS", label: "Passport" },
  { value: "CD", label: "Cabinet decision" },
] as const;

/** UN/ECE Rec 20 unit codes for the app's product units; anything else is a piece (H87). */
export const UNECE_OF_UNIT: Record<string, string> = { pcs: "H87", box: "BX", kg: "KGM", g: "GRM", l: "LTR", ml: "MLT", m: "MTR", hr: "HUR" };

/** TRN (IBR-132-AE): 15 digits, starts with 1 and ends with 03. */
export const isUaeTrn = (v: string) => /^1\d{12}03$/.test(v);
/** The 10-digit TIN is the first 10 digits of the TRN. */
export const tinOfTrn = (trn: string) => trn.slice(0, 10);

export type AeParty = {
  name: string;
  trn: string | null;
  street: string | null;
  city: string | null;
  /** Emirate name (mapped to its code) for UAE addresses. */
  emirate: string | null;
  postcode?: string | null;
  /** ISO 3166-1 alpha-2; defaults to AE. */
  country: string;
  legalIdType?: string | null;
  legalId?: string | null;
  legalAuthority?: string | null;
  phone?: string | null;
  email?: string | null;
};

export type AeLineInput = {
  description: string;
  quantity: number;
  /** App unit (pcs, hr, …) or null for a piece. */
  unit?: string | null;
  /** Document-currency minor units. */
  unitPrice: number;
  amount: number;
  taxAmount: number;
  taxRate: number;
  /** Pack tax code: SR standard, ZR zero-rated, EX exempt. */
  taxCode: string | null;
  hsn?: string | null;
  isGoods?: boolean;
};

export type AeInvoiceInput = {
  number: string;
  uuid: string;
  status: string;
  /** YYYY-MM-DD */
  issueDate: string;
  dueDate: string | null;
  currency: string;
  /** 1 unit of `currency` in AED (1 when AED). */
  exchangeRate: number;
  note?: string | null;
  seller: AeParty;
  buyer: AeParty;
  iban?: string | null;
  lines: AeLineInput[];
};

export type Issue = { field: string; message: string };
export type AeResult = { xml: string | null; errors: Issue[]; warnings: Issue[] };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const tag = (name: string, value: string | number, attrs = "") => `<${name}${attrs ? ` ${attrs}` : ""}>${esc(String(value))}</${name}>`;

/** Minor units → decimal string with the currency's own number of decimals. */
export const amountText = (minor: number, currency: string) => (minor / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));

const categoryOf = (taxCode: string | null, rate: number): "S" | "Z" | "E" => {
  if (taxCode === "EX") return "E";
  if (taxCode === "ZR" || rate === 0) return "Z";
  return "S";
};

function partyXml(p: AeParty, role: "seller" | "buyer", tin: string | null) {
  const code = p.country === "AE" ? (EMIRATE_CODES[p.emirate ?? ""] ?? "") : (p.emirate ?? "");
  const legal =
    p.legalId && p.legalIdType
      ? `<cbc:CompanyID schemeAgencyID="${esc(p.legalIdType)}"${p.legalAuthority ? ` schemeAgencyName="${esc(p.legalAuthority)}"` : ""}>${esc(p.legalId)}</cbc:CompanyID>`
      : "";
  return [
    `<cac:Accounting${role === "seller" ? "Supplier" : "Customer"}Party><cac:Party>`,
    tin ? tag("cbc:EndpointID", tin, `schemeID="${UAE_TIN_SCHEME}"`) : "",
    `<cac:PartyName>${tag("cbc:Name", p.name)}</cac:PartyName>`,
    "<cac:PostalAddress>",
    tag("cbc:StreetName", p.street ?? ""),
    tag("cbc:CityName", p.city ?? ""),
    p.postcode ? tag("cbc:PostalZone", p.postcode) : "",
    tag("cbc:CountrySubentity", code),
    `<cac:Country>${tag("cbc:IdentificationCode", p.country)}</cac:Country>`,
    "</cac:PostalAddress>",
    p.trn ? `<cac:PartyTaxScheme>${tag("cbc:CompanyID", p.trn)}<cac:TaxScheme>${tag("cbc:ID", "VAT")}</cac:TaxScheme></cac:PartyTaxScheme>` : "",
    `<cac:PartyLegalEntity>${tag("cbc:RegistrationName", p.name)}${legal}</cac:PartyLegalEntity>`,
    p.phone || p.email ? `<cac:Contact>${p.phone ? tag("cbc:Telephone", p.phone) : ""}${p.email ? tag("cbc:ElectronicMail", p.email) : ""}</cac:Contact>` : "",
    `</cac:Party></cac:Accounting${role === "seller" ? "Supplier" : "Customer"}Party>`,
  ].join("");
}

function validateParty(p: AeParty, role: "Seller" | "Buyer", errors: Issue[], warnings: Issue[]) {
  const f = (s: string) => `${role}.${s}`;
  if (!p.name.trim()) errors.push({ field: f("Name"), message: `${role} name is required.` });
  if (!p.trn) {
    errors.push({ field: f("TRN"), message: role === "Seller" ? "Add your TRN in workspace settings (15 digits, starts with 1, ends with 03)." : "Add the buyer TRN on the invoice: the buyer's Peppol electronic address (0235 + TIN) is derived from it." });
  } else if (!isUaeTrn(p.trn)) {
    errors.push({ field: f("TRN"), message: `${role} TRN “${p.trn}” must be 15 digits, start with 1 and end with 03 (rule IBR-132-AE).` });
  }
  if (!p.street?.trim()) errors.push({ field: f("Street"), message: `${role} address line (IBT-${role === "Seller" ? "035" : "050"}) is required.` });
  if (!p.city?.trim()) errors.push({ field: f("City"), message: `${role} city (IBT-${role === "Seller" ? "037" : "052"}) is required.` });
  if (!/^[A-Z]{2}$/.test(p.country)) errors.push({ field: f("Country"), message: `${role} country must be a 2-letter ISO code.` });
  else if (p.country === "AE" && !EMIRATE_CODES[p.emirate ?? ""]) errors.push({ field: f("Emirate"), message: `${role} emirate must be one of ${Object.keys(EMIRATE_CODES).join(", ")}.` });
  else if (p.country !== "AE" && !p.emirate?.trim()) errors.push({ field: f("Emirate"), message: `${role} country subdivision (IBT-${role === "Seller" ? "039" : "054"}) is required.` });
  if (role === "Seller") {
    if (!p.legalId || !p.legalIdType) errors.push({ field: f("LegalId"), message: "Seller legal registration (trade licence / Emirates ID / passport / cabinet decision) is required with a 0235 electronic address." });
    else if (p.legalIdType === "TL" && !p.legalAuthority?.trim()) errors.push({ field: f("Authority"), message: "A trade licence needs the issuing authority name (BTAE-12)." });
  } else if (!p.legalId) {
    warnings.push({ field: f("LegalId"), message: "Buyer legal registration identifier isn't recorded; the ASP may require it for buyers with a 0235 address." });
  }
}

/**
 * Build and validate the PINT AE invoice. `xml` is null while any error remains; the UBL element order follows the
 * UBL 2.1 Invoice schema (and therefore the PINT AE syntax tables).
 */
export function buildPintAeInvoice(input: AeInvoiceInput): AeResult {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const err = (field: string, message: string) => errors.push({ field, message });
  const cur = input.currency;
  const foreign = cur !== "AED";

  if (input.status === "draft" || input.status === "void") err("Invoice.ID", `Only sent invoices can be e-invoiced (this one is ${input.status}).`);
  if (!input.number.trim()) err("Invoice.ID", "Invoice number is required.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.issueDate)) err("Invoice.IssueDate", "Invoice issue date is invalid.");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.uuid)) err("Invoice.UUID", "A unique identifier (UUID) is required.");
  if (foreign && !(input.exchangeRate > 0)) err("TaxExchangeRate", `An exchange rate ${cur} → AED is required when the invoice is not in AED (rule ibr-159-ae).`);
  validateParty(input.seller, "Seller", errors, warnings);
  validateParty(input.buyer, "Buyer", errors, warnings);
  if (!input.lines.length) err("InvoiceLine", "The invoice has no lines.");

  input.lines.forEach((l, i) => {
    const n = i + 1;
    if (!l.description.trim()) err(`InvoiceLine[${n}].Item.Name`, `Line ${n}: item description is required.`);
    if (!(l.quantity > 0)) err(`InvoiceLine[${n}].InvoicedQuantity`, `Line ${n}: quantity must be more than 0.`);
    const cat = categoryOf(l.taxCode, l.taxRate);
    if (cat === "S" && l.taxRate !== 5) err(`InvoiceLine[${n}].ClassifiedTaxCategory`, `Line ${n}: standard-rated UAE VAT must be 5%.`);
    if (cat === "E") warnings.push({ field: `InvoiceLine[${n}].TaxExemptionReasonCode`, message: `Line ${n} is exempt: the FTA VAT exemption reason code must be set with your ASP.` });
  });
  if (!input.iban) warnings.push({ field: "PaymentMeans", message: "No IBAN recorded: payment means is exported as 'instrument not defined' (1) instead of a credit transfer (30)." });
  if (errors.length) return { xml: null, errors, warnings };

  const aedOf = (minor: number) => (foreign ? convertMinor(minor, cur, "AED", input.exchangeRate) : minor);

  // Totals and VAT breakdown by (category, rate).
  const groups = new Map<string, { cat: "S" | "Z" | "E"; rate: number; taxable: number; tax: number }>();
  let net = 0;
  let tax = 0;
  for (const l of input.lines) {
    const cat = categoryOf(l.taxCode, l.taxRate);
    const rate = cat === "S" ? l.taxRate : 0;
    const key = `${cat}:${rate}`;
    const g = groups.get(key) ?? { cat, rate, taxable: 0, tax: 0 };
    g.taxable += l.amount;
    g.tax += l.taxAmount;
    groups.set(key, g);
    net += l.amount;
    tax += l.taxAmount;
  }
  const gross = net + tax;
  const curAttr = `currencyID="${cur}"`;
  const taxCat = (g: { cat: string; rate: number }) =>
    `<cac:TaxCategory>${tag("cbc:ID", g.cat)}${g.cat === "E" ? "" : tag("cbc:Percent", g.rate.toFixed(2))}${g.cat === "E" ? tag("cbc:TaxExemptionReason", "Exempt supply") : ""}<cac:TaxScheme>${tag("cbc:ID", "VAT")}</cac:TaxScheme></cac:TaxCategory>`;

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">',
    tag("cbc:CustomizationID", PINT_AE_CUSTOMIZATION_ID),
    tag("cbc:ProfileID", PINT_AE_PROFILE_ID),
    // BTAE-02 transaction-type flags: free trade zone, deemed supply, margin scheme, summary, continuous supply, disclosed agent, e-commerce, export.
    tag("cbc:ProfileExecutionID", "00000000"),
    tag("cbc:ID", input.number),
    tag("cbc:UUID", input.uuid),
    tag("cbc:IssueDate", input.issueDate),
    input.dueDate ? tag("cbc:DueDate", input.dueDate) : "",
    tag("cbc:InvoiceTypeCode", "380"),
    input.note ? tag("cbc:Note", input.note.slice(0, 500)) : "",
    tag("cbc:DocumentCurrencyCode", cur),
    foreign ? tag("cbc:TaxCurrencyCode", "AED") : "",
    partyXml(input.seller, "seller", input.seller.trn ? tinOfTrn(input.seller.trn) : null),
    partyXml(input.buyer, "buyer", input.buyer.trn ? tinOfTrn(input.buyer.trn) : null),
    `<cac:PaymentMeans>${tag("cbc:PaymentMeansCode", input.iban ? "30" : "1")}${input.iban ? `<cac:PayeeFinancialAccount>${tag("cbc:ID", input.iban.replace(/\s+/g, ""))}</cac:PayeeFinancialAccount>` : ""}</cac:PaymentMeans>`,
    foreign
      ? `<cac:TaxExchangeRate>${tag("cbc:SourceCurrencyCode", cur)}${tag("cbc:TargetCurrencyCode", "AED")}${tag("cbc:CalculationRate", String(Number(input.exchangeRate.toFixed(6))))}${tag("cbc:MathematicOperatorCode", "Multiply")}</cac:TaxExchangeRate>`
      : "",
    `<cac:TaxTotal>${tag("cbc:TaxAmount", amountText(tax, cur), curAttr)}${[...groups.values()]
      .map((g) => `<cac:TaxSubtotal>${tag("cbc:TaxableAmount", amountText(g.taxable, cur), curAttr)}${tag("cbc:TaxAmount", amountText(g.tax, cur), curAttr)}${taxCat(g)}</cac:TaxSubtotal>`)
      .join("")}</cac:TaxTotal>`,
    foreign ? `<cac:TaxTotal>${tag("cbc:TaxAmount", amountText(aedOf(tax), "AED"), 'currencyID="AED"')}</cac:TaxTotal>` : "",
    "<cac:LegalMonetaryTotal>",
    tag("cbc:LineExtensionAmount", amountText(net, cur), curAttr),
    tag("cbc:TaxExclusiveAmount", amountText(net, cur), curAttr),
    tag("cbc:TaxInclusiveAmount", amountText(gross, cur), curAttr),
    tag("cbc:PayableAmount", amountText(gross, cur), curAttr),
    "</cac:LegalMonetaryTotal>",
    ...input.lines.map((l, i) => {
      const cat = categoryOf(l.taxCode, l.taxRate);
      const rate = cat === "S" ? l.taxRate : 0;
      const unit = UNECE_OF_UNIT[l.unit ?? ""] ?? "H87";
      const qty = String(Number(l.quantity.toFixed(4)));
      return [
        "<cac:InvoiceLine>",
        tag("cbc:ID", i + 1),
        tag("cbc:InvoicedQuantity", qty, `unitCode="${unit}"`),
        tag("cbc:LineExtensionAmount", amountText(l.amount, cur), curAttr),
        "<cac:Item>",
        tag("cbc:Description", l.description.slice(0, 300)),
        tag("cbc:Name", l.description.slice(0, 100)),
        l.hsn || l.isGoods !== undefined
          ? `<cac:CommodityClassification>${l.isGoods !== undefined ? tag("cbc:CommodityCode", l.isGoods ? "G" : "S") : ""}${l.hsn ? tag("cbc:ItemClassificationCode", l.hsn, 'listID="HS"') : ""}</cac:CommodityClassification>`
          : "",
        `<cac:ClassifiedTaxCategory>${tag("cbc:ID", cat)}${cat === "E" ? "" : tag("cbc:Percent", rate.toFixed(2))}<cac:TaxScheme>${tag("cbc:ID", "VAT")}</cac:TaxScheme></cac:ClassifiedTaxCategory>`,
        "</cac:Item>",
        `<cac:Price>${tag("cbc:PriceAmount", amountText(l.unitPrice, cur), curAttr)}${tag("cbc:BaseQuantity", "1", `unitCode="${unit}"`)}<cac:AllowanceCharge>${tag("cbc:ChargeIndicator", "false")}${tag("cbc:Amount", amountText(0, cur), curAttr)}${tag("cbc:BaseAmount", amountText(l.unitPrice, cur), curAttr)}</cac:AllowanceCharge></cac:Price>`,
        // BTAE-10 line amount incl. VAT in AED and BTAE-08 VAT amount in AED.
        `<cac:ItemPriceExtension>${tag("cbc:Amount", amountText(aedOf(l.amount + l.taxAmount), "AED"), 'currencyID="AED"')}<cac:TaxTotal>${tag("cbc:TaxAmount", amountText(aedOf(l.taxAmount), "AED"), 'currencyID="AED"')}</cac:TaxTotal></cac:ItemPriceExtension>`,
        "</cac:InvoiceLine>",
      ].join("");
    }),
    "</Invoice>",
  ].join("\n");
  return { xml, errors, warnings };
}
