"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/app/forms";
import type { FormState } from "@/lib/definitions";
import type { QuestionType } from "@/lib/surveys";
import { cn } from "@/lib/utils";

export type FormQuestion = { id: number; type: QuestionType; text: string; options: string[]; required: boolean };

const scale = (type: QuestionType) => (type === "enps" ? Array.from({ length: 11 }, (_, i) => i) : [1, 2, 3, 4, 5]);

export function SurveyForm({ surveyId, questions, action }: { surveyId: number; questions: FormQuestion[]; action: (state: FormState, formData: FormData) => Promise<FormState> }) {
  const [state, formAction] = useActionState(action, undefined);
  if (state?.ok) {
    return (
      <p role="status" className="rounded-xl bg-mint/60 px-4 py-3 text-sm">
        {state.message}
      </p>
    );
  }
  return (
    <form action={formAction} className="space-y-6" noValidate>
      <input type="hidden" name="surveyId" value={surveyId} />
      {questions.map((q, i) => {
        const err = state?.errors?.[`q_${q.id}`]?.[0];
        return (
          <fieldset key={q.id} className={cn("rounded-2xl border p-4", err ? "border-signal" : "border-line")}>
            <legend className="px-1 text-sm font-medium">
              {i + 1}. {q.text} {!q.required && <span className="font-normal text-ink-mute">(optional)</span>}
            </legend>
            {q.type === "text" ? (
              <textarea name={`q_${q.id}`} rows={3} maxLength={2000} aria-label={q.text} className="mt-2 w-full rounded-xl border border-line bg-paper/60 px-3 py-2 text-sm outline-none focus:border-ink" />
            ) : q.type === "choice" ? (
              <div className="mt-2 space-y-1.5">
                {q.options.map((o) => (
                  <label key={o} className="flex items-center gap-2 text-sm">
                    <input type="radio" name={`q_${q.id}`} value={o} className="size-4 accent-ink" /> {o}
                  </label>
                ))}
              </div>
            ) : (
              <div className="mt-2">
                <div className="flex flex-wrap gap-2">
                  {scale(q.type).map((n) => (
                    <label key={n} className="cursor-pointer">
                      <input type="radio" name={`q_${q.id}`} value={n} className="peer sr-only" />
                      <span className="grid size-10 place-items-center rounded-full border border-line text-sm transition peer-checked:border-ink peer-checked:bg-ink peer-checked:text-paper peer-focus-visible:ring-2 peer-focus-visible:ring-ink/30 hover:border-ink">{n}</span>
                    </label>
                  ))}
                </div>
                <p className="mt-1.5 flex justify-between text-[11px] text-ink-mute">
                  <span>{q.type === "enps" ? "0 · Not at all likely" : "1 · Strongly disagree"}</span>
                  <span>{q.type === "enps" ? "10 · Extremely likely" : "5 · Strongly agree"}</span>
                </p>
              </div>
            )}
            {err && <p className="mt-2 text-xs text-signal">{err}</p>}
          </fieldset>
        );
      })}
      {state?.message && <p role="alert" className="rounded-xl bg-signal/10 px-3 py-2 text-sm text-signal">{state.message}</p>}
      <SubmitButton>Submit response</SubmitButton>
    </form>
  );
}
