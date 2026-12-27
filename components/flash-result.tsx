"use client";

import { Check, CheckCircle2 } from "lucide-react";

export type FlashOutcome = { title: string; detail: string };

// Replaces the workspace after a successful flash. The iron leaves flash mode as
// it restarts, so without this the app would look as if it had lost the device.
export function FlashResultPanel({ onDone, outcome }: { onDone(): void; outcome: FlashOutcome }) {
  return (
    <section className="flash-result section-card" role="status">
      <CheckCircle2 aria-hidden="true" className="flash-result-icon" size={28} />
      <h2>{outcome.title}</h2>
      <p>{outcome.detail}</p>
      <p>The iron should restart by itself. If it does not, unplug it and plug it back in.</p>
      <button className="btn btn-primary" onClick={onDone} type="button">
        <Check size={14} /> Done
      </button>
    </section>
  );
}
