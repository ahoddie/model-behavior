// Scores every source in config/sources.json by the rubric in docs/source-rubric.md, and fails if a source in use should
// not be, or if a feed in config/feeds.json was never scored.
//   pnpm exec tsx scripts/source-rubric.ts             the verdicts, by kind
//   pnpm exec tsx scripts/source-rubric.ts --record    also how many of each outlet's quotes were kept on review
import { REPO } from "./env.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const POINTS = {
  record: { primary: 25, own: 20, reporting: 12, repeat: 5 },          // how close to the event
  adds: { money: 25, side: 25, contact: 20, quote: 15, context: 8 },   // what it tells us
  gap: { none: 20, some: 12, covered: 4 },                             // what we had before it
  standing: { official: 10, newsroom: 8, org: 8 },                     // who stands behind it
  fresh: { daily: 10, weekly: 10, monthly: 7, quarterly: 7, yearly: 4, stopped: 0 },
  upkeep: { api: 10, feed: 9, page: 6 },                               // how likely it is to keep working
} as const;
export const GATES = ["link", "access", "private", "subject", "record"] as const;
export const INCLUDE = 65, TRIAL = 50;
export type Source = { id: string; name: string; url: string; kind: string; status: "use" | "queued" | "out"; failed?: string; why?: string } & Partial<Record<keyof typeof POINTS, string>>;

export function score(s: Source): number {
  return (Object.keys(POINTS) as (keyof typeof POINTS)[]).reduce((t, k) => {
    const v = (POINTS[k] as Record<string, number>)[s[k] ?? ""];
    if (v === undefined) throw new Error(`${s.id}: "${s[k]}" is not a value for ${k}`);
    return t + v;
  }, 0);
}
export const verdict = (s: Source): "include" | "trial" | "out" => {
  if (s.failed) return "out";
  const n = score(s);
  return s.fresh === "stopped" || n < TRIAL ? "out" : n < INCLUDE ? "trial" : "include";
};
/** What is wrong with the registry, if anything. */
export function problems(sources: Source[], feeds: string[]): string[] {
  const out: string[] = [], ids = new Set<string>(), urls = new Set(sources.map((s) => s.url));
  for (const s of sources) {
    if (ids.has(s.id)) out.push(`${s.id} is listed twice`);
    ids.add(s.id);
    if (s.failed && !(GATES as readonly string[]).includes(s.failed)) out.push(`${s.id}: "${s.failed}" is not a gate`);
    if (s.status === "out" && !s.why) out.push(`${s.id} is out without a reason`);
    const v = verdict(s);
    if ((v === "out") !== (s.status === "out")) out.push(`${s.id} is "${s.status}" but scores ${v}`);
  }
  for (const u of feeds) if (!urls.has(u)) out.push(`${u} is read but was never scored`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { sources } = JSON.parse(readFileSync(join(REPO, "config/sources.json"), "utf8")) as { sources: Source[] };
  const cfg = JSON.parse(readFileSync(join(REPO, "config/feeds.json"), "utf8"));
  const bad = problems(sources, [...cfg.news, ...cfg.news_general, ...[...cfg.rss, ...cfg.index].map((r: any) => r.url)]);
  for (const kind of [...new Set(sources.map((s) => s.kind))]) {
    console.log(`\n${kind}`);
    for (const s of sources.filter((x) => x.kind === kind).map((x) => ({ ...x, v: verdict(x), n: x.failed ? null : score(x) })).sort((a, b) => (b.n ?? -1) - (a.n ?? -1)))
      console.log(`  ${String(s.n ?? "-").padStart(3)}  ${s.v.padEnd(7)} ${s.status.padEnd(6)} ${s.name}${s.failed ? ` (${s.failed}: ${s.why})` : ""}`);
  }
  const count = (f: (s: Source) => boolean) => sources.filter(f).length;
  console.log(`\n${sources.length} considered: ${count((s) => s.status === "use" && verdict(s) === "include")} included, ${count((s) => s.status === "use" && verdict(s) === "trial")} on trial, ${count((s) => s.status === "queued")} pass but are not built, ${count((s) => s.status === "out")} out`);
  if (process.argv.includes("--record")) {
    const { q, pool } = await import("../src/lib/db.ts");
    for (const r of await q<any>(`SELECT platform, count(*)::int AS found, count(*) FILTER (WHERE status='approved')::int AS kept, count(*) FILTER (WHERE status='rejected')::int AS dropped FROM feed_items WHERE origin IN ('importer:news','importer:blogs') GROUP BY 1 ORDER BY 2 DESC`))
      console.log(`  ${r.platform}: ${r.found} quotes, ${r.kept} kept, ${r.dropped} dropped, ${r.found - r.kept - r.dropped} waiting`);
    await pool.end();
  }
  for (const b of bad) console.error(`PROBLEM ${b}`);
  if (bad.length) process.exitCode = 1;
}
