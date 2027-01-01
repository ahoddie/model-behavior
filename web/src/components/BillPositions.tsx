// Who took a side on a state bill, from the state's own record: one list per position, groups on the site first. Names are
// as the state wrote them, unless the group has a page here. A long list folds after its first dozen.
import Link from "./Link";
import { fmtDate } from "@/lib/format";
import { STANDINGS, type Filed, type Group } from "@/lib/bill-sides";
import type { BillPositionsData } from "@/lib/bill-positions";
import css from "./BillPositions.module.css";

const OPEN = 12;
const NOTE: Record<string, string> = {
  "co-lobbyist-positions": "Positions that lobbyists reported to Colorado for each client. A group is listed under its latest one.",
  "ia-lobbyist-declarations": "Declarations that lobbyists filed with the Iowa Legislature.",
  "ne-lobbyist-positions": "Positions that lobbyists filed with the Nebraska Legislature, which gives no dates.",
  "tx-witness-lists": "Organizations represented at Texas committee hearings on this bill. People who spoke only for themselves are left out. Names are as witnesses gave them, so a group can appear under more than one.",
  "ny-client-semiannual": "Groups whose New York lobbying reports name this bill. New York doesn't record which side they were on.",
};
const WORD: Record<Filed, string> = { support: "support", oppose: "oppose", amend: "want changes", neutral: "neutral or undecided", monitor: "watching", lobbied: "lobbied" };

export default function BillPositions({ data }: { data: BillPositionsData }) {
  // Where every row comes from one page, that page is linked once, above the lists.
  const one = new Set(data.groups.map((g) => g.url)).size === 1 ? data.groups[0].url : null;
  const row = (g: Group) => {
    const meta = [g.standing === "split" && `Listed as: ${g.now.map((p) => WORD[p]).join(", ")}`, g.before.length > 0 && `Earlier: ${g.before.map((p) => WORD[p]).join(", ")}`,
      g.standing !== "lobbied" && g.first && (g.last && g.last !== g.first ? `Since ${fmtDate(g.first)}` : fmtDate(g.first))].filter(Boolean).join(" · ");
    return <li key={g.key}>
      {g.node ? <Link href={`/node/${g.node}`}>{g.name}</Link> : <span>{g.name}</span>}
      {(meta || !one) && <small>{meta}{meta && !one && " · "}{!one && <a className="ext" href={g.url} target="_blank" rel="noreferrer" aria-label={`Record for ${g.name}`}>Record</a>}</small>}
    </li>;
  };
  return <>
    <p className={css.note}>{NOTE[data.source]}{one && <> <a className="ext" href={one} target="_blank" rel="noreferrer">See the official record</a></>}</p>
    {STANDINGS.map(([s, label]) => {
      const list = data.groups.filter((g) => g.standing === s);
      if (!list.length) return null;
      return <div key={s} className={css.side}>
        <h3>{label}<span className="n">{list.length}</span></h3>
        <ul className={css.list}>{list.slice(0, OPEN).map(row)}</ul>
        {list.length > OPEN && <details className={css.more}><summary>Show {list.length - OPEN} more</summary><ul className={css.list}>{list.slice(OPEN).map(row)}</ul></details>}
      </div>;
    })}
  </>;
}
