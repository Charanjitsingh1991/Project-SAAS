"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

// Production only: the dev server's un-hashed chunks must never be served from a cache.
// NEXT_PUBLIC_PWA_DEV=1 opts in for local verification.
const ENABLED = process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_PWA_DEV === "1";

export function RegisterServiceWorker() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    if (!ENABLED || !("serviceWorker" in navigator)) return;
    let reloading = false;
    let registration: ServiceWorkerRegistration | undefined;

    const watch = (reg: ServiceWorkerRegistration) => {
      // A waiting worker next to an active controller means an update is ready.
      if (reg.waiting && navigator.serviceWorker.controller) setWaiting(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const next = reg.installing;
        next?.addEventListener("statechange", () => {
          if (next.state === "installed" && navigator.serviceWorker.controller) setWaiting(next);
        });
      });
    };

    const onControllerChange = () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    };
    const checkForUpdate = () => {
      if (document.visibilityState === "visible") registration?.update().catch(() => {});
    };

    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    document.addEventListener("visibilitychange", checkForUpdate);
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((reg) => {
        registration = reg;
        watch(reg);
      })
      .catch(() => {});

    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", checkForUpdate);
    };
  }, []);

  if (!waiting) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-[70] mx-auto flex max-w-sm items-center gap-3 rounded-2xl bg-ink px-4 py-3 text-sm text-paper shadow-xl print:hidden"
    >
      <RefreshCw className="size-4 shrink-0" aria-hidden />
      <span className="flex-1">New version available</span>
      <button
        onClick={() => waiting.postMessage({ type: "SKIP_WAITING" })}
        className="h-10 shrink-0 rounded-full bg-signal px-4 font-medium text-white hover:bg-signal/90"
      >
        Refresh
      </button>
      <button onClick={() => setWaiting(null)} aria-label="Dismiss" className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-paper/10">
        ×
      </button>
    </div>
  );
}
