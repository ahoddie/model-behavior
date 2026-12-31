// Two lists from lobbying reports that name a bill: who lobbied on a bill, and which bills an organization lobbied on.
// A report's dollar amount covers everything in it, so no amount is ever shown here.
import type { ReactNode } from "react";
import Link from "./Link";
import { STAGE_LABEL } from "@/lib/format";
import type { BillLobbyist, LobbiedBill, LobbyReport } from "@/lib/lobbying";
import css from "./LobbiedBills.module.css";

const OPEN = 12; // rows shown before the rest fold away
const NOT_A_POSITION = "Naming a bill in a report isn't a position for or against it.";
const BY_NUMBER = "Matched by bill number and quarter, not by title.";

function Quarters({ reports }: { reports: LobbyReport[] }) {
  const by = new Map<string, LobbyReport[]>();
  for (const r of reports) by.set(r.period, [...(by.get(r.period) ?? []), r]);
  return <ul className={css.quarters}>{[...by].map(([period, rs]) => (
    <li key={period}><span className={css.when}>{period}</span>
      <span>{rs.map((r, i) => <span key={r.id}>{i ? ", " : ""}<a className="ext" href={r.url} target="_blank" rel="noreferrer"
        aria-label={`${r.by}${r.amended ? ", amended" : ""}, ${period} report`}>{r.by}{r.amended && " (amended)"}</a></span>)}</span></li>
  ))}</ul>;
}

function Rows({ items }: { items: { key: string; name: ReactNode; meta: ReactNode; reports: LobbyReport[] }[] }) {
  const row = (x: (typeof items)[number]) => <li key={x.key} className={css.row}><div className={css.name}>{x.name}{x.meta && <span className={css.meta}>{x.meta}</span>}</div><Quarters reports={x.reports} /></li>;
  return <>
    <ul className={css.list}>{items.slice(0, OPEN).map(row)}</ul>
    {items.length > OPEN && <details className={css.more}><summary>Show {items.length - OPEN} more</summary><ul className={css.list}>{items.slice(OPEN).map(row)}</ul></details>}
  </>;
}

export function BillLobbyists({ list }: { list: BillLobbyist[] }) {
  return <>
    <p className={css.note}>Organizations whose federal lobbying reports name this bill, with a link to each report. {NOT_A_POSITION}</p>
    <Rows items={list.map((o) => ({ key: o.id, name: <Link href={`/node/${o.id}`}>{o.name}</Link>, meta: o.byNumber ? BY_NUMBER : null, reports: o.reports }))} />
  </>;
}

export function BillsLobbiedOn({ name, bills }: { name: string; bills: LobbiedBill[] }) {
  const groups = [["ai", "AI bills"], ["vehicle", "Broad bills that can carry AI provisions"]] as const;
  return <section>
    <h2>Bills lobbied on</h2>
    <p className={css.note}>Bills named in {name}&apos;s federal lobbying reports, with a link to each report. {NOT_A_POSITION} Bills on other subjects are left out.</p>
    {groups.map(([kind, label]) => {
      const list = bills.filter((b) => b.relevance === kind);
      if (!list.length) return null;
      return <div key={kind}>
        <h3 className={css.sub}>{label}</h3>
        <Rows items={list.map((b) => ({ key: b.id, reports: b.reports,
          name: b.node_id ? <Link href={`/node/${b.node_id}`}>{b.identifier}: {b.title}</Link> : <a className="ext" href={b.url} target="_blank" rel="noreferrer">{b.identifier}: {b.title}</a>,
          meta: <>{b.congress}th Congress · {STAGE_LABEL[b.stage] ?? b.stage}{b.byNumber && <><br />{BY_NUMBER}</>}</> }))} />
      </div>;
    })}
  </section>;
}
