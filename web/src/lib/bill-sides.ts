// Where each group stands on a state bill, worked out from the rows of bill_positions. Shared by the pages and by
// scripts/importers/state-positions.ts, so the map and the bill pages never disagree.
export type Filed = "support" | "oppose" | "amend" | "neutral" | "monitor" | "lobbied";
export type Standing = Filed | "split";
export const STANDINGS: [Standing, string][] = [["support", "Support"], ["oppose", "Oppose"], ["amend", "Want changes"], ["split", "Listed more than one way"],
  ["neutral", "Neutral or undecided"], ["monitor", "Watching"], ["lobbied", "Lobbied, side not recorded"]];

/** The positions a group holds on its latest date on record. A row with no date always counts, since it could be the latest. */
export function latest(rows: { position: Filed; last: string | null }[]): Filed[] {
  const day = rows.map((r) => r.last ?? "").sort().at(-1);
  return [...new Set(rows.filter((r) => !r.last || r.last === day).map((r) => r.position))];
}

export type PositionRow = { org_key: string; org_name: string; node_id: string | null; node_name: string | null; position: Filed; first: string | null; last: string | null; source: string; url: string };
export type Group = { key: string; name: string; node: string | null; standing: Standing; now: Filed[]; before: Filed[]; first: string | null; last: string | null; url: string };

/** One entry per group, under the site's name for it when it is on the site, else the name on the record. */
export function standings(rows: PositionRow[]): Group[] {
  const by = new Map<string, PositionRow[]>();
  for (const r of rows) { const k = r.node_id ?? `:${r.org_key}`; by.set(k, [...(by.get(k) ?? []), r]); }
  return [...by].map(([key, rs]) => {
    const now = latest(rs), newest = rs.filter((r) => now.includes(r.position)).sort((a, b) => (b.last ?? "").localeCompare(a.last ?? ""))[0];
    return { key, name: newest.node_name ?? newest.org_name, node: newest.node_id, standing: now.length > 1 ? "split" as const : now[0], now,
      before: [...new Set(rs.map((r) => r.position))].filter((p) => !now.includes(p)), first: newest.first, last: newest.last, url: newest.url };
  }).sort((a, b) => Number(!a.node) - Number(!b.node) || a.name.localeCompare(b.name));
}
