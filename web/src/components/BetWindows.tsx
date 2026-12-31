"use client";
import { useState } from "react";
import { fmtMoney } from "@/lib/format";

// One window is $1 million of PAC spending on a 2026 candidate: filled when it was on the winning side of the contest it
// was spent on, outlined when it was not. Pointing at a window says whose money it was and what came of it.
export type BetMark = { key: string; name: string; stance: "support" | "oppose"; amount: number; worked: boolean; end: string; payers: string };

export default function BetWindows({ marks, right, wrong, small }: { marks: BetMark[]; right: number; wrong: number; small: { right: number; wrong: number } }) {
  const [on, setOn] = useState<BetMark | null>(null);
  const side = (worked: boolean) => marks.filter((m) => m.worked === worked);
  const crowd = (worked: boolean) => (
    <div className={`crowd-side ${worked ? "agree" : "disagree"}`} onPointerLeave={() => setOn(null)}>
      {side(worked).flatMap((m) => Array.from({ length: Math.round(m.amount / 1e6) }, (_, i) => (
        <i key={m.key + i} className={`win ${worked ? "s" : "o"}${on ? (on.key === m.key ? " me" : " dim") : ""}`} onPointerEnter={() => setOn(m)} onPointerDown={() => setOn(m)} />
      )))}
      {Array.from({ length: Math.round((worked ? small.right : small.wrong) / 1e6) }, (_, i) => <i key={`rest${i}`} className={`win ${worked ? "s" : "o"}${on ? " dim" : ""}`} onPointerEnter={() => setOn(null)} />)}
    </div>
  );
  return (
    <figure className="bets">
      <figcaption className="mc-cap" aria-live="polite">
        {on ? <p>{fmtMoney(on.amount)} {on.stance === "support" ? "for" : "against"} {on.name}, from {on.payers}. {on.end}</p>
          : <p>{fmtMoney(right)} of {fmtMoney(right + wrong)} from AI and crypto PACs was on the winning side. Every window is $1 million.</p>}
      </figcaption>
      <div className="bets-ends"><span><b>{fmtMoney(wrong)}</b> on the losing side</span><span><b>{fmtMoney(right)}</b> on the winning side</span></div>
      <div className="crowd" aria-hidden>{crowd(false)}{crowd(true)}</div>
    </figure>
  );
}
