"use client";
// "What are they saying?": one quote at a time. The bar under it fills while you read, then the next quote comes in.
// Pointing at the quote or tabbing into it holds the bar. With reduced motion nothing moves by itself; the arrows still work.
import { useState, type CSSProperties } from "react";
import Link from "@/components/Link";
import Src from "@/components/Src";

export type Quote = { id: number | string; text: string; who: string; href: string; date: string; url: string };
const readMs = (s: string) => Math.min(14_000, 4_000 + s.length * 38);

export default function QuoteReel({ quotes }: { quotes: Quote[] }) {
  const [i, setI] = useState(0);
  const n = quotes.length;
  const go = (d: number) => setI((x) => (x + d + n) % n);
  if (!n) return null;
  return (
    <div className="reel" role="group" aria-roledescription="carousel" aria-label="Recent statements">
      <div className="reel-stage">
        {quotes.map((q, k) => (
          <blockquote key={q.id} className={k === i ? "on" : undefined} inert={k !== i} aria-hidden={k !== i}>
            <p>“{q.text}”</p>
            <footer><Link href={q.href}>{q.who}</Link>, {q.date} <Src url={q.url} /></footer>
          </blockquote>
        ))}
      </div>
      {n > 1 && <div className="reel-foot">
        <div className="reel-bar" aria-hidden><span key={i} style={{ "--read": `${readMs(quotes[i].text)}ms` } as CSSProperties} onAnimationEnd={() => go(1)} /></div>
        <span className="reel-n">{i + 1} of {n}</span>
        <button type="button" onClick={() => go(-1)} aria-label="Previous quote">←</button>
        <button type="button" onClick={() => go(1)} aria-label="Next quote">→</button>
      </div>}
    </div>
  );
}
