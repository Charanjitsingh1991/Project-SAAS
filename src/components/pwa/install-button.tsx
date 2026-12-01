"use client";

import { useState, useSyncExternalStore } from "react";
import { Download, Share } from "lucide-react";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
type Mode = "hidden" | "prompt" | "ios";

// Module-level store: beforeinstallprompt fires once per page load, and the sidebar renders this button twice.
let deferred: InstallEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(cb: () => void) {
  if (listeners.size === 0) {
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
  }
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    }
  };
}
function onPrompt(e: Event) {
  e.preventDefault();
  deferred = e as InstallEvent;
  emit();
}
function onInstalled() {
  installed = true;
  deferred = null;
  emit();
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
function isIosSafari() {
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
}
function getMode(): Mode {
  if (installed || isStandalone()) return "hidden";
  if (deferred) return "prompt";
  return isIosSafari() ? "ios" : "hidden";
}

export function InstallButton() {
  const mode = useSyncExternalStore(subscribe, getMode, () => "hidden" as Mode);
  const [hint, setHint] = useState(false);
  if (mode === "hidden") return null;

  const onClick = async () => {
    if (mode === "ios") return setHint((h) => !h);
    const evt = deferred;
    if (!evt) return;
    await evt.prompt();
    const { outcome } = await evt.userChoice;
    // A prompt event can only be used once.
    deferred = null;
    if (outcome === "accepted") installed = true;
    emit();
  };

  return (
    <div>
      <button
        onClick={onClick}
        aria-expanded={mode === "ios" ? hint : undefined}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-line bg-card px-3 text-sm font-medium hover:border-ink"
      >
        <Download className="size-4" aria-hidden /> Install app
      </button>
      {mode === "ios" && hint && (
        <p role="note" className="mt-2 rounded-xl bg-paper-2 px-3 py-2.5 text-xs text-ink-soft">
          Tap <Share className="mx-0.5 inline size-3.5 align-text-bottom" aria-hidden /> <strong>Share</strong>, then <strong>Add to Home Screen</strong>.
        </p>
      )}
    </div>
  );
}
