import { notFound } from "next/navigation";
import { iconImage } from "@/components/pwa/icon-image";

const ICONS = {
  "192.png": { size: 192, maskable: false },
  "512.png": { size: 512, maskable: false },
  "maskable-512.png": { size: 512, maskable: true },
} as const;

export function generateStaticParams() {
  return Object.keys(ICONS).map((name) => ({ name }));
}

export async function GET(_req: Request, ctx: RouteContext<"/pwa-icons/[name]">) {
  const { name } = await ctx.params;
  const icon = ICONS[name as keyof typeof ICONS];
  if (!icon) notFound();
  const res = iconImage(icon.size, icon.maskable);
  res.headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return res;
}
