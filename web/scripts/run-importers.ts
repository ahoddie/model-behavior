// Run importers on demand: `pnpm import` (all), `pnpm import lda fec`, or `pnpm import --skip=fec`.
// After importing: refresh search. (New URLs are no longer archived, since 2026-11-16.)
import "./env.ts";
import { pool } from "../src/lib/db.ts";
import { notifySite } from "./lib/ingest.ts";

export const IMPORTERS = ["lda", "fec", "propublica", "regulations", "congress", "openstates", "bills-federal", "bills-ncsl", "bills-openstates", "bills-ca", "bills-states", "state-lobbying", "state-disclosures", "state-positions", "news", "social", "blogs", "transcripts"] as const;

export async function runImporters(names: string[]) {
  const results: Record<string, number | string> = {};
  for (const name of names) {
    try {
      const mod = await import(`./importers/${name}.ts`);
      results[name] = await mod.run();
    } catch (e) { results[name] = `error: ${(e as Error).message}`; console.error(name, e); }
    console.log(name, results[name]);
  }
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pick = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  // --skip=fec,news leaves those out (daily.sh runs the FEC donor backfill as its own step, before the rest).
  const skip = process.argv.slice(2).filter((a) => a.startsWith("--skip=")).flatMap((a) => a.slice(7).split(","));
  const names = (pick.length ? pick : [...IMPORTERS]).filter((n) => !skip.includes(n));
  const results = await runImporters(names);
  // Everything still runs, but a failed importer makes the command fail, so the nightly job can report it.
  if (Object.values(results).some((r) => typeof r === "string")) process.exitCode = 1;
  const { indexAll } = await import("./index-search.ts");
  await indexAll().catch((e) => console.warn("search index:", e.message));
  await notifySite();
  await pool.end();
}
