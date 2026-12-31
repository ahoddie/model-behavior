"use client";
import { useState } from "react";
import Link from "@/components/Link";

export type AisleBill = { id: string; name: string; sub: string; for: { id: string; name: string }[]; against: { id: string; name: string }[]; mixed: { id: string; name: string }[] };

// Each bill stands in the aisle with its supporters on one side and its opponents on the other. Pointing at a name
// picks it out in every row, so a reader can watch who keeps their seat and who crosses over.
export default function Aisle({ bills }: { bills: AisleBill[] }) {
  const [who, setWho] = useState<string | null>(null);
  const names = (list: { id: string; name: string }[], cls: string) => (
    <ul className={`ai-names ${cls}`}>{list.map((a) => (
      <li key={a.id} className={who === a.id ? "me" : undefined}><Link href={`/node/${a.id}`} onPointerEnter={() => setWho(a.id)} onFocus={() => setWho(a.id)}>{a.name}</Link></li>
    ))}</ul>
  );
  return (
    <div className={`aisle${who ? " picking" : ""}`} onPointerLeave={() => setWho(null)}>
      <div className="ai-row ai-head" aria-hidden><span><i className="win s" />Supported</span><span /><span><i className="win o" />Opposed</span></div>
      {bills.map((b) => (
        <section key={b.id} className="ai-row" aria-label={b.name}>
          {names(b.for, "s")}
          <div className="ai-bill"><h3><Link href={`/node/${b.id}`}>{b.name}</Link></h3><p>{b.sub}</p>{b.mixed.length > 0 && <div className="ai-mixed"><span>Mixed</span>{names(b.mixed, "m")}</div>}</div>
          {names(b.against, "o")}
        </section>
      ))}
    </div>
  );
}
