import assert from "node:assert/strict";
import { test } from "node:test";
import { CODE128_PATTERNS, code128Bars, code128Checksum, code128Pattern, code128Svg, code128Values, isEncodable, labelCode } from "../barcode";
import {
  allocateFefo,
  allocateSerialsFifo,
  applyManualPicks,
  autoBatchNo,
  daysUntil,
  expiryStatus,
  fefoOrder,
  parseSerialList,
  serialListError,
  type BatchLot,
} from "../inventory-batches";
import {
  assertNoCycle,
  availability,
  BomCycleError,
  directRequirements,
  explodeBom,
  indexBoms,
  productionCost,
  requiredQty,
  rollUpCost,
  type BomDef,
} from "../inventory-bom";

/* ───────────── Batches: FEFO ───────────── */

const lot = (batchId: number, expiryDate: string | null, quantity: number, receivedAt = batchId): BatchLot => ({ batchId, batchNo: `B${batchId}`, expiryDate, receivedAt, quantity });

test("FEFO orders by expiry, no-expiry last, then oldest receipt", () => {
  const order = fefoOrder([lot(1, null, 5), lot(2, "2027-03-01", 5), lot(3, "2027-01-15", 5), lot(4, "2027-01-15", 5, 0)]).map((l) => l.batchId);
  assert.deepEqual(order, [4, 3, 2, 1]);
});

test("FEFO allocation drains the earliest-expiring batch first and spans batches", () => {
  const lots = [lot(1, "2027-06-01", 10), lot(2, "2027-02-01", 4), lot(3, "2027-03-01", 20)];
  const r = allocateFefo(lots, 9);
  assert.deepEqual(r.allocations, [
    { batchId: 2, quantity: 4 },
    { batchId: 3, quantity: 5 },
  ]);
  assert.equal(r.shortfall, 0);
});

test("FEFO reports a shortfall instead of failing when tracked stock runs out", () => {
  const r = allocateFefo([lot(1, "2027-02-01", 3), lot(2, "2027-03-01", 0)], 10);
  assert.deepEqual(r.allocations, [{ batchId: 1, quantity: 3 }]);
  assert.equal(r.shortfall, 7);
});

test("FEFO can skip expired lots for sales", () => {
  const lots = [lot(1, "2026-01-01", 10), lot(2, "2027-02-01", 10)];
  assert.deepEqual(allocateFefo(lots, 4, { today: "2026-06-01", skipExpired: true }).allocations, [{ batchId: 2, quantity: 4 }]);
  assert.deepEqual(allocateFefo(lots, 4).allocations, [{ batchId: 1, quantity: 4 }]);
});

test("fractional quantities allocate without float drift", () => {
  const r = allocateFefo([lot(1, "2027-01-01", 0.3), lot(2, "2027-02-01", 5)], 0.5);
  assert.deepEqual(r.allocations, [
    { batchId: 1, quantity: 0.3 },
    { batchId: 2, quantity: 0.2 },
  ]);
});

test("manual batch picks must be available and cover the quantity exactly", () => {
  const lots = [lot(1, "2027-01-01", 5), lot(2, "2027-02-01", 5)];
  assert.deepEqual(applyManualPicks(lots, [{ batchId: 2, quantity: 3 }], 3).allocations, [{ batchId: 2, quantity: 3 }]);
  assert.match(applyManualPicks(lots, [{ batchId: 2, quantity: 6 }], 6).error ?? "", /Only 5 available/);
  assert.match(applyManualPicks(lots, [{ batchId: 9, quantity: 1 }], 1).error ?? "", /no stock/);
  assert.match(applyManualPicks(lots, [{ batchId: 1, quantity: 2 }], 3).error ?? "", /cover 2 but 3/);
});

test("expiry classification and auto batch numbers", () => {
  assert.equal(daysUntil("2026-12-31", "2026-12-01"), 30);
  assert.equal(expiryStatus(null, "2026-12-01"), "none");
  assert.equal(expiryStatus("2026-11-30", "2026-12-01"), "expired");
  assert.equal(expiryStatus("2026-12-01", "2026-12-01"), "expiring");
  assert.equal(expiryStatus("2026-12-31", "2026-12-01", 30), "expiring");
  assert.equal(expiryStatus("2027-01-01", "2026-12-01", 30), "ok");
  assert.equal(autoBatchNo("receipt", "PO-0004", "2026-12-01"), "PO-0004");
  assert.equal(autoBatchNo("adjustment", "Adjustment", "2026-12-01"), "ADJ-20261201");
  assert.equal(autoBatchNo("opening", "Opening stock", "2026-12-01"), "OPEN-20261201");
});

/* ───────────── Serials ───────────── */

test("serial lists parse from lines, commas and scanner input", () => {
  assert.deepEqual(parseSerialList("A1\nA2, A3;\n\n  A4  "), ["A1", "A2", "A3", "A4"]);
  assert.deepEqual(parseSerialList(undefined), []);
});

test("serial numbers must match the quantity and be unique", () => {
  assert.equal(serialListError(["A", "B"], 2), null);
  assert.match(serialListError(["A"], 2) ?? "", /exactly 2/);
  assert.match(serialListError(["A", "a"], 2) ?? "", /listed twice/);
  assert.match(serialListError(["A"], 1.5) ?? "", /whole-number/);
  assert.match(serialListError(["x".repeat(81)], 1) ?? "", /too long/);
});

test("serials leave oldest-received first", () => {
  const units = [
    { serialId: 3, serialNo: "S3", receivedAt: 300 },
    { serialId: 1, serialNo: "S1", receivedAt: 100 },
    { serialId: 2, serialNo: "S2", receivedAt: 100 },
  ];
  const r = allocateSerialsFifo(units, 2);
  assert.deepEqual(r.picked.map((u) => u.serialNo), ["S1", "S2"]);
  assert.equal(allocateSerialsFifo(units, 5).shortfall, 2);
});

/* ───────────── BOM ───────────── */

const bom = (id: number, productId: number, lines: [number, number, number?][], extra: Partial<BomDef> = {}): BomDef => ({
  id,
  productId,
  outputQty: 1,
  labourPerUnit: 0,
  overheadPerUnit: 0,
  lines: lines.map(([componentId, quantity, scrapPct]) => ({ componentId, quantity, scrapPct: scrapPct ?? 0 })),
  ...extra,
});

// 100 = premium kit ← 10 (basic kit, sub-assembly) + 3 mouse + 4 box (2% scrap); 10 ← 1 pen box + 2 paper + 5 tape (5% scrap)
const PREMIUM = bom(1, 100, [[10, 1], [3, 1], [4, 1, 2]], { labourPerUnit: 9000, overheadPerUnit: 3000 });
const BASIC = bom(2, 10, [[1, 1], [2, 2], [5, 1, 5]], { labourPerUnit: 4000, overheadPerUnit: 1500 });
const COST: Record<number, number> = { 1: 22000, 2: 28000, 3: 45000, 4: 3800, 5: 6500 };
const costOf = (id: number) => COST[id] ?? 0;

test("scrap inflates component requirements and output quantity scales them", () => {
  assert.equal(requiredQty({ componentId: 5, quantity: 1, scrapPct: 5 }, 1, 20), 21);
  // A BOM that makes 4 units from 2 of component → 5 units need 2.5
  assert.equal(requiredQty({ componentId: 1, quantity: 2, scrapPct: 0 }, 4, 5), 2.5);
  assert.deepEqual(directRequirements(BASIC, 24), [
    { componentId: 1, quantity: 24 },
    { componentId: 2, quantity: 48 },
    { componentId: 5, quantity: 25.2 },
  ]);
});

test("multi-level explosion walks sub-assemblies and nets raw materials", () => {
  const index = indexBoms([PREMIUM, BASIC]);
  const { tree, raw } = explodeBom(index, 100, 10);
  assert.deepEqual(
    tree.map((t) => [t.productId, t.level, t.quantity, t.manufactured]),
    [
      [10, 1, 10, true],
      [1, 2, 10, false],
      [2, 2, 20, false],
      [5, 2, 10.5, false],
      [3, 1, 10, false],
      [4, 1, 10.2, false],
    ],
  );
  assert.deepEqual(Object.fromEntries(raw.map((r) => [r.componentId, r.quantity])), { 1: 10, 2: 20, 5: 10.5, 3: 10, 4: 10.2 });
});

test("BOM cycles are rejected", () => {
  const a = bom(1, 100, [[10, 1]]);
  const b = bom(2, 10, [[100, 1]]);
  assert.throws(() => assertNoCycle(indexBoms([a, b]), 100), BomCycleError);
  assert.throws(() => explodeBom(indexBoms([a, b]), 10, 1), BomCycleError);
  assert.doesNotThrow(() => assertNoCycle(indexBoms([PREMIUM, BASIC]), 100));
});

test("rolled-up cost values sub-assemblies recursively and adds labour and overhead per unit", () => {
  const index = indexBoms([PREMIUM, BASIC]);
  const basic = rollUpCost(index, 10, 1, costOf);
  // materials 22000 + 2×28000 + 1.05×6500 (6825) = 84825; labour/overhead 4000 + 1500
  assert.deepEqual(basic, { material: 84825, labour: 4000, overhead: 1500, total: 90325, perUnit: 90325 });

  const premium = rollUpCost(index, 100, 2, costOf);
  // per unit: basic kit 90325 + mouse 45000 + box 1.02×3800 (3876) + own 9000 + 3000
  assert.equal(premium.material, 2 * (84825 + 45000 + 3876));
  assert.equal(premium.labour, 2 * (4000 + 9000));
  assert.equal(premium.overhead, 2 * (1500 + 3000));
  assert.equal(premium.total, premium.material + premium.labour + premium.overhead);
  assert.equal(premium.perUnit, 90325 + 45000 + 3876 + 12000);
});

test("a product without a BOM rolls up to its own cost", () => {
  assert.deepEqual(rollUpCost(new Map(), 3, 4, costOf), { material: 180000, labour: 0, overhead: 0, total: 180000, perUnit: 45000 });
});

test("actual production cost uses consumed costs plus absorbed labour/overhead", () => {
  const c = productionCost(
    [
      { quantity: 24, unitCost: 22000 },
      { quantity: 48, unitCost: 28000 },
      { quantity: 25.2, unitCost: 6500 },
    ],
    24,
    4000,
    1500,
  );
  assert.equal(c.material, 528000 + 1344000 + 163800);
  assert.equal(c.labour, 96000);
  assert.equal(c.overhead, 36000);
  assert.equal(c.total, c.material + c.labour + c.overhead);
  assert.equal(c.perUnit, Math.round(c.total / 24));
});

test("availability flags shortages and sub-assemblies", () => {
  const stock: Record<number, number> = { 10: 4, 3: 50, 4: -2 };
  const rows = availability(directRequirements(PREMIUM, 10), (id) => stock[id] ?? 0, indexBoms([PREMIUM, BASIC]));
  assert.deepEqual(rows.map((r) => [r.componentId, r.required, r.available, r.shortage, r.manufactured]), [
    [10, 10, 4, 6, true],
    [3, 10, 50, 0, false],
    [4, 10.2, -2, 10.2, false],
  ]);
});

/* ───────────── Code 128 ───────────── */

test("Code 128 symbol table is complete: 106 six-element patterns of width 11 plus the stop", () => {
  assert.equal(CODE128_PATTERNS.length, 107);
  CODE128_PATTERNS.forEach((p, i) => {
    const width = [...p].reduce((s, c) => s + Number(c), 0);
    assert.equal(p.length, i === 106 ? 7 : 6, `pattern ${i} length`);
    assert.equal(width, i === 106 ? 13 : 11, `pattern ${i} width`);
  });
  assert.equal(new Set(CODE128_PATTERNS).size, 107);
});

test("Code 128 B: start, data, mod-103 check digit and stop for a known value", () => {
  // "A" = 33 → check (104 + 1×33) mod 103 = 34
  assert.deepEqual(code128Values("A"), [104, 33, 34, 106]);
  assert.equal(code128Pattern("A"), "211214" + "111323" + "131123" + "2331112");
  // "Hello": 104 + 1·40 + 2·69 + 3·76 + 4·76 + 5·79 = 1209 → 1209 mod 103 = 76
  assert.equal(code128Checksum([104, 40, 69, 76, 76, 79]), 76);
  assert.deepEqual(code128Values("Hello"), [104, 40, 69, 76, 76, 79, 76, 106]);
});

test("Code 128 C packs digit pairs; odd runs and mixed text switch code sets", () => {
  // "1234": 105 + 1·12 + 2·34 = 185 → 185 mod 103 = 82
  assert.deepEqual(code128Values("1234"), [105, 12, 34, 82, 106]);
  assert.equal(code128Pattern("1234"), "211232" + "112232" + "131123" + "121241" + "2331112");
  // 5 digits: pairs in set C then the odd digit in set B
  assert.deepEqual(code128Values("12345").slice(0, 4), [105, 12, 34, 100]);
  // Letters then a long digit run: B → C
  const mixed = code128Values("AB1234567890");
  assert.equal(mixed[0], 104);
  assert.ok(mixed.includes(99), "switches to set C");
  // Digits in the middle of text stay in B when the run is short
  assert.ok(!code128Values("A12B").includes(99));
});

test("every encoded symbol decodes back with a valid check character", () => {
  const decode = (text: string) => {
    const pattern = code128Pattern(text);
    const values: number[] = [];
    let i = 0;
    while (i < pattern.length - 7) {
      const sym = pattern.slice(i, i + 6);
      values.push(CODE128_PATTERNS.indexOf(sym as (typeof CODE128_PATTERNS)[number]));
      i += 6;
    }
    assert.equal(pattern.slice(i), CODE128_PATTERNS[106]);
    return values;
  };
  for (const text of ["ELEC-001", "8901200100001", "SKU 12/34", "a~Z", "00", "1234567890123456", "LT14-0001", "~"]) {
    const v = decode(text);
    assert.ok(v.every((x) => x >= 0 && x < 106), `${text}: known symbols`);
    const check = v.pop()!;
    assert.equal(check, code128Checksum(v), `${text}: check digit`);
  }
});

test("barcode geometry and SVG output", () => {
  const { bars, modules } = code128Bars("A");
  assert.equal(modules, 11 * 3 + 13);
  assert.equal(bars.length, 3 * 3 + 4);
  assert.ok(bars.every((b, i) => b.w > 0 && (i === 0 || b.x > bars[i - 1].x)));
  const svg = code128Svg("ELEC-001", { moduleWidth: 2, height: 50 });
  assert.match(svg, /^<svg /);
  assert.equal((svg.match(/<rect x=/g) ?? []).length, code128Bars("ELEC-001").bars.length);
  assert.equal(isEncodable("héllo"), false);
  assert.throws(() => code128Values("héllo"));
  assert.throws(() => code128Values(""));
});

test("labels use the barcode when set and fall back to the SKU", () => {
  assert.equal(labelCode({ barcode: "8901200100001", sku: "ELEC-001" }), "8901200100001");
  assert.equal(labelCode({ barcode: null, sku: "ELEC-001" }), "ELEC-001");
  assert.equal(labelCode({ barcode: "  ", sku: "ELEC-001" }), "ELEC-001");
  assert.equal(labelCode({ barcode: "bär", sku: "ELEC-001" }), "ELEC-001");
});
