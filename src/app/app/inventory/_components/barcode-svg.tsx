import { code128Bars, isEncodable } from "@/lib/barcode";

const QUIET = 10;

/** Code 128 barcode as inline SVG; stretches to its container width. */
export function BarcodeSvg({ value, height = 44, className }: { value: string; height?: number; className?: string }) {
  if (!isEncodable(value)) return <p className={className}>{value}</p>;
  const { bars, modules } = code128Bars(value);
  const width = modules + QUIET * 2;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={`Barcode ${value}`} className={className} style={{ width: "100%", height }} shapeRendering="crispEdges">
      <rect width={width} height={height} fill="#fff" />
      <g fill="#000">
        {bars.map((b) => (
          <rect key={b.x} x={b.x + QUIET} y={0} width={b.w} height={height} />
        ))}
      </g>
    </svg>
  );
}
