import type { Metadata } from "next";
import { Suspense } from "react";

// Secret per-customer links: never indexed, never leaked through the Referer header.
export const metadata: Metadata = {
  title: { default: "Quote", template: "%s · Quote" },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function QuoteLayout({ children }: LayoutProps<"/q">) {
  return <Suspense fallback={<div className="min-h-dvh" />}>{children}</Suspense>;
}
