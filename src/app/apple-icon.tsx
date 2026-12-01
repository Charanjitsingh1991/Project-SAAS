import { iconImage } from "@/components/pwa/icon-image";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

// iOS applies its own rounding and fills transparency with black, so ship a full-bleed tile.
export default function AppleIcon() {
  return iconImage(180, true);
}
