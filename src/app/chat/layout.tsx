import type { Metadata } from "next";
import { Suspense } from "react";

export const metadata: Metadata = { title: "Chat", robots: { index: false, follow: false } };

export default function ChatLayout({ children }: LayoutProps<"/chat">) {
  return <Suspense fallback={<div className="min-h-dvh" />}>{children}</Suspense>;
}
