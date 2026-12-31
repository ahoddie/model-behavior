// New York lobbying reports filed under the wrong group. Until 2026-12-31 the importer matched any client whose name
// contained a group's name, so "Sheet Metal Workers" went to Meta and "Dr Pepper Snapple Group" to Apple. Lists the reports
// from companies that have nothing to do with the group; --apply saves them to data/removed/ and deletes them.
// Union locals filed under the AFL-CIO and the Teamsters are real affiliates and are only counted here.
import { REPO } from "../env.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "../../src/lib/db.ts";
import { sameFiler, tokens } from "../lib/names.ts";

const { rows } = await pool.query(`SELECT f.*, n.name FROM filings f JOIN nodes n ON n.id=f.node_id
  WHERE f.origin='importer:state-lobbying' AND f.filing_id LIKE 'NY-%' AND f.url LIKE '%/8bmh-tuz3.json%' ORDER BY f.node_id, f.filing_id`);
const client = (r: any) => r.filing_id.replace(/^NY-/, "").replace(/-\d{4}-[A-Z]+$/, "").trim();
const other = rows.filter((r) => !sameFiler(tokens(r.name.replace(/\s*\(.*?\)/g, "")), tokens(client(r))));
const affiliate = (r: any) => ["afl-cio", "teamsters"].includes(r.node_id) || /CONSUMER REPORTS|FORD FOUNDATION/.test(client(r));
const wrong = other.filter((r) => !affiliate(r));
const by = (list: any[]) => { const m = new Map<string, [number, number]>(); for (const r of list) { const k = `${r.node_id} <- ${client(r)}`, v = m.get(k) ?? [0, 0]; m.set(k, [v[0] + 1, v[1] + Number(r.amount ?? 0)]); } return m; };
for (const [k, [n, amt]] of by(wrong)) console.log(`${k}: ${n} reports, $${Math.round(amt).toLocaleString("en-US")}`);
console.log(`${wrong.length} of ${rows.length} reports belong to unrelated companies; ${other.length - wrong.length} more are from union locals`);
if (process.argv.includes("--apply")) {
  const dir = join(REPO, "data/removed"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "ny-wrong-filers.json"), JSON.stringify(wrong, null, 1));
  const r = await pool.query(`DELETE FROM filings WHERE id = ANY($1)`, [wrong.map((x) => x.id)]);
  console.log(`deleted ${r.rowCount}; a copy is in data/removed/ny-wrong-filers.json`);
}
await pool.end();
