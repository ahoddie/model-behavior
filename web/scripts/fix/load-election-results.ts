// Load 2026 election results into nodes.external_ids (shapes in src/lib/election.ts). One file per run, chosen with --file:
//  - config/elections/2026-contests.json (the default): races that had no result, and `contests`, every primary, runoff,
//    special, and general that a candidate backed or opposed by an AI or crypto PAC ran in, each with its source.
//  - config/elections/2026-committees.json: `committees`, each candidate's seats in the new Congress, or the outgoing one.
//  - data/elections/2026-general.json: the first load of Nov 3 results (kept outside the repo).
// Additive: it writes only the `result`, `contests`, and `committees` keys, and --revert puts back what this file's tag replaced.
//  - A race row ("race-2026-ny-12") puts the whole race on the race node and each tracked candidate's outcome on that
//    candidate's node.
//  - A seat row ("seat:lawmaker-adam-schiff") is a tracked lawmaker without a race page; only the lawmaker gets a result.
// Every row must carry a source_url; rows without one are skipped and listed.
//   tsx scripts/fix/load-election-results.ts [--file=path/from/repo/root.json] [--dry-run] [--revert]
import { REPO } from "../env.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const ELECTION = "2026-11-03";
const FILE = process.argv.find((a) => a.startsWith("--file="))?.slice(7) ?? "config/elections/2026-contests.json";
const data = JSON.parse(readFileSync(join(REPO, FILE), "utf8"));
const TAG: string = data.tag ?? "election-results-2026";
const DRY = process.argv.includes("--dry-run");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgres://mb:mb_local_only@127.0.0.1:5433/model_behavior", max: 1 });
const c = await pool.connect();
await c.query("SELECT set_config('mb.actor', $1, false)", [TAG]);

if (process.argv.includes("--revert")) {
  // A result that replaced an earlier one kept it under `was`; put that back, and drop the rest.
  const r = await c.query(`UPDATE nodes SET external_ids = CASE WHEN jsonb_typeof(external_ids->'result'->'was') = 'object'
      THEN jsonb_set(external_ids, '{result}', external_ids->'result'->'was') ELSE external_ids - 'result' END
    WHERE external_ids->'result'->>'loaded_by' = $1`, [TAG]);
  let lists = 0;
  for (const k of ["contests", "committees"]) if (data[k]) lists += (await c.query(`UPDATE nodes SET external_ids = external_ids - $2::text WHERE external_ids ? $2 AND id = ANY($1)`, [Object.keys(data[k]), k])).rowCount ?? 0;
  console.log(`reverted ${r.rowCount} results and ${lists} candidate lists`);
  c.release(); await pool.end(); process.exit(0);
}

type Row = {
  race: string; on_ballot: boolean; status: "called" | "uncalled" | "runoff" | "not_up"; official: boolean; as_of: string | null;
  runoff_date?: string | null; source_url: string; source_name: string; note?: string | null;
  candidates: { name: string; party: string | null; votes: number | null; pct: number | null; winner: boolean; id?: string | null }[];
  tracked: { id: string; outcome: string; pct: number | null; note?: string | null }[];
};
const rows: Row[] = data.races;
// Per-candidate lists, each written whole under its own key: the contests they ran in, and their committee seats.
const LISTS = (["contests", "committees"] as const).filter((k) => data[k]);

const names = new Map((await c.query<{ id: string; name: string }>(`SELECT id, name FROM nodes WHERE type IN ('lawmaker','race')`)).rows.map((r) => [r.id, r.name]));
const last = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/,? (jr|sr|ii|iii|iv)\.?$/, "").trim().split(/\s+/).pop();
const updates: [string, object][] = [];
const skipped: string[] = [];

for (const r of rows) {
  if (!r.source_url) { skipped.push(`${r.race}: no source`); continue; }
  const src = { official: !!r.official, as_of: r.as_of ?? null, source_url: r.source_url, source_name: r.source_name, loaded_by: TAG };
  const isRace = r.race.startsWith("race-");
  if (isRace && !names.has(r.race)) { skipped.push(`${r.race}: no such race node`); continue; }
  // Tie each result row to a tracked candidate by last name, when exactly one tracked candidate matches.
  const cands = r.candidates.map((x) => {
    const hits = r.tracked.filter((t) => names.has(t.id) && last(names.get(t.id)!) === last(x.name));
    return { ...x, id: x.id ?? (hits.length === 1 ? hits[0].id : null) };
  });
  const winner = cands.find((x) => x.winner);
  if (isRace) updates.push([r.race, {
    election: ELECTION, status: r.on_ballot ? r.status : "not_up",
    runoff_date: r.runoff_date ?? null, winner: winner?.id ?? null, winner_name: winner && r.status === "called" ? winner.name : null,
    candidates: cands, note: r.note ?? null, ...src,
  }]);
  for (const t of r.tracked) {
    if (!names.has(t.id)) { skipped.push(`${r.race}: tracked ${t.id} not found`); continue; }
    updates.push([t.id, { election: ELECTION, race: isRace ? r.race : null, outcome: t.outcome, pct: t.pct ?? null, note: t.note ?? null, ...src }]);
  }
}

const seen = new Set<string>();
for (const [id] of updates) { if (seen.has(id)) skipped.push(`${id}: written twice, last row wins`); seen.add(id); }
if (!DRY) {
  await c.query("BEGIN");
  // One statement per key, not one per node. A second run keeps the first run's `was`, so --revert always reaches the
  // result from before this file.
  await c.query(`UPDATE nodes n SET external_ids = coalesce(n.external_ids, '{}'::jsonb) || jsonb_build_object('result', u.value || jsonb_build_object('was',
      CASE WHEN n.external_ids->'result'->>'loaded_by' = $2 THEN n.external_ids->'result'->'was' ELSE n.external_ids->'result' END))
    FROM jsonb_each($1::jsonb) u WHERE n.id = u.key`, [JSON.stringify(Object.fromEntries(updates)), TAG]);
  for (const key of LISTS) {
    const good = Object.entries<any>(data[key]).filter(([id, v]) => {
      const why = !names.has(id) ? "no such candidate" : [v].flat().some((x) => !x.source_url) ? "no source" : null;
      if (why) skipped.push(`${id}: ${key}, ${why}`);
      return !why;
    });
    await c.query(`UPDATE nodes n SET external_ids = coalesce(n.external_ids, '{}'::jsonb) || jsonb_build_object($2::text, u.value)
      FROM jsonb_each($1::jsonb) u WHERE n.id = u.key`, [JSON.stringify(Object.fromEntries(good)), key]);
  }
  await c.query("COMMIT");
}
console.log(`${DRY ? "would write" : "wrote"} ${updates.length} results (${updates.filter(([id]) => id.startsWith("race-")).length} races)${LISTS.map((k) => `, ${k} for ${Object.keys(data[k]).length} candidates`).join("")}`);
if (skipped.length) console.log("skipped:\n  " + skipped.join("\n  "));
c.release(); await pool.end();
