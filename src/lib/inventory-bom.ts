/** Pure bill-of-materials maths (no I/O): explosion, scrap, multi-level roll-up and availability. */

export type BomLineDef = {
  componentId: number;
  quantity: number;
  scrapPct: number;
};
export type BomDef = {
  id: number;
  productId: number;
  /** Finished units produced by one run of the BOM. */
  outputQty: number;
  /** Minor units per finished unit. */
  labourPerUnit: number;
  overheadPerUnit: number;
  lines: BomLineDef[];
};
/** Active BOM per finished product. */
export type BomIndex = Map<number, BomDef>;

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function indexBoms(boms: BomDef[]): BomIndex {
  return new Map(boms.map((b) => [b.productId, b]));
}

/** Component quantity needed to make `produceQty` finished units, including scrap. */
export function requiredQty(line: BomLineDef, outputQty: number, produceQty: number) {
  return round6(line.quantity * (produceQty / outputQty) * (1 + line.scrapPct / 100));
}

/** Direct (single-level) component requirements for `produceQty` units. */
export function directRequirements(bom: BomDef, produceQty: number) {
  const merged = new Map<number, number>();
  for (const l of bom.lines) merged.set(l.componentId, round6((merged.get(l.componentId) ?? 0) + requiredQty(l, bom.outputQty, produceQty)));
  return [...merged].map(([componentId, quantity]) => ({
    componentId,
    quantity,
  }));
}

export class BomCycleError extends Error {}

/** Throws when making `productId` would (transitively) need itself. */
export function assertNoCycle(index: BomIndex, productId: number, path: number[] = []) {
  if (path.includes(productId)) throw new BomCycleError("This BOM would make a product a component of itself.");
  const bom = index.get(productId);
  if (!bom) return;
  for (const l of bom.lines) assertNoCycle(index, l.componentId, [...path, productId]);
}

export type ExplodedRow = {
  productId: number;
  level: number;
  quantity: number;
  manufactured: boolean;
};

/**
 * Multi-level explosion. `tree` lists every component at every level (parents before children);
 * `raw` is the net requirement of the leaves (products with no BOM) — what must actually be bought/held.
 */
export function explodeBom(index: BomIndex, productId: number, qty: number) {
  assertNoCycle(index, productId);
  const tree: ExplodedRow[] = [];
  const raw = new Map<number, number>();
  const walk = (pid: number, q: number, level: number) => {
    const bom = index.get(pid);
    if (!bom) return;
    for (const r of directRequirements(bom, q)) {
      const sub = index.get(r.componentId);
      tree.push({
        productId: r.componentId,
        level,
        quantity: r.quantity,
        manufactured: !!sub,
      });
      if (sub) walk(r.componentId, r.quantity, level + 1);
      else raw.set(r.componentId, round6((raw.get(r.componentId) ?? 0) + r.quantity));
    }
  };
  walk(productId, qty, 1);
  return {
    tree,
    raw: [...raw].map(([componentId, quantity]) => ({ componentId, quantity })),
  };
}

export type CostBreakdown = {
  material: number;
  labour: number;
  overhead: number;
  total: number;
  perUnit: number;
};

/**
 * Standard (roll-up) cost of making `qty` units: components are valued with `costOf` (minor units per unit),
 * except components that have their own BOM, which are rolled up recursively. Labour/overhead apply per finished unit.
 */
export function rollUpCost(index: BomIndex, productId: number, qty: number, costOf: (productId: number) => number): CostBreakdown {
  assertNoCycle(index, productId);
  const bom = index.get(productId);
  if (!bom) {
    const material = Math.round(qty * costOf(productId));
    return {
      material,
      labour: 0,
      overhead: 0,
      total: material,
      perUnit: qty ? Math.round(material / qty) : 0,
    };
  }
  let material = 0;
  let labour = Math.round(qty * bom.labourPerUnit);
  let overhead = Math.round(qty * bom.overheadPerUnit);
  for (const r of directRequirements(bom, qty)) {
    if (index.has(r.componentId)) {
      const sub = rollUpCost(index, r.componentId, r.quantity, costOf);
      material += sub.material;
      labour += sub.labour;
      overhead += sub.overhead;
    } else {
      material += Math.round(r.quantity * costOf(r.componentId));
    }
  }
  const total = material + labour + overhead;
  return {
    material,
    labour,
    overhead,
    total,
    perUnit: qty ? Math.round(total / qty) : 0,
  };
}

/** Actual production cost from consumed component costs plus absorbed labour/overhead. */
export function productionCost(
  consumed: { quantity: number; unitCost: number }[],
  qty: number,
  labourPerUnit: number,
  overheadPerUnit: number,
): CostBreakdown {
  const material = consumed.reduce((s, c) => s + Math.round(c.quantity * c.unitCost), 0);
  const labour = Math.round(qty * labourPerUnit);
  const overhead = Math.round(qty * overheadPerUnit);
  const total = material + labour + overhead;
  return {
    material,
    labour,
    overhead,
    total,
    perUnit: qty ? Math.round(total / qty) : 0,
  };
}

export type AvailabilityRow = {
  componentId: number;
  required: number;
  available: number;
  shortage: number;
  manufactured: boolean;
};

/** Compare requirements with on-hand quantities; `shortage` is zero when covered. */
export function availability(
  requirements: { componentId: number; quantity: number }[],
  onHand: (productId: number) => number,
  index?: BomIndex,
): AvailabilityRow[] {
  return requirements.map((r) => {
    const available = onHand(r.componentId);
    return {
      componentId: r.componentId,
      required: r.quantity,
      available,
      shortage: Math.max(0, round6(r.quantity - Math.max(0, available))),
      manufactured: !!index?.has(r.componentId),
    };
  });
}
