// Last step of the nightly job: says what each importer did and fails the run if anything broke.
//   SINCE   when the run began (ISO time); import_runs rows from then on are this run's
//   STEPS   "name=outcome" pairs from the workflow, e.g. "records=success model=failure"
import "./env.ts";
import { appendFileSync } from "node:fs";
import { pool } from "../src/lib/db.ts";

const since = process.env.SINCE || new Date(Date.now() - 6 * 3600_000).toISOString();
const steps = (process.env.STEPS ?? "").split(/\s+/).filter(Boolean).map((s) => s.split("=") as [string, string]);
const { rows } = await pool.query(
  `SELECT importer, ok, added, message, finished_at IS NULL AS cut, round(extract(epoch FROM coalesce(finished_at, now()) - started_at) / 60)::int AS min
   FROM import_runs WHERE started_at >= $1 ORDER BY started_at`, [since]);

const problems = [
  ...steps.filter(([, o]) => o !== "success").map(([n, o]) => `step ${n}: ${o || "did not run"}`),
  ...rows.filter((r) => r.cut || !r.ok).map((r) => `${r.importer}: ${r.cut ? "cut off before it finished" : (r.message || "failed").replace(/\s+/g, " ").slice(0, 200)}`),
];
const table = ["| Importer | Result | Added | Minutes |", "| --- | --- | ---: | ---: |",
  ...rows.map((r) => `| ${r.importer} | ${r.cut ? "cut off" : r.ok ? "ok" : "failed"} | ${r.added ?? 0} | ${r.min} |`)].join("\n");
const text = `${table}\n\n${problems.length ? `**Problems**\n\n${problems.map((p) => `- ${p}`).join("\n")}` : "No problems."}\n`;
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
for (const p of problems) console.log(`::error::${p}`);
await pool.end();
process.exitCode = problems.length ? 1 : 0;
