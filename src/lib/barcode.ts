/*
 * Code 128 encoder (no dependencies). Pure functions — safe on server and client.
 * Chooses code set B for text and code set C for runs of 4+ digits, adds the mod-103 check
 * character and the stop pattern, and returns bar geometry that renders as SVG.
 */

/** Bar/space widths (bar first) for symbol values 0–106; 106 is the stop pattern. */
export const CODE128_PATTERNS = [
  "212222",
  "222122",
  "222221",
  "121223",
  "121322",
  "131222",
  "122213",
  "122312",
  "132212",
  "221213",
  "221312",
  "231212",
  "112232",
  "122132",
  "122231",
  "113222",
  "123122",
  "123221",
  "223211",
  "221132",
  "221231",
  "213212",
  "223112",
  "312131",
  "311222",
  "321122",
  "321221",
  "312212",
  "322112",
  "322211",
  "212123",
  "212321",
  "232121",
  "111323",
  "131123",
  "131321",
  "112313",
  "132113",
  "132311",
  "211313",
  "231113",
  "231311",
  "112133",
  "112331",
  "132131",
  "113123",
  "113321",
  "133121",
  "313121",
  "211331",
  "231131",
  "213113",
  "213311",
  "213131",
  "311123",
  "311321",
  "331121",
  "312113",
  "312311",
  "332111",
  "314111",
  "221411",
  "431111",
  "111224",
  "111422",
  "121124",
  "121421",
  "141122",
  "141221",
  "112214",
  "112412",
  "122114",
  "122411",
  "142112",
  "142211",
  "241211",
  "221114",
  "413111",
  "241112",
  "134111",
  "111242",
  "121142",
  "121241",
  "114212",
  "124112",
  "124211",
  "411212",
  "421112",
  "421211",
  "212141",
  "214121",
  "412121",
  "111143",
  "111341",
  "131141",
  "114113",
  "114311",
  "411113",
  "411311",
  "113141",
  "114131",
  "311141",
  "411131",
  "211412",
  "211214",
  "211232",
  "2331112",
] as const;

const START_B = 104;
const START_C = 105;
const CODE_B = 100;
const CODE_C = 99;
const STOP = 106;

export class Code128Error extends Error {}

/** Code 128 B covers printable ASCII (space … DEL-1). */
export function isEncodable(text: string) {
  if (!text) return false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 || c > 126) return false;
  }
  return true;
}

/** Symbol values (start, data, check, stop) for `text`. */
export function code128Values(text: string): number[] {
  if (!isEncodable(text)) throw new Code128Error("Code 128 supports printable ASCII text only.");
  const values: number[] = [];
  let set: "B" | "C" | null = null;
  let i = 0;
  while (i < text.length) {
    // Digit runs of 4+ at either end (6+ in the middle) pack two digits per symbol in set C.
    let run = 0;
    while (i + run < text.length && /\d/.test(text[i + run])) run++;
    const atEdge = i === 0 || i + run === text.length;
    if (run >= 4 && (atEdge || run >= 6 || set === "C")) {
      const pairs = Math.floor(run / 2);
      if (set === null) values.push(START_C);
      else if (set !== "C") values.push(CODE_C);
      set = "C";
      for (let p = 0; p < pairs; p++) values.push(Number(text.slice(i + p * 2, i + p * 2 + 2)));
      i += pairs * 2;
      continue;
    }
    if (set === null) values.push(START_B);
    else if (set !== "B") values.push(CODE_B);
    set = "B";
    values.push(text.charCodeAt(i) - 32);
    i++;
  }
  const check = code128Checksum(values);
  return [...values, check, STOP];
}

/** Mod-103 check character: (start + Σ position × value) mod 103. */
export function code128Checksum(valuesWithoutCheck: number[]) {
  let sum = valuesWithoutCheck[0];
  for (let i = 1; i < valuesWithoutCheck.length; i++) sum += i * valuesWithoutCheck[i];
  return sum % 103;
}

/** Concatenated bar/space widths, e.g. "211214…2331112". */
export function code128Pattern(text: string) {
  return code128Values(text)
    .map((v) => CODE128_PATTERNS[v])
    .join("");
}

export type Code128Bars = { bars: { x: number; w: number }[]; modules: number };

/** Black bars in module units (quiet zones excluded). */
export function code128Bars(text: string): Code128Bars {
  const pattern = code128Pattern(text);
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  for (let i = 0; i < pattern.length; i++) {
    const w = Number(pattern[i]);
    if (i % 2 === 0) bars.push({ x, w });
    x += w;
  }
  return { bars, modules: x };
}

/** Standalone SVG markup (for downloads / tests). Quiet zone of 10 modules each side. */
export function code128Svg(text: string, opts: { moduleWidth?: number; height?: number } = {}) {
  const mw = opts.moduleWidth ?? 2;
  const height = opts.height ?? 60;
  const { bars, modules } = code128Bars(text);
  const quiet = 10;
  const width = (modules + quiet * 2) * mw;
  const rects = bars.map((b) => `<rect x="${(b.x + quiet) * mw}" y="0" width="${b.w * mw}" height="${height}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${text.replace(/[<>&"]/g, "")}"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

/** Text a scanner should produce for a label: the product's barcode when set, otherwise its SKU. */
export function labelCode(p: { barcode: string | null; sku: string }) {
  const code = (p.barcode ?? "").trim();
  return code && isEncodable(code) ? code : p.sku;
}
