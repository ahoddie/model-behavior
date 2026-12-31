"use client";
import { fmtDate, STAGE_LABEL } from "@/lib/format";

// Public bill records not yet on the map: a smaller tile with the stage, number, title, sponsor, and latest action,
// opening the official record. A long list shows its first dozen and folds the rest.
// A client component only for its size: the page carries each bill as one short row instead of a second copy of every
// tile's markup, which for about 3,000 bills was most of the page.
export type BillRow = [id: string, stage: string, identifier: string, title: string, sponsor: string | null, date: string | null, url: string];

function RecordTile({ b: [, stage, identifier, title, sponsor, date, url] }: { b: BillRow }) {
  return (
    <li className="prec">
      <p className={`pcard-stage stage-${stage}`}>{STAGE_LABEL[stage] ?? stage}</p>
      <h3><a className="no-ext" href={url} target="_blank" rel="noreferrer">{identifier}<span className="prec-ext" aria-hidden>↗</span><span className="vh"> (official record, leaves this site)</span></a></h3>
      <p className="prec-title">{title}</p>
      <p className="prec-meta">{[sponsor, date && `Last action ${fmtDate(date)}`].filter(Boolean).join(" · ")}</p>
    </li>
  );
}

export default function BillRecords({ list, lead }: { list: BillRow[]; lead: boolean }) {
  const FIRST = 12;
  return (
    <div className="precs-wrap">
      {lead && <h3 className="precs-head">More public records <span className="muted">{list.length}</span></h3>}
      <ul className="precs">{list.slice(0, FIRST).map((b) => <RecordTile key={b[0]} b={b} />)}</ul>
      {list.length > FIRST && (
        <details className="precs-more">
          <summary>Show {list.length - FIRST} more</summary>
          <ul className="precs">{list.slice(FIRST).map((b) => <RecordTile key={b[0]} b={b} />)}</ul>
        </details>
      )}
    </div>
  );
}
