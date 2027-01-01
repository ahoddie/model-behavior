"use client";
import { useRef, useState } from "react";
import Link from "./Link";
import { fmtDate, STAGE_LABEL } from "@/lib/format";
import type { BillRow } from "@/lib/data";

// Public bill records not yet on the map: a smaller tile with the stage, number, title, sponsor, and latest action,
// opening the official record. A long list shows its first dozen; the rest, about 2,500 bills across all places and most of
// what the page used to weigh, are fetched when a reader opens the list (or points at it, so they are usually there already).
function RecordTile({ b: [id, stage, identifier, title, sponsor, date, url, sides] }: { b: BillRow }) {
  return (
    <li className="prec">
      <p className={`pcard-stage stage-${stage}`}>{STAGE_LABEL[stage] ?? stage}</p>
      <h3><a className="no-ext" href={url} target="_blank" rel="noreferrer">{identifier}<span className="prec-ext" aria-hidden>↗</span><span className="vh"> (official record, leaves this site)</span></a></h3>
      <p className="prec-title">{title}</p>
      <p className="prec-meta">{[sponsor, date && `Last action ${fmtDate(date)}`].filter(Boolean).join(" · ")}</p>
      {sides && <p className="prec-sides"><Link href={`/bill/${id}`}>{sides[0] + sides[1] ? `Support ${sides[0]} · Oppose ${sides[1]}` : `${sides[2]} ${sides[2] === 1 ? "group" : "groups"} on record`}<span className="vh"> on {identifier}: see who</span></Link></p>}
    </li>
  );
}

// `first` is the start of the list; `total` counts all of it, under the page's stage filter if one is set.
export default function BillRecords({ first, total, place, stage, lead }: { first: BillRow[]; total: number; place: string; stage: string; lead: boolean }) {
  const [rest, setRest] = useState<BillRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const asked = useRef(false);
  const load = () => {
    if (asked.current) return;
    asked.current = true;
    setFailed(false);
    fetch(`/api/bills/${encodeURIComponent(place)}`)
      .then((r) => { if (!r.ok) throw new Error(`bills: ${r.status}`); return r.json() as Promise<BillRow[]>; })
      .then((all) => { const have = new Set(first.map((b) => b[0])); setRest(all.filter((b) => (!stage || b[1] === stage) && !have.has(b[0]))); })
      .catch(() => { asked.current = false; setFailed(true); });
  };
  return (
    <div className="precs-wrap">
      {lead && <h3 className="precs-head">More public records <span className="muted">{total}</span></h3>}
      <ul className="precs">{first.map((b) => <RecordTile key={b[0]} b={b} />)}</ul>
      {total > first.length && (
        <details className="precs-more" onToggle={(e) => { setOpen(e.currentTarget.open); if (e.currentTarget.open) load(); }}>
          <summary onPointerEnter={load} onFocus={load}>Show {total - first.length} more</summary>
          {open && (rest ? <ul className="precs">{rest.map((b) => <RecordTile key={b[0]} b={b} />)}</ul>
            : failed ? <p className="muted" role="alert">These bills did not load. <button className="linkish" onClick={load}>Try again</button></p>
            : <p className="muted" role="status">Loading bills…</p>)}
        </details>
      )}
    </div>
  );
}
