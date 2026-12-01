"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ChevronDown, Lock, Menu, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type NavItem = { href: string; label: string; icon: React.ReactNode; locked?: boolean; color?: string };

export function NavLinks({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const path = usePathname();
  return (
    <ul className="space-y-0.5">
      {items.map((it) => {
        const active = it.href === "/app" ? path === "/app" : path.startsWith(it.href);
        return (
          <li key={it.href}>
            <Link
              href={it.href}
              onClick={onNavigate}
              className={cn(
                "group flex items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors",
                active ? "bg-ink text-paper" : "text-ink-soft hover:bg-paper-2 hover:text-ink",
              )}
            >
              <span className={cn("grid size-7 place-items-center rounded-lg border border-ink/10", active ? "bg-paper/15 border-paper/20" : it.color ?? "bg-card")}>
                {it.icon}
              </span>
              <span className="flex-1">{it.label}</span>
              {it.locked && <Lock className="size-3.5 opacity-60" />}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function MobileNav({ children }: { children: React.ReactNode }) {
  // Remember the path the drawer opened on: navigating elsewhere closes it without an effect.
  const path = usePathname();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === path;
  const close = () => setOpenAt(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpenAt(null);
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  return (
    <div className="lg:hidden">
      <button
        onClick={() => setOpenAt(path)}
        aria-label="Open menu"
        aria-expanded={open}
        aria-controls="mobile-drawer"
        className="grid size-11 place-items-center rounded-full bg-ink text-paper"
      >
        <Menu className="size-5" />
      </button>
      <div
        className={cn("fixed inset-0 z-40 bg-ink/40 transition-opacity duration-200", open ? "opacity-100" : "pointer-events-none opacity-0")}
        onClick={close}
        aria-hidden
      />
      <aside
        id="mobile-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Navigation"
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-[min(86vw,22rem)] flex-col bg-paper shadow-2xl transition-[transform,visibility] duration-200 ease-out",
          open ? "visible translate-x-0" : "invisible -translate-x-full",
        )}
      >
        <div className="flex h-[calc(4rem+env(safe-area-inset-top))] shrink-0 items-end justify-between border-b border-line px-4 pb-2.5">
          <span className="font-display text-lg font-bold tracking-tight">Menu</span>
          <button onClick={close} aria-label="Close menu" className="grid size-11 place-items-center rounded-full hover:bg-paper-2">
            <X className="size-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div>
      </aside>
    </div>
  );
}

export function OrgSwitcher({
  orgs,
  currentId,
  action,
}: {
  orgs: { id: number; name: string; role: string }[];
  currentId: number;
  action: (fd: FormData) => Promise<void>;
}) {
  const current = orgs.find((o) => o.id === currentId);
  if (orgs.length < 2) {
    return (
      <div className="rounded-xl border border-line bg-card px-3 py-2">
        <p className="truncate text-sm font-semibold">{current?.name}</p>
        <p className="font-mono text-[10px] tracking-widest text-ink-mute uppercase">{current?.role}</p>
      </div>
    );
  }
  return (
    <form action={action} className="relative">
      <select
        name="orgId"
        defaultValue={currentId}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        aria-label="Switch workspace"
        className="w-full cursor-pointer appearance-none rounded-xl border border-line bg-card py-2 pr-8 pl-3 text-sm font-semibold outline-none hover:border-ink"
      >
        {orgs.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name} · {o.role}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2" />
    </form>
  );
}
