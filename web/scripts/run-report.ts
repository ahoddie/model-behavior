// Last step of each scheduled workflow: says what each importer did and fails the run if anything broke.
//   SINCE   when the run began (ISO time); import_runs rows from then on are this run's
//   STEPS   "name=outcome" pairs from the workflow, e.g. "records=success model=failure"
//   ONLY    just these importers, comma-separated; IGNORE leaves some out. Workflows overlap, so each reports on its own.
//   REFRESH refresh the hosted site, but only if an importer added or changed something
import "./env.ts";
import { appendFileSync } from "node:fs";
import { pool } from "../src/lib/db.ts";
import { notifySite } from "./lib/ingest.ts";

const since = process.env.SINCE || new Date(Date.now() - 6 * 3600_000).toISOString();
const steps = (process.env.STEPS ?? "").split(/\s+/).filter(Boolean).map((s) => s.split("=") as [string, string]);
const names = (s?: string) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const only = names(process.env.ONLY), ignore = names(process.env.IGNORE);
const all = await pool.query(
  `SELECT importer, ok, added, message, finished_at IS NULL AS cut, round(extract(epoch FROM coalesce(finished_at, now()) - started_at) / 60)::int AS min
   FROM import_runs WHERE started_at >= $1 ORDER BY started_at`, [since]);
const rows = all.rows.filter((r) => (!only.length || only.includes(r.importer)) && !ignore.includes(r.importer));

// A site that turns a visit away (HTTP 403) is its own choice, not a fault to fix, so it doesn't turn the run red. /health
// shows it, and calls the source late once it has gone too long without a good run.
const refused = (r: { ok: boolean | null; message: string | null }) => !r.ok && /turned this visit away/.test(r.message ?? "");
const problems = [
  ...steps.filter(([, o]) => o !== "success").map(([n, o]) => `step ${n}: ${o || "did not run"}`),
  ...rows.filter((r) => r.cut || (!r.ok && !refused(r))).map((r) => `${r.importer}: ${r.cut ? "cut off before it finished" : (r.message || "failed").replace(/\s+/g, " ").slice(0, 200)}`),
];
const table = ["| Importer | Result | Added | Minutes |", "| --- | --- | ---: | ---: |",
  ...rows.map((r) => `| ${r.importer} | ${r.cut ? "cut off" : r.ok ? "ok" : refused(r) ? "turned away" : "failed"} | ${r.added ?? 0} | ${r.min} |`)].join("\n");
const text = `${table}\n\n${problems.length ? `**Problems**\n\n${problems.map((p) => `- ${p}`).join("\n")}` : "No problems."}\n`;
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
for (const p of problems) console.log(`::error::${p}`);
// The bill importers count changed bills in their message ("3 AI bills new or changed") and new ones in added.
if (process.env.REFRESH && rows.some((r) => r.added > 0 || /^[1-9]\d* /.test(r.message ?? ""))) await notifySite();
await pool.end();
process.exitCode = problems.length ? 1 : 0;
