/**
 * India GST e-invoice (NIC IRP) JSON builder and validator — pure, client-safe, no DB.
 *
 * Sources (checked Dec 2026):
 *  - NIC e-invoice schema, version 1.1: https://einvoice1.gst.gov.in/Documents/EINVOICE_SCHEMA.xlsx and the API sandbox
 *    https://einv-apisandbox.nic.in (Generate IRN: TranDtls, DocDtls, SellerDtls, BuyerDtls, ItemList, ValDtls, ExpDtls).
 *  - CBIC Notification 60/2020-Central Tax (revised schema 1.1): https://einvoice.gst.gov.in/uiassets/js/assets/files/60%20of%202020%20Dt.%2030-7-2020%20-%20Revised%20schema%201.1%20notified.pdf
 *  - Field limits cross-checked with the ClearTax e-invoice object reference.
 *
 * This produces the JSON that is uploaded to the IRP (offline bulk-upload tool or a GSP's API). It is NOT a
 * submission: the IRN, acknowledgement and signed QR come back from the IRP and are stored on the invoice.
 */
import { splitGst } from "./finance-utils";

export const IRP_SCHEMA_VERSION = "1.1";

/** Supply types of TranDtls.SupTyp this exporter supports. */
export const IRP_SUPPLY_TYPES = ["B2B", "SEZWP", "SEZWOP", "EXPWP", "EXPWOP"] as const;
export type IrpSupplyType = (typeof IRP_SUPPLY_TYPES)[number];
export const IRP_SUPPLY_LABEL: Record<IrpSupplyType, string> = {
  B2B: "B2B (registered buyer)",
  SEZWP: "SEZ with payment of tax",
  SEZWOP: "SEZ without payment of tax",
  EXPWP: "Export with payment of tax",
  EXPWOP: "Export without payment of tax",
};

/** GST state / UT codes (Master of states used by the GSTIN prefix and Stcd / Pos). */
export const GST_STATE_CODES: Record<string, string> = {
  "Jammu and Kashmir": "01",
  "Himachal Pradesh": "02",
  Punjab: "03",
  Chandigarh: "04",
  Uttarakhand: "05",
  Haryana: "06",
  Delhi: "07",
  Rajasthan: "08",
  "Uttar Pradesh": "09",
  Bihar: "10",
  Sikkim: "11",
  "Arunachal Pradesh": "12",
  Nagaland: "13",
  Manipur: "14",
  Mizoram: "15",
  Tripura: "16",
  Meghalaya: "17",
  Assam: "18",
  "West Bengal": "19",
  Jharkhand: "20",
  Odisha: "21",
  Chhattisgarh: "22",
  "Madhya Pradesh": "23",
  Gujarat: "24",
  "Dadra and Nagar Haveli and Daman and Diu": "26",
  Maharashtra: "27",
  Karnataka: "29",
  Goa: "30",
  Lakshadweep: "31",
  Kerala: "32",
  "Tamil Nadu": "33",
  Puducherry: "34",
  "Andaman and Nicobar Islands": "35",
  Telangana: "36",
  "Andhra Pradesh": "37",
  Ladakh: "38",
};

/** Codes that may legitimately prefix a GSTIN (incl. 25 = legacy Daman & Diu, 97 = Other Territory, 99 = Centre). */
const VALID_GSTIN_STATE_CODES = new Set([...Object.values(GST_STATE_CODES), "25", "97", "99"]);

export const stateCodeOf = (stateName: string | null | undefined) => (stateName ? (GST_STATE_CODES[stateName.trim()] ?? null) : null);

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** GSTIN check character (mod-36 weighted checksum over the first 14 characters). */
export function gstinCheckChar(first14: string) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARSET.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return CHARSET[(36 - (sum % 36)) % 36];
}

export function isGstinFormat(g: string) {
  return GSTIN_RE.test(g) && VALID_GSTIN_STATE_CODES.has(g.slice(0, 2));
}

export function isGstinChecksumValid(g: string) {
  return isGstinFormat(g) && gstinCheckChar(g.slice(0, 14)) === g[14];
}

/** UQC (unit quantity code) for the app's product units; services default to OTH. */
export const UQC_OF_UNIT: Record<string, string> = { pcs: "NOS", box: "BOX", kg: "KGS", g: "GMS", l: "LTR", ml: "MLT", m: "MTR", hr: "OTH" };

/** Tax rates the IRP schema accepts in GstRt. */
const GST_RATES = new Set([0, 0.1, 0.25, 0.5, 1, 1.5, 3, 5, 6, 7.5, 12, 14, 18, 28, 40]);

export type IrpParty = {
  gstin: string;
  legalName: string;
  tradeName?: string | null;
  address1: string;
  address2?: string | null;
  location: string;
  pincode: string;
  /** State / UT name (resolved to the GST code); ignored for export buyers. */
  state: string | null;
  phone?: string | null;
  email?: string | null;
};

export type IrpLineInput = {
  description: string;
  hsn: string | null;
  quantity: number;
  /** UQC; defaults to OTH. */
  unit?: string | null;
  /** Line taxable value and tax in INR (workspace currency) minor units. */
  amount: number;
  taxAmount: number;
  taxRate: number;
};

export type IrpInvoiceInput = {
  number: string;
  /** YYYY-MM-DD */
  date: string;
  status: string;
  supplyType: IrpSupplyType;
  seller: IrpParty;
  buyer: IrpParty;
  /** Place-of-supply state name (workspace region when absent). */
  placeOfSupply: string | null;
  lines: IrpLineInput[];
  /** Document currency & total for export invoices / foreign-currency documents. */
  foreignCurrency?: { code: string; total: number } | null;
  /** ISO country code of the buyer (exports). */
  buyerCountry?: string | null;
  /** Workspace currency code; the IRP only accepts INR values. */
  baseCurrency: string;
};

export type Issue = { field: string; message: string };
export type IrpResult = { json: IrpInvoice | null; errors: Issue[]; warnings: Issue[] };

type Rupees = number;
export type IrpInvoice = {
  Version: string;
  TranDtls: { TaxSch: "GST"; SupTyp: string; RegRev: "N"; EcmGstin: null; IgstOnIntra: "N" };
  DocDtls: { Typ: "INV"; No: string; Dt: string };
  SellerDtls: Record<string, string | number | null>;
  BuyerDtls: Record<string, string | number | null>;
  ItemList: Record<string, string | number>[];
  ValDtls: Record<string, number>;
  ExpDtls?: Record<string, string | number>;
};

const r2 = (minor: number): Rupees => Math.round(minor) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const clip = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** YYYY-MM-DD → DD/MM/YYYY (IRP date format). */
export function irpDate(ymd: string) {
  const [y, m, d] = ymd.split("-");
  return `${d}/${m}/${y}`;
}

/** First line of an address → Addr1 (≤100), the rest → Addr2 (≤100). */
export function splitAddress(address: string | null | undefined): { line1: string; line2: string } {
  const parts = (address ?? "")
    .split(/\r?\n|,/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return { line1: "", line2: "" };
  const line1 = clip(parts.slice(0, 2).join(", "), 100);
  return { line1, line2: clip(parts.slice(2).join(", "), 100) };
}

/** The six-digit PIN code found in a free-text address, if any. */
export function pincodeIn(address: string | null | undefined) {
  return /\b([1-9]\d{5})\b/.exec(address ?? "")?.[1] ?? null;
}

const isExport = (t: IrpSupplyType) => t === "EXPWP" || t === "EXPWOP";
const isZeroTax = (t: IrpSupplyType) => t === "SEZWOP" || t === "EXPWOP";

function validatePartyCommon(p: IrpParty, role: "SellerDtls" | "BuyerDtls", errors: Issue[]) {
  if (clip(p.legalName, 100).length < 3) errors.push({ field: `${role}.LglNm`, message: `${role === "SellerDtls" ? "Seller" : "Buyer"} legal name must be 3–100 characters.` });
  if (!clip(p.address1, 100)) errors.push({ field: `${role}.Addr1`, message: `${role === "SellerDtls" ? "Seller" : "Buyer"} address line 1 is required.` });
  if (clip(p.location, 50).length < 3) errors.push({ field: `${role}.Loc`, message: `${role === "SellerDtls" ? "Seller" : "Buyer"} city / location must be 3–50 characters.` });
  if (!/^[1-9]\d{5}$/.test(p.pincode.trim())) errors.push({ field: `${role}.Pin`, message: `${role === "SellerDtls" ? "Seller" : "Buyer"} PIN code must be 6 digits (100000–999999).` });
  if (p.phone && !/^\d{6,12}$/.test(p.phone.replace(/\D/g, "").slice(-12))) errors.push({ field: `${role}.Ph`, message: "Phone must be 6–12 digits." });
  if (p.email && (p.email.length < 6 || p.email.length > 100 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email))) errors.push({ field: `${role}.Em`, message: "Email must be a valid address of 6–100 characters." });
}

/**
 * Build and validate the IRP payload for one invoice. `errors` lists everything that would be rejected by the IRP's
 * schema validation; `json` is null while any error remains. `warnings` are advisories that don't block the file.
 */
export function buildIrpInvoice(input: IrpInvoiceInput): IrpResult {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const err = (field: string, message: string) => errors.push({ field, message });
  const sType = input.supplyType;

  // Document
  if (input.status === "draft" || input.status === "void") err("DocDtls.No", "Only sent invoices can be e-invoiced (this one is a " + input.status + ").");
  if (!/^[a-zA-Z1-9][a-zA-Z0-9/-]{0,15}$/.test(input.number)) err("DocDtls.No", "Document number must be 1–16 characters of letters, digits, / or -, and cannot start with 0, / or -.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) err("DocDtls.Dt", "Invoice date is invalid.");
  if (input.baseCurrency !== "INR") err("TranDtls", "India e-invoicing needs a workspace in INR.");

  // Seller
  const seller = input.seller;
  const sellerGstin = seller.gstin.trim().toUpperCase();
  const sellerState = stateCodeOf(seller.state);
  if (!sellerGstin) err("SellerDtls.Gstin", "Add your GSTIN in workspace settings.");
  else if (!isGstinFormat(sellerGstin)) err("SellerDtls.Gstin", `Seller GSTIN “${sellerGstin}” is not a valid 15-character GSTIN.`);
  else {
    if (!isGstinChecksumValid(sellerGstin)) warnings.push({ field: "SellerDtls.Gstin", message: "Seller GSTIN check character doesn't match; the IRP validates GSTINs against the GST master." });
    if (sellerState && sellerGstin.slice(0, 2) !== sellerState) err("SellerDtls.Stcd", `Seller GSTIN state code (${sellerGstin.slice(0, 2)}) doesn't match the workspace state ${seller.state} (${sellerState}).`);
  }
  if (!sellerState && !(sellerGstin && isGstinFormat(sellerGstin))) err("SellerDtls.Stcd", "Set the workspace state so the seller state code can be derived.");
  validatePartyCommon(seller, "SellerDtls", errors);
  const sellerStcd = sellerState ?? sellerGstin.slice(0, 2);

  // Buyer
  const buyer = input.buyer;
  let buyerGstin = buyer.gstin.trim().toUpperCase();
  let buyerStcd: string | null;
  let pos: string | null;
  let buyerPin = buyer.pincode.trim();
  if (isExport(sType)) {
    buyerGstin = "URP";
    buyerStcd = "96";
    pos = "96";
    buyerPin = "999999";
    if (!input.buyerCountry || !/^[A-Z]{2}$/.test(input.buyerCountry) || input.buyerCountry === "IN") err("ExpDtls.CntCode", "Export invoices need the buyer's 2-letter country code (not IN).");
    if (clip(buyer.location, 50).length < 3) err("BuyerDtls.Loc", "Buyer city / location must be 3–50 characters.");
    if (clip(buyer.legalName, 100).length < 3) err("BuyerDtls.LglNm", "Buyer legal name must be 3–100 characters.");
    if (!clip(buyer.address1, 100)) err("BuyerDtls.Addr1", "Buyer address line 1 is required.");
  } else {
    if (!buyerGstin) err("BuyerDtls.Gstin", `Buyer GSTIN is required for ${sType} e-invoices. Add it on the invoice.`);
    else if (!isGstinFormat(buyerGstin)) err("BuyerDtls.Gstin", `Buyer GSTIN “${buyerGstin}” is not a valid 15-character GSTIN.`);
    else {
      if (!isGstinChecksumValid(buyerGstin)) warnings.push({ field: "BuyerDtls.Gstin", message: "Buyer GSTIN check character doesn't match; the IRP validates GSTINs against the GST master." });
      if (buyerGstin === sellerGstin) err("BuyerDtls.Gstin", "Buyer and seller GSTIN are the same.");
    }
    buyerStcd = buyerGstin && isGstinFormat(buyerGstin) ? buyerGstin.slice(0, 2) : null;
    pos = stateCodeOf(input.placeOfSupply ?? seller.state);
    if (!pos) err("BuyerDtls.Pos", "Choose the place of supply (state) on the invoice.");
    validatePartyCommon({ ...buyer, pincode: buyerPin }, "BuyerDtls", errors);
  }

  // Intra-state (CGST+SGST) vs inter-state (IGST) follows the seller state vs place of supply; exports/SEZ are always IGST.
  const intra = sType === "B2B" && !!pos && pos === sellerStcd;

  // Items
  if (!input.lines.length) err("ItemList", "The invoice has no lines.");
  const items: Record<string, string | number>[] = [];
  let assVal = 0;
  let cgstVal = 0;
  let sgstVal = 0;
  let igstVal = 0;
  let totInv = 0;
  input.lines.forEach((l, i) => {
    const n = i + 1;
    const f = `ItemList[${n}]`;
    if (!l.description.trim()) err(`${f}.PrdDesc`, `Line ${n}: description is required.`);
    if (!l.hsn || !/^(\d{4}|\d{6}|\d{8})$/.test(l.hsn)) err(`${f}.HsnCd`, `Line ${n} (${clip(l.description, 30) || "no description"}): HSN/SAC code must be 4, 6 or 8 digits.`);
    if (!(l.quantity > 0)) err(`${f}.Qty`, `Line ${n}: quantity must be more than 0.`);
    if (!GST_RATES.has(l.taxRate)) err(`${f}.GstRt`, `Line ${n}: GST rate ${l.taxRate}% isn't an IRP-accepted rate.`);
    if (isZeroTax(sType) && l.taxAmount > 0) err(`${f}.GstRt`, `Line ${n}: ${sType} supplies can't carry GST. Use zero-rated lines or choose a "with payment of tax" supply type.`);
    const taxable = l.amount;
    const tax = l.taxAmount;
    const split = splitGst(tax, intra);
    const isServc = l.hsn?.startsWith("99") ? "Y" : "N";
    const total = taxable + tax;
    assVal += taxable;
    cgstVal += split.cgst;
    sgstVal += split.sgst;
    igstVal += split.igst;
    totInv += total;
    items.push({
      SlNo: String(n),
      PrdDesc: clip(l.description, 300),
      IsServc: isServc,
      HsnCd: l.hsn ?? "",
      Qty: r3(l.quantity),
      Unit: clip(l.unit || "OTH", 8),
      UnitPrice: r3(taxable / 100 / (l.quantity || 1)),
      TotAmt: r2(taxable),
      Discount: 0,
      PreTaxVal: r2(taxable),
      AssAmt: r2(taxable),
      GstRt: l.taxRate,
      IgstAmt: r2(split.igst),
      CgstAmt: r2(split.cgst),
      SgstAmt: r2(split.sgst),
      CesRt: 0,
      CesAmt: 0,
      CesNonAdvlAmt: 0,
      StateCesRt: 0,
      StateCesAmt: 0,
      StateCesNonAdvlAmt: 0,
      OthChrg: 0,
      TotItemVal: r2(total),
    });
  });

  if (input.lines.length > 1000) err("ItemList", "An e-invoice can have at most 1000 lines.");
  if (totInv <= 0 && input.lines.length) err("ValDtls.TotInvVal", "Invoice total must be more than 0.");
  if (input.foreignCurrency && !isExport(sType)) warnings.push({ field: "ValDtls", message: `This invoice is in ${input.foreignCurrency.code}; values are exported in INR at the invoice's exchange rate.` });
  if (!isExport(sType) && input.foreignCurrency) warnings.push({ field: "TranDtls.SupTyp", message: "Foreign-currency invoices to overseas buyers are usually exports (EXPWP / EXPWOP)." });

  if (errors.length) return { json: null, errors, warnings };

  const invoice: IrpInvoice = {
    Version: IRP_SCHEMA_VERSION,
    TranDtls: { TaxSch: "GST", SupTyp: sType, RegRev: "N", EcmGstin: null, IgstOnIntra: "N" },
    DocDtls: { Typ: "INV", No: input.number, Dt: irpDate(input.date) },
    SellerDtls: {
      Gstin: sellerGstin,
      LglNm: clip(seller.legalName, 100),
      TrdNm: clip(seller.tradeName, 100) || null,
      Addr1: clip(seller.address1, 100),
      Addr2: clip(seller.address2, 100) || null,
      Loc: clip(seller.location, 50),
      Pin: Number(seller.pincode.trim()),
      Stcd: sellerStcd,
      Ph: seller.phone ? seller.phone.replace(/\D/g, "").slice(-12) : null,
      Em: seller.email ?? null,
    },
    BuyerDtls: {
      Gstin: buyerGstin,
      LglNm: clip(buyer.legalName, 100),
      TrdNm: clip(buyer.tradeName, 100) || null,
      Pos: pos!,
      Addr1: clip(buyer.address1, 100),
      Addr2: clip(buyer.address2, 100) || null,
      Loc: clip(buyer.location, 50),
      Pin: Number(buyerPin),
      Stcd: buyerStcd!,
      Ph: buyer.phone ? buyer.phone.replace(/\D/g, "").slice(-12) : null,
      Em: buyer.email ?? null,
    },
    ItemList: items,
    ValDtls: {
      AssVal: r2(assVal),
      CgstVal: r2(cgstVal),
      SgstVal: r2(sgstVal),
      IgstVal: r2(igstVal),
      CesVal: 0,
      StCesVal: 0,
      Discount: 0,
      OthChrg: 0,
      RndOffAmt: 0,
      TotInvVal: r2(totInv),
      ...(input.foreignCurrency ? { TotInvValFc: r2(input.foreignCurrency.total) } : {}),
    },
  };
  if (isExport(sType)) {
    invoice.ExpDtls = { RefClm: "N", ...(input.foreignCurrency ? { ForCur: input.foreignCurrency.code } : {}), CntCode: input.buyerCountry! };
  }
  // Null optionals are dropped: the IRP rejects explicit nulls on some string fields.
  for (const party of [invoice.SellerDtls, invoice.BuyerDtls]) for (const k of Object.keys(party)) if (party[k] === null) delete party[k];
  return { json: invoice, errors, warnings };
}

/** Pretty JSON of one or many invoices as the offline bulk-upload tool expects: an array of invoice objects. */
export function irpBulkJson(invoices: IrpInvoice[]) {
  return JSON.stringify(invoices, null, 2);
}

/* ───────────── Pasted-back IRP response ───────────── */

export type SignedQrPayload = { SellerGstin?: string; BuyerGstin?: string; DocNo?: string; DocTyp?: string; DocDt?: string; TotInvVal?: number; ItemCnt?: number; MainHsnCode?: string; Irn?: string; IrnDt?: string };

/** Decode (not verify) the signed-QR JWT returned by the IRP and pull out its data claim. */
export function parseSignedQr(jwt: string): { ok: true; payload: SignedQrPayload } | { ok: false; error: string } {
  const parts = jwt.trim().split(".");
  if (parts.length !== 3) return { ok: false, error: "The signed QR code should be a JWT with three dot-separated parts." };
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
    const data = typeof claims.data === "string" ? JSON.parse(claims.data) : claims.data;
    if (!data || typeof data !== "object") return { ok: false, error: "The signed QR code has no invoice data." };
    return { ok: true, payload: data as SignedQrPayload };
  } catch {
    return { ok: false, error: "The signed QR code couldn't be decoded." };
  }
}

export type IrpResponseInput = { irn: string; ackNo: string; ackDate: string; signedQr: string };

/**
 * Validate IRN / Ack No / Ack date / signed QR pasted back from the IRP and cross-check the QR contents against the
 * invoice. Returns normalised values (missing IRN is taken from the QR) or a list of problems.
 */
export function validateIrpResponse(
  r: { irn?: string | null; ackNo?: string | null; ackDate?: string | null; signedQr?: string | null },
  invoice: { number: string; sellerGstin: string | null; total: number },
): { ok: true; value: IrpResponseInput } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  let irn = (r.irn ?? "").trim().toLowerCase();
  const ackNo = (r.ackNo ?? "").trim();
  const ackDate = (r.ackDate ?? "").trim();
  const signedQr = (r.signedQr ?? "").replace(/\s+/g, "");
  if (signedQr) {
    const parsed = parseSignedQr(signedQr);
    if (!parsed.ok) errors.push(parsed.error);
    else {
      const p = parsed.payload;
      if (!irn && p.Irn) irn = p.Irn.toLowerCase();
      if (p.Irn && irn && p.Irn.toLowerCase() !== irn) errors.push("The IRN doesn't match the one inside the signed QR code.");
      if (p.DocNo && p.DocNo !== invoice.number) errors.push(`The signed QR is for document ${p.DocNo}, not ${invoice.number}.`);
      if (p.SellerGstin && invoice.sellerGstin && p.SellerGstin !== invoice.sellerGstin) errors.push("The signed QR seller GSTIN doesn't match your GSTIN.");
      if (typeof p.TotInvVal === "number" && Math.abs(p.TotInvVal * 100 - invoice.total) > 100) errors.push("The signed QR invoice value doesn't match this invoice's total.");
    }
  }
  if (!/^[0-9a-f]{64}$/.test(irn)) errors.push("IRN must be 64 hexadecimal characters.");
  if (ackNo && !/^\d{10,15}$/.test(ackNo)) errors.push("Ack No. must be 10–15 digits.");
  if (!ackNo) errors.push("Ack No. is required.");
  if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(ackDate)) errors.push("Ack date must look like 2026-11-30 14:25:00 (YYYY-MM-DD HH:mm:ss).");
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { irn, ackNo, ackDate, signedQr } };
}
