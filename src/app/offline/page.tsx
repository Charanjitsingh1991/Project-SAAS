import type { Metadata } from "next";
import { WifiOff } from "lucide-react";
import { Logo } from "@/components/logo";

export const metadata: Metadata = { title: "Offline", robots: { index: false } };

export default function OfflinePage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 py-[max(2rem,env(safe-area-inset-top))] text-center">
      <Logo />
      <span className="grid size-16 place-items-center rounded-full bg-paper-2">
        <WifiOff className="size-7 text-ink-soft" aria-hidden />
      </span>
      <div className="max-w-sm space-y-2">
        <h1 className="font-display text-3xl font-bold tracking-tight">You&apos;re offline</h1>
        <p className="text-ink-soft">Check your connection. Your workspace data is only available online, so nothing is lost.</p>
      </div>
      {/* Plain link: an empty href reloads the current page and works before hydration. */}
      <a href="" className="inline-flex h-12 items-center justify-center rounded-full bg-ink px-8 text-sm font-medium text-paper hover:bg-ink/85">
        Try again
      </a>
    </main>
  );
}
