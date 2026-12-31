import Link from "@/components/Link";
import Src from "@/components/Src";
import CiteButton from "@/components/CiteButton";
import BetWindows from "@/components/BetWindows";
import { getBets, betMarks, contestText, type BetCandidate } from "@/lib/bets";
import { fmtDate, fmtMoney } from "@/lib/format";
import { pageMeta, pageTitle } from "@/lib/meta";

export const metadata = pageMeta(pageTitle("Did the money win?", "2026 elections"), "What AI and crypto PACs spent on 2026 candidates, who won, who paid, and the committees the winners sit on.", "/targets/elections");

// The committees with the most AI and crypto business come first in a member's list.
const FIRST = /Commerce|Banking|Financial Services|Judiciary|Science|Agriculture/;

function Seats({ c }: { c: BetCandidate }) {
  const k = c.committees;
  if (!k) return <span className="muted">Not assigned yet</span>;
  const list = [...k.seats].sort((a, b) => Number(FIRST.test(b.name)) - Number(FIRST.test(a.name)));
  // A chair in the outgoing Congress is not a chair in the next one, so old titles are left off.
  return <>{list.map((s) => `${s.name}${s.role && k.congress === 120 ? ` (${s.role.toLowerCase()})` : ""}`).join("; ")}{k.congress === 119 && <span className="muted"> (outgoing Congress)</span>}</>;
}

function Rows({ list, seats }: { list: BetCandidate[]; seats?: boolean }) {
  return (
    <div className="race-table-wrap"><table className="data-table bet-table">
      <thead><tr><th>Candidate</th><th>Money, and who paid</th><th>Result</th>{seats && <th>Committees</th>}</tr></thead>
      <tbody>{list.map((c) => c.bets.map((b, i) => (
        <tr key={c.id + i} className={i ? "bet-more" : undefined}>
          {i === 0 && <td rowSpan={c.bets.length} className="bet-who"><Link href={`/node/${c.id}`}>{c.name}</Link><span>{[c.party, c.seat].filter(Boolean).join(", ")}</span></td>}
          <td><b>{fmtMoney(b.amount)} {b.stance === "support" ? "for" : "against"}</b><span>{b.payers.map((p, j) => <span key={p.id}>{j > 0 && ", "}<Link href={`/node/${p.id}`}>{p.name}</Link>{b.payers.length > 1 && ` ${fmtMoney(p.amount)}`}</span>)}</span></td>
          <td>{b.worked != null && <i className={`win ${b.worked ? "s" : "o"}`} role="img" aria-label={b.worked ? "Winning side:" : "Losing side:"} />}{b.contest ? <>{contestText(b.contest)} <Src url={b.contest.source_url} /></> : "No contest on record"}</td>
          {seats && i === 0 && <td rowSpan={c.bets.length} className="bet-seats"><Seats c={c} /></td>}
        </tr>
      )))}</tbody>
    </table></div>
  );
}

export default async function ElectionMoney() {
  const b = await getBets();
  const inn = b.candidates.filter((c) => c.serving), out = b.candidates.filter((c) => !c.serving);
  const roster = b.candidates.find((c) => c.committees?.congress === 120)?.committees, old = b.candidates.find((c) => c.committees?.congress === 119)?.committees;
  return (
    <div className="page wide bet-page">
      <h1>Did the money win?</h1>
      <div className="qs-links"><Link href="/targets?kind=elections">Browse every race</Link><CiteButton kind="page" title="Did the money win?" path="/targets/elections" asOf={b.asOf ? fmtDate(b.asOf) : undefined} /></div>

      <BetWindows {...betMarks(b)} />

      <section><h2>By group</h2>
        <div className="race-table-wrap"><table className="data-table bet-groups">
          <thead><tr><th>Group</th><th className="num">Spent</th><th className="num">Candidates</th><th className="num">On the winning side</th><th aria-hidden /></tr></thead>
          <tbody>{b.groups.map((g) => { const known = g.right + g.wrong, pct = known ? Math.round((100 * g.right) / known) : null; return (
            <tr key={g.id}><td><Link href={`/node/${g.id}`}>{g.name}</Link> <span className="muted">{g.focus === "ai" ? "AI" : "crypto"}</span></td>
              <td className="num">{fmtMoney(g.total)}</td><td className="num">{g.candidates}</td><td className="num">{pct == null ? "" : `${pct}%`}</td>
              <td className="bet-bar" aria-hidden><span><i style={{ width: `${pct ?? 0}%` }} /></span></td></tr>); })}</tbody>
        </table></div>
      </section>

      <section><h2>In the new Congress <span className="muted">{inn.length}</span></h2><Rows list={inn} seats /></section>
      <section><h2>Not in the new Congress <span className="muted">{out.length}</span></h2><Rows list={out} /></section>

      <section className="bet-notes"><h2>How this is counted</h2>
        <p>A dollar is on the winning side when it backed someone who won or advanced in the contest it was spent on, or opposed someone who lost it. Money counts toward the candidate’s next contest after the day it was spent, so one candidate can appear more than once.</p>
        <p>Being on the winning side does not show that the money decided a race. Many of these seats were safe.</p>
        <p>Direct contributions, and ads that name a candidate without taking a side, are left out. Spending comes from FEC filings, and results come from the source beside each one, most of them Wikipedia’s tables of state and AP counts. Some counts are not certified.</p>
        {roster && old && <p>Committees marked as the outgoing Congress’s are from the 119th, because House and Republican rosters for the 120th were not out as of {fmtDate(old.as_of)} <Src url={old.source_url} />. Senate Democrats’ seats are from their list of {fmtDate(roster.as_of)} <Src url={roster.source_url} />.</p>}
      </section>
    </div>
  );
}
