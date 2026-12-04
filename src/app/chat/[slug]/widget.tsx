"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Send, X } from "lucide-react";
import { cn } from "@/lib/utils";

type Msg = { id: number; from: "agent" | "you"; body: string; at: number };

const POLL_MS = 4000;

/** Session token in localStorage (falls back to memory when storage is blocked, e.g. third-party iframes). */
let memoryToken: string | null = null;
function useSessionToken(slug: string) {
  const key = `saasmodels-chat:${slug}`;
  const subscribe = useCallback((cb: () => void) => {
    window.addEventListener("storage", cb);
    window.addEventListener("saasmodels-chat-token", cb);
    return () => {
      window.removeEventListener("storage", cb);
      window.removeEventListener("saasmodels-chat-token", cb);
    };
  }, []);
  const read = () => {
    try {
      return localStorage.getItem(key) ?? memoryToken;
    } catch {
      return memoryToken;
    }
  };
  const token = useSyncExternalStore(subscribe, read, () => null);
  const write = (t: string | null) => {
    memoryToken = t;
    try {
      if (t) localStorage.setItem(key, t);
      else localStorage.removeItem(key);
    } catch {
      /* storage blocked: memory only */
    }
    window.dispatchEvent(new Event("saasmodels-chat-token"));
  };
  return [token, write] as const;
}

export function ChatWidget({ slug, orgName, greeting }: { slug: string; orgName: string; greeting: string }) {
  const [token, setToken] = useSessionToken(slug);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState(""); // honeypot
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const last = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);
  const api = `/api/chat/${encodeURIComponent(slug)}/messages`;

  const merge = useCallback((incoming: Msg[]) => {
    if (!incoming.length) return;
    setMessages((cur) => {
      const seen = new Set(cur.map((m) => m.id));
      const next = [...cur, ...incoming.filter((m) => !seen.has(m.id))];
      last.current = next.reduce((mx, m) => Math.max(mx, m.id), 0);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!token) return;
    let stop = false;
    async function poll() {
      if (document.visibilityState === "hidden") return;
      try {
        const res = await fetch(`${api}?token=${encodeURIComponent(token!)}&after=${last.current}`, { cache: "no-store" });
        const data = (await res.json()) as { messages?: Msg[]; reset?: boolean };
        if (stop) return;
        if (data.reset) {
          setToken(null);
          setMessages([]);
          last.current = 0;
        } else merge(data.messages ?? []);
      } catch {
        /* offline: retry on the next tick */
      }
    }
    void poll();
    const t = setInterval(poll, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setToken only wraps stable browser APIs
  }, [token, api, merge]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (sending || !text.trim()) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(token ? { token, message: text, website } : { name, email, message: text, website }),
      });
      const data = (await res.json()) as { token?: string; messages?: Msg[]; error?: string; reset?: boolean };
      if (!res.ok) {
        setError(data.error ?? "Could not send your message.");
        if (data.reset) {
          setToken(null);
          setMessages([]);
          last.current = 0;
        }
        return;
      }
      setText("");
      if (data.token && data.token !== token) setToken(data.token);
      merge(data.messages ?? []);
    } catch {
      setError("You appear to be offline. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-dvh flex-col bg-card">
      <header className="flex items-center justify-between gap-3 bg-ink px-4 py-3 text-paper">
        <div className="min-w-0">
          <p className="truncate font-display font-semibold">{orgName}</p>
          <p className="text-xs text-paper/70">Typically replies within a few minutes</p>
        </div>
        <button type="button" aria-label="Close chat" onClick={() => window.parent.postMessage({ type: "saasmodels-chat-close" }, "*")} className="rounded-full p-1.5 hover:bg-paper/10">
          <X className="size-4" />
        </button>
      </header>

      <div className="flex-1 space-y-2 overflow-y-auto px-4 py-4" aria-live="polite">
        <div className="max-w-[85%] rounded-2xl rounded-bl-md border border-line bg-paper px-3 py-2 text-sm">{greeting}</div>
        {messages.map((m) => (
          <div key={m.id} className={cn("flex", m.from === "you" ? "justify-end" : "justify-start")}>
            <div className={cn("max-w-[85%] rounded-2xl px-3 py-2 text-sm break-words whitespace-pre-wrap", m.from === "you" ? "rounded-br-md bg-ink text-paper" : "rounded-bl-md border border-line bg-paper")}>{m.body}</div>
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <form onSubmit={send} className="space-y-2 border-t border-line p-3">
        {!token && (
          <div className="grid grid-cols-2 gap-2">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" aria-label="Your name" required maxLength={80} autoComplete="name" className="h-9 rounded-xl border border-line bg-paper/60 px-3 text-sm outline-none focus:border-ink" />
            <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Your email" aria-label="Your email" type="email" required maxLength={200} autoComplete="email" className="h-9 rounded-xl border border-line bg-paper/60 px-3 text-sm outline-none focus:border-ink" />
          </div>
        )}
        <input value={website} onChange={(e) => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" name="website" />
        {error && (
          <p role="alert" className="text-xs text-signal">
            {error}
          </p>
        )}
        <div className="flex items-end gap-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            rows={2}
            maxLength={2000}
            placeholder="Type your message…"
            aria-label="Message"
            className="min-h-10 flex-1 resize-none rounded-xl border border-line bg-paper/60 px-3 py-2 text-sm outline-none focus:border-ink"
          />
          <button disabled={sending || !text.trim()} aria-label="Send message" className="grid size-10 place-items-center rounded-full bg-ink text-paper disabled:opacity-50">
            <Send className="size-4" />
          </button>
        </div>
      </form>
    </div>
  );
}
