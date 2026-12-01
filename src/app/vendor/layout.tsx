import type { Metadata } from "next";
import { Suspense } from "react";

export const metadata: Metadata = { title: { default: "Supplier portal", template: "%s" }, robots: { index: false, follow: false } };

export default function VendorLayout({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<div className="min-h-dvh" />}>{children}</Suspense>;
}
