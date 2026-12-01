"use client";

import { useRef, useState } from "react";
import { Eraser, Printer } from "lucide-react";
import { ActionForm, Input, SubmitButton, Textarea } from "@/components/app/forms";
import { cn } from "@/lib/utils";
import { acceptQuoteAction, declineQuoteAction } from "../actions";

const W = 600;
const H = 200;
const MAX_PATH = 18_000;

type Pt = [number, number];

/** Polyline path ("M x y L x y …") for the strokes, thinned until it fits the size limit. */
function buildPath(strokes: Pt[][]) {
  for (let eps = 2; eps <= 24; eps += 2) {
    const parts: string[] = [];
    for (const s of strokes) {
      const kept: Pt[] = [];
      for (const p of s) {
        const last = kept[kept.length - 1];
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= eps) kept.push(p);
      }
      const end = s[s.length - 1];
      if (end && kept[kept.length - 1] !== end) kept.push(end);
      if (!kept.length) continue;
      parts.push(`M ${kept[0][0]} ${kept[0][1]}${kept.length > 1 ? ` L ${kept.slice(1).map((p) => `${p[0]} ${p[1]}`).join(" ")}` : ""}`);
    }
    const d = parts.join(" ");
    if (d.length <= MAX_PATH) return d;
  }
  return "";
}

function SignaturePad() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Pt[][]>([]);
  const drawing = useRef(false);
  const [path, setPath] = useState("");

  const point = (e: React.PointerEvent<HTMLCanvasElement>): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.round(((e.clientX - r.left) * W) / r.width), Math.round(((e.clientY - r.top) * H) / r.height)];
  };

  function down(e: React.PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const p = point(e);
    strokes.current.push([p]);
    const ctx = e.currentTarget.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#111";
      ctx.beginPath();
      ctx.arc(p[0], p[1], 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const s = strokes.current[strokes.current.length - 1];
    const prev = s[s.length - 1];
    const p = point(e);
    if (prev[0] === p[0] && prev[1] === p[1]) return;
    s.push(p);
    const ctx = e.currentTarget.getContext("2d");
    if (!ctx) return;
    ctx.strokeStyle = "#111";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(prev[0], prev[1]);
    ctx.lineTo(p[0], p[1]);
    ctx.stroke();
  }

  function up() {
    if (!drawing.current) return;
    drawing.current = false;
    setPath(buildPath(strokes.current));
  }

  function clear() {
    strokes.current = [];
    setPath("");
    const c = canvas.current;
    c?.getContext("2d")?.clearRect(0, 0, W, H);
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-xs font-medium text-ink-soft">Draw your signature</span>
        <button type="button" onClick={clear} className="inline-flex items-center gap-1 text-xs text-ink-soft hover:text-ink">
          <Eraser className="size-3.5" /> Clear
        </button>
      </div>
      <canvas
        ref={canvas}
        width={W}
        height={H}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        aria-label="Signature drawing area"
        className="aspect-[3/1] w-full cursor-crosshair rounded-xl border border-dashed border-ink/40 bg-white"
        style={{ touchAction: "none" }}
      />
      <input type="hidden" name="signature" value={path} />
    </div>
  );
}

export function SignPanel({ token, defaultName }: { token: string; defaultName: string }) {
  const [mode, setMode] = useState<"accept" | "decline">("accept");
  return (
    <section className="mt-8 rounded-[20px] border border-line bg-card p-6 print:hidden">
      <div className="mb-5 inline-flex rounded-full border border-line bg-paper/60 p-0.5 text-sm">
        {(["accept", "decline"] as const).map((m) => (
          <button key={m} type="button" onClick={() => setMode(m)} className={cn("rounded-full px-4 py-1.5 font-medium", mode === m ? "bg-ink text-paper" : "text-ink-soft")}>
            {m === "accept" ? "Accept quote" : "Decline"}
          </button>
        ))}
      </div>

      {mode === "accept" ? (
        <ActionForm action={acceptQuoteAction} resetOnSuccess={false} className="space-y-4">
          <input type="hidden" name="token" value={token} />
          <Input label="Your full name" name="name" defaultValue={defaultName} autoComplete="name" maxLength={120} required />
          <SignaturePad />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="consent" className="mt-1" />
            <span>I agree that typing my name and drawing my signature here is my legal electronic signature, and I accept this quote, its prices and its terms.</span>
          </label>
          <SubmitButton>Accept and sign</SubmitButton>
        </ActionForm>
      ) : (
        <ActionForm action={declineQuoteAction} resetOnSuccess={false} className="space-y-4">
          <input type="hidden" name="token" value={token} />
          <Input label="Your full name" name="name" defaultValue={defaultName} autoComplete="name" maxLength={120} required />
          <Textarea label="Reason for declining" name="reason" rows={4} maxLength={1000} required />
          <SubmitButton variant="signal">Decline quote</SubmitButton>
        </ActionForm>
      )}
    </section>
  );
}

export function PrintQuoteButton() {
  return (
    <button type="button" onClick={() => window.print()} className="inline-flex h-10 items-center gap-2 rounded-full border border-ink/20 px-4 text-sm hover:border-ink print:hidden">
      <Printer className="size-4" /> Print or save as PDF
    </button>
  );
}
