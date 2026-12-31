import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { q } from "./db";
import { RECORD_TAG } from "./data";
import { STAGE_NAME, type CandidateResult, type CommitteeSeats, type Contest } from "./election";
import type { BetMark } from "@/components/BetWindows";

// "Did the money win?": what AI and crypto PACs spent for or against each 2026 candidate, set beside the contest it was
// spent on. Money goes to the candidate's next contest on or after the day it was spent, so an ad from May counts toward
// the primary, not November. (The PACs' own election codes are not used: several filed May primary ads as "general".)
// A dollar was on the winning side when it backed someone who won that contest, or opposed someone who lost it.
// Left out: direct contributions, and ads that name a candidate without saying which side they are on.
export type Payer = { id: string; name: string; amount: number };
export type Bet = { stance: "support" | "oppose"; contest: Contest | null; amount: number; worked: boolean | null; payers: Payer[] };
export type BetCandidate = {
  id: string; name: string; party: string | null; seat: string; race: string | null; total: number;
  bets: Bet[]; result: CandidateResult | null; committees: CommitteeSeats | null; serving: boolean;
};
export type BetGroup = { id: string; name: string; focus: "ai" | "crypto"; total: number; right: number; wrong: number; candidates: number };
export type Bets = { total: number; right: number; wrong: number; candidates: BetCandidate[]; groups: BetGroup[]; asOf: string | null };

const PARTY: Record<string, string> = { DEM: "D", REP: "R", IND: "I", LIB: "L", GRE: "G", D: "D", R: "R", I: "I" };

export async function getBets(): Promise<Bets> {
  "use cache";
  cacheLife("record");
  cacheTag(RECORD_TAG);
  const rows = await q<any>(`
    SELECT n.id, n.name, n.descriptor, n.external_ids->>'race' AS race, n.external_ids->'result' AS result, n.external_ids->'contests' AS contests,
      n.external_ids->'committees' AS committees, l.stance, l.amount::float8 AS amount, l.date_start::text AS date, f.id AS payer, f.name AS payer_name, p.focus
    FROM links_shown l JOIN nodes n ON n.id=l.to_id AND n.type='lawmaker' JOIN nodes f ON f.id=l.from_id
      JOIN (SELECT DISTINCT ON (node_id) node_id, focus FROM pac_totals WHERE focus IN ('ai','crypto') ORDER BY node_id, cycle DESC) p ON p.node_id=f.id
    WHERE l.type='money' AND l.subtype='independent expenditure' AND l.stance IN ('support','oppose') AND l.amount > 0 AND l.date_start >= '2025-01-01'`);
  const cands = new Map<string, BetCandidate>(), groups = new Map<string, BetGroup & { ids: Set<string> }>();
  let asOf: string | null = null;
  for (const r of rows) {
    const contest: Contest | null = ((r.contests ?? []) as Contest[]).find((c) => c.date >= r.date) ?? null;
    // Someone who died or left the race gives no answer either way.
    const ahead = contest && (contest.result === "won" || contest.result === "advanced") ? true : contest?.result === "lost" ? false : null;
    const worked = ahead == null ? null : ahead === (r.stance === "support");
    let c = cands.get(r.id);
    if (!c) {
      const m = r.descriptor?.match(/\b([A-Z]{2})(?:-(\d+|AL))? (House|Senate)\b/), out = r.result?.outcome;
      const seat = m ? (m[3] === "Senate" ? `${m[1]} Senate` : `${m[1]}-${m[2] ?? "AL"}`) : r.id === "lawmaker-blake-moore" ? "UT-2" : r.race?.match(/-([a-z]{2})-sen$/) ? `${r.race.match(/-([a-z]{2})-sen$/)[1].toUpperCase()} Senate` : "";
      c = { id: r.id, name: r.name, party: PARTY[r.descriptor?.match(/\(([A-Z]{1,3})\b/)?.[1] ?? ""] ?? null, seat, race: r.race, total: 0, bets: [], result: r.result ?? null,
        committees: r.committees ?? null, serving: out === "won" || out === "not_up" };
      cands.set(r.id, c);
    }
    c.total += r.amount;
    let b = c.bets.find((x) => x.stance === r.stance && x.contest?.date === contest?.date);
    if (!b) c.bets.push(b = { stance: r.stance, contest, amount: 0, worked, payers: [] });
    b.amount += r.amount;
    const p = b.payers.find((x) => x.id === r.payer);
    if (p) p.amount += r.amount; else b.payers.push({ id: r.payer, name: r.payer_name, amount: r.amount });
    const g = groups.get(r.payer) ?? { id: r.payer, name: r.payer_name, focus: r.focus, total: 0, right: 0, wrong: 0, candidates: 0, ids: new Set<string>() };
    g.total += r.amount; if (worked === true) g.right += r.amount; if (worked === false) g.wrong += r.amount;
    g.ids.add(r.id); groups.set(r.payer, g);
    if (contest?.as_of && (!asOf || contest.as_of > asOf)) asOf = contest.as_of;
  }
  const candidates = [...cands.values()].sort((a, b) => b.total - a.total);
  for (const c of candidates) { c.bets.sort((a, b) => (a.contest?.date ?? "9").localeCompare(b.contest?.date ?? "9") || b.amount - a.amount); for (const b of c.bets) b.payers.sort((x, y) => y.amount - x.amount); }
  const list = [...groups.values()].map(({ ids, ...g }) => ({ ...g, candidates: ids.size })).sort((a, b) => b.total - a.total);
  const sum = (k: "total" | "right" | "wrong") => list.reduce((s, g) => s + g[k], 0);
  return { total: sum("total"), right: sum("right"), wrong: sum("wrong"), candidates, groups: list, asOf };
}

// "Lost the general election, 44.9%", "Advanced from the primary, 48.5%".
export function contestText(c: Contest): string {
  const pct = c.pct != null ? `, ${c.pct.toFixed(1)}%` : "", stage = STAGE_NAME[c.stage];
  if (c.result === "withdrew") return "Left the race";
  if (c.result === "died") return `Died before the ${stage}`;
  return `${c.result === "won" ? `Won the ${stage}` : c.result === "lost" ? `Lost the ${stage}` : `Advanced from the ${stage}`}${pct}`;
}

const and = (xs: string[]) => (xs.length < 3 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")}, and ${xs.at(-1)}`);

// The windows drawing: one mark per candidate, side, and contest; bets under half a million are pooled at the end.
export function betMarks(b: Bets): { marks: BetMark[]; right: number; wrong: number; small: { right: number; wrong: number } } {
  const small = { right: 0, wrong: 0 }, marks: BetMark[] = [];
  for (const c of b.candidates) for (const x of c.bets) {
    if (x.worked == null) continue;
    if (x.amount < 5e5) { small[x.worked ? "right" : "wrong"] += x.amount; continue; }
    marks.push({ key: `${c.id}${x.stance}${x.contest!.date}`, name: `${c.name}${c.seat ? ` (${c.seat})` : ""}`, stance: x.stance, amount: x.amount, worked: x.worked,
      end: `${contestText(x.contest!)}.`, payers: x.payers.length > 3 ? `${and(x.payers.slice(0, 2).map((p) => p.name))}, among others` : and(x.payers.map((p) => p.name)) });
  }
  return { marks: marks.sort((a, z) => z.amount - a.amount), right: b.right, wrong: b.wrong, small };
}
