import { ImageResponse } from "next/og";

const INK = "#141412";
const PAPER = "#f4f1ea";
const SIGNAL = "#ff4d1c";

/**
 * The saasmodels.tech logo mark (see components/logo.tsx) as a PNG.
 * "maskable" is full-bleed with the mark inside the 80% safe zone so OS masks never crop it;
 * otherwise the tile keeps the logo's rounded corners on a transparent background.
 */
export function iconImage(size: number, maskable = false) {
  // The mark occupies a 18-unit grid (7..25) in the 32-unit logo viewBox.
  const unit = maskable ? (size * 0.5) / 18 : size / 32;
  const origin = maskable ? size * 0.25 : 7 * unit;
  const cell = 8 * unit;
  const gap = 10 * unit;
  const square = (col: number, row: number, fill: string, round: number) => (
    <div
      key={`${col}${row}`}
      style={{
        position: "absolute",
        left: origin + col * gap,
        top: origin + row * gap,
        width: cell,
        height: cell,
        borderRadius: round * unit,
        background: fill,
      }}
    />
  );
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          position: "relative",
          background: INK,
          borderRadius: maskable ? 0 : size * (7 / 32),
        }}
      >
        {square(0, 0, PAPER, 2)}
        {square(1, 0, PAPER, 2)}
        {square(0, 1, PAPER, 2)}
        {square(1, 1, SIGNAL, 4)}
      </div>
    ),
    { width: size, height: size },
  );
}
