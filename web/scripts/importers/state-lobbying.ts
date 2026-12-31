// State lobbying. Both sources are official, need no key, and are read only when there is something new.
//  CA: CAL-ACCESS bulk export (the search pages sit behind bot protection, which this does not bypass). The archive is
//      1.6 GB, so only the one table needed is read out of it, 53 MB, once a week. Uses CVR_LOBBY_DISCLOSURE_CD (Form 635
//      lobbyist-employer reports): every report filed by a lab/investor/advocacy node becomes a filing; bills named in the
//      activity text (e.g. "SB 53") link to bill nodes.
//  NY: data.ny.gov "Client Semi-Annual Report: Beginning 2019" (qym9-xzj6), one report per client and half year, with
//      each lobbyist's fee, the expenses, and the bills lobbied on. Read when New York has updated the file. Until
//      2026-12-31 this read 8bmh-tuz3, which stops in 2018.
//  MA and others: no machine-readable source without bot-protected pages → logged in data/gaps.md.
//  --force reads both now; --dry-run prints what would be added and saves nothing.
import { REPO } from "../env.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pool, q } from "../../src/lib/db.ts";
import { insertFiling, insertLink, startRun, endRun, politeFetch, sleep } from "../lib/ingest.ts";
import { sameFiler, tokens } from "../lib/names.ts";
import { listZip, readZipEntry } from "../lib/remote-zip.ts";

type Actor = { id: string; name: string; external_ids: any };
const DRY = process.argv.includes("--dry-run"), FORCE = DRY || process.argv.includes("--force");
const nameOf = (a: Actor, key: string): string => [a.external_ids?.[key] ?? a.name].flat()[0];

const CA_ZIP_URL = "https://campaignfinance.cdn.sos.ca.gov/dbwebexport.zip";
const caFile = join(REPO, "data/cache/calaccess.json"); // when the table was last read

async function caImport(actors: Actor[], bills: Set<string>) {
  const last = existsSync(caFile) ? Date.parse(JSON.parse(readFileSync(caFile, "utf8")).at) : 0;
  if (!FORCE && Date.now() - last < 6.5 * 864e5) return { added: 0, note: "California not due this week" };
  const entry = (await listZip(CA_ZIP_URL)).find((e) => e.name.endsWith("/CVR_LOBBY_DISCLOSURE_CD.TSV"));
  if (!entry) throw new Error("CAL-ACCESS export has no CVR_LOBBY_DISCLOSURE_CD table");
  const table = await readZipEntry(CA_ZIP_URL, entry);
  const known = new Set((await q<{ filing_id: string }>(`SELECT filing_id FROM filings WHERE filing_id LIKE 'CA-%'`)).map((r) => r.filing_id));
  const linked = new Set((await q<{ k: string }>(`SELECT from_id || '|' || to_id || '|' || source_url AS k FROM links WHERE origin='importer:state-lobbying'`)).map((r) => r.k));
  const want = actors.map((a) => ({ a, t: tokens(nameOf(a, "calaccess_name")) }));
  let header: string[] | null = null, added = 0, reports = 0;
  for (let p = 0; p < table.length;) {
    let e = table.indexOf(10, p); if (e < 0) e = table.length;
    const cols = table.toString("latin1", p, e).replace(/\r$/, "").split("\t");
    p = e + 1;
    if (!header) { header = cols.map((c) => c.trim().toUpperCase()); continue; }
    const row = Object.fromEntries(header.map((h, i) => [h, cols[i]?.trim() ?? ""]));
    if (row.FORM_TYPE !== "F635") continue;
    reports++;
    const filer = tokens(`${row.FILER_NAML} ${row.FILER_NAMF}`);
    const hit = want.find(({ t }) => sameFiler(t, filer));
    if (!hit) continue;
    const url = `https://cal-access.sos.ca.gov/PDFGen/pdfgen.prg?filingid=${row.FILING_ID}&amendid=${row.AMEND_ID}`;
    const from = row.FROM_DATE?.split(" ")[0], thru = row.THRU_DATE?.split(" ")[0];
    // Some reports carry typo'd years (0212, 2033); a date outside the years CAL-ACCESS covers is dropped, not guessed.
    const iso = (d?: string) => { const m = d?.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m && +m[3] >= 1999 && +m[3] <= new Date().getFullYear() + 1 ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; };
    const activity = row.LBY_ACTVTY ?? "";
    const filing_id = `CA-${row.FILING_ID}-${row.AMEND_ID}`;
    if (DRY) { if (!known.has(filing_id)) { added++; console.log(`CA ${hit.a.id} <- ${row.FILER_NAML} ${iso(from)} to ${iso(thru)}`); } continue; }
    if (!known.has(filing_id) && await insertFiling({ node: hit.a.id, filing_type: "state lobbying", period: `CA ${iso(from) ?? from} to ${iso(thru) ?? thru}`, filed_date: iso(row.RPT_DATE?.split(" ")[0]),
      description: `California Form 635 (lobbyist employer report). ${activity.slice(0, 1200)}`, url, filing_id }, "importer:state-lobbying")) added++;
    for (const m of activity.matchAll(/\b(SB|AB|ACA|SCA)\s?-?(\d{1,4})\b/gi)) {
      const year = (iso(thru) ?? "").slice(0, 4);
      const bill = [year, Number(year) - 1].map((y) => `ca-${m[1].toLowerCase()}${m[2]}-${y}`).find((b) => bills.has(b));
      const k = `${hit.a.id}|${bill}|${url}`;
      if (!bill || linked.has(k)) continue;
      linked.add(k);
      await insertLink({ from: hit.a.id, to: bill, type: "money", subtype: "lobbying", amount: null, date_start: iso(from),
        note: `Named in a California Form 635 lobbying report.`, source_url: url }, "importer:state-lobbying");
    }
  }
  if (reports < 1000) throw new Error(`CAL-ACCESS table held only ${reports} Form 635 reports`);
  if (!DRY) mkdirSync(join(REPO, "data/cache"), { recursive: true });
  if (!DRY) writeFileSync(caFile, JSON.stringify({ at: new Date().toISOString() }));
  return { added, note: `California: ${reports} reports read, ${added} new` };
}

const NY = "qym9-xzj6";
const NY_URL = `https://data.ny.gov/resource/${NY}.json`;
const NY_BILL = /\b([SA])\s?0*(\d{1,5})(?:-?[A-Z])?\b/g;
const sq = (s: string) => `'${s.replace(/'/g, "''")}'`;
async function ny(params: Record<string, string>): Promise<any[]> {
  const res = await politeFetch(`${NY_URL}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`New York lobbying: HTTP ${res.status}`);
  return res.json();
}

async function nyImport(actors: Actor[]) {
  // One question first: when New York last changed the file. Unchanged since the last good run means there is nothing to
  // search for, except for groups added since.
  const meta = await politeFetch(`https://data.ny.gov/api/views/${NY}.json`);
  if (!meta.ok) throw new Error(`New York lobbying: HTTP ${meta.status}`);
  const changed = Number(((await meta.json()) as any).rowsUpdatedAt) * 1000;
  const [last] = await q<{ at: Date | null; filed: number }>(`SELECT (SELECT max(started_at) FROM import_runs WHERE importer='state-lobbying' AND ok) AS at, (SELECT count(*)::int FROM filings WHERE url LIKE $1) AS filed`, [`${NY_URL}%`]);
  const same = !FORCE && last.filed > 0 && last.at && changed < +new Date(last.at);
  if (same) {
    const fresh = new Set((await q<{ id: string }>(`SELECT id FROM nodes WHERE created_at > $1`, [last.at])).map((r) => r.id));
    actors = actors.filter((a) => fresh.has(a.id));
  }
  const updated = new Date(changed).toISOString().slice(0, 10);
  const want = actors.map((a) => ({ a, t: tokens(nameOf(a, "ny_lobby_name")) })).filter((w) => w.t.length);
  if (!want.length) return { added: 0, note: `New York unchanged since ${updated}` };

  // 1. Which clients are these groups? Asked by the first three words of each name, five at a time; broader questions than
  // that take New York's server over a minute.
  const words = [...new Set(want.flatMap(({ a }) => { const w = nameOf(a, "ny_lobby_name").toUpperCase().replace(/\s*\(.*?\)/g, "").replace(/^THE /, "").split(/[ ,]+/).slice(0, 3).join(" "); return [w, `THE ${w}`]; }))];
  const clients = new Map<string, Actor>();
  for (let i = 0; i < words.length; i += 5) {
    const rows = await ny({ $select: "contractual_client_name as c", $group: "contractual_client_name", $limit: "50000",
      $where: words.slice(i, i + 5).map((w) => `starts_with(upper(contractual_client_name), ${sq(w)})`).join(" OR ") });
    for (const { c } of rows) { const hit = c && want.find((w) => sameFiler(w.t, tokens(c))); if (hit) clients.set(c, hit.a); }
    await sleep(500);
  }

  // 2. Their reports. A report repeats on many rows, one for each lobbyist, expense, bill, and official lobbied.
  type Report = { a: Actor; client: string; kind: string; year: string; half: string; fees: Map<string, number>; items: Map<string, number>; other: number; about: Map<string, string> };
  const reports = new Map<string, Report>();
  const n = (x: unknown) => Number(String(x ?? "").replace(/[$,]/g, "")) || 0;
  for (const [client, a] of clients) {
    for (let offset = 0; ; offset += 50000) {
      const rows = await ny({ contractual_client_name: client, $order: "unique_id", $limit: "50000", $offset: String(offset),
        $select: "unique_id,form_submission_id,filing_type,reporting_year,reporting_period,principal_lobbyist,current_period_compensation,current_period_reimbursement,lobbying_expenses_less_than_75,lobbying_expenses_for_non_lobbying_employees,itemized_expense_amount,type_of_lobbying_focus,focus_identifying_number" });
      for (const r of rows) {
        const id = String(r.form_submission_id), [, lobbyist, item] = String(r.unique_id).split("-");
        const rep = reports.get(id) ?? { a, client, kind: r.filing_type ?? "", year: r.reporting_year, half: r.reporting_period, fees: new Map(), items: new Map(), about: new Map(),
          other: n(r.lobbying_expenses_less_than_75) + n(r.lobbying_expenses_for_non_lobbying_employees) };
        reports.set(id, rep);
        rep.fees.set(lobbyist, n(r.current_period_compensation) + n(r.current_period_reimbursement));
        if (n(r.itemized_expense_amount)) rep.items.set(item, n(r.itemized_expense_amount));
        const what = String(r.focus_identifying_number ?? "").replace(/\s+/g, " ").trim();
        if (what) rep.about.set(what, r.type_of_lobbying_focus ?? "");
      }
      if (rows.length < 50000) break;
    }
    await sleep(500);
  }

  // An amended report replaces the one before it, and New York's file can hold both: keep the newest amendment.
  const replaced = new Map<string, string>(); // old form number -> the one that replaced it
  const byHalf = new Map<string, string[]>();
  for (const [form, r] of reports) { const k = [r.a.id, tokens(r.client).join(" "), r.year, r.half].join("|"); byHalf.set(k, [...(byHalf.get(k) ?? []), form]); }
  for (const forms of byHalf.values()) {
    const last = forms.filter((f) => /amend/i.test(reports.get(f)!.kind)).sort((x, y) => Number(x) - Number(y)).at(-1);
    if (last) for (const f of forms) if (f !== last) { replaced.set(f, last); reports.delete(f); }
  }

  // Bills on the map by number and session, e.g. "S6953-2025". New York numbers its bills afresh every two years, starting
  // in odd years, and one bill has a number in each chamber.
  const bills = new Map((await q<{ id: string; t: string }>(`SELECT n.id, concat_ws(' ', n.name, b.identifier) AS t FROM nodes n LEFT JOIN bills b USING (id) WHERE n.type='bill' AND n.id LIKE 'ny-%'`))
    .flatMap(({ id, t }) => { const y = Number(id.match(/\d{4}$/)?.[0]); return [...t.matchAll(NY_BILL)].map((m) => [`${m[1]}${m[2]}-${y - (y % 2 ? 0 : 1)}`, id] as const); }));
  let added = 0;
  const onFile = new Map((await q<{ filing_id: string; url: string }>(`SELECT filing_id, url FROM filings WHERE url LIKE $1`, [`${NY_URL}%`])).map((r) => [r.filing_id, r.url]));
  // A report on file whose amendment arrived since becomes that amendment.
  if (!DRY) for (const [old, now] of replaced) if (onFile.has(`NY-${old}`) && !onFile.has(`NY-${now}`)) {
    await pool.query(`UPDATE filings SET filing_id=$2, url=$3 WHERE filing_id=$1 AND url LIKE $4`, [`NY-${old}`, `NY-${now}`, `${NY_URL}?form_submission_id=${now}`, `${NY_URL}%`]);
    onFile.set(`NY-${now}`, "");
  }
  for (const [form, r] of [...reports].sort((x, y) => Number(x[0]) - Number(y[0]))) {
    const sum = (m: Map<string, number>) => [...m.values()].reduce((t, x) => t + x, 0);
    const amount = Math.round(sum(r.fees) + sum(r.items) + r.other) || null;
    const isBill = (k: string) => /bill/i.test(r.about.get(k)!);
    const about = [...r.about.keys()].sort((x, y) => Number(isBill(y)) - Number(isBill(x)));
    const half = /^jan/i.test(r.half) ? "January to June" : "July to December";
    const url = `${NY_URL}?form_submission_id=${form}`;
    // A client can file two original reports for one half year, so the form number is the key.
    const filing_id = `NY-${form}`;
    const description = `New York client semi-annual report. ${about.join("; ").slice(0, 1200)}`;
    if (DRY) { added++; console.log(`NY ${form} ${r.kind} ${r.a.id} <- ${r.client} ${r.year} ${half} $${amount} ${description.slice(40, 150)}`); }
    else if (!onFile.has(filing_id)) {
      if (await insertFiling({ node: r.a.id, filing_type: "state lobbying", period: `NY ${r.year} ${half}`, amount, description, url, filing_id }, "importer:state-lobbying")) added++;
    } else await pool.query(`UPDATE filings SET amount=$2, description=$3 WHERE filing_id=$1 AND url=$4 AND (amount IS DISTINCT FROM $2 OR description IS DISTINCT FROM $3)`, [filing_id, amount, description, url]);
    const seen = new Set<string>();
    if (DRY) continue;
    for (const m of about.filter(isBill).join(" ").matchAll(NY_BILL)) {
      const bill = bills.get(`${m[1]}${m[2]}-${Number(r.year) - (Number(r.year) % 2 ? 0 : 1)}`);
      if (!bill || seen.has(bill)) continue;
      seen.add(bill);
      await insertLink({ from: r.a.id, to: bill, type: "money", subtype: "lobbying", amount: null, date_start: `${r.year}-${half.startsWith("Jan") ? "01" : "07"}-01`,
        note: "Named in a New York client lobbying report.", source_url: url }, "importer:state-lobbying");
    }
  }
  return { added, note: `New York (updated ${updated}): ${reports.size} reports from ${clients.size} clients, ${added} new` };
}

export async function run() {
  const runId = DRY ? null : await startRun("state-lobbying");
  let added = 0;
  const notes: string[] = [], failures: string[] = [];
  try {
    const actors = await q<Actor>(`SELECT id,name,external_ids FROM nodes WHERE type IN ('lab','investor','funder','think_tank','nonprofit') ORDER BY id`);
    const bills = new Set((await q<{ id: string }>(`SELECT id FROM nodes WHERE type='bill' AND (id LIKE 'ca-%' OR id LIKE 'ny-%')`)).map((b) => b.id));
    // One state being down does not keep the other from being read.
    for (const [state, read] of [["New York", nyImport], ["California", caImport]] as const) {
      try { const r = await read(actors, bills); added += r.added; notes.push(r.note); } catch (e) { failures.push(`${state}: ${(e as Error).message}`); }
    }
    const summary = [...failures, ...notes].join("; ");
    console.log(`state-lobbying: ${summary}`);
    if (runId) await endRun(runId, !failures.length, added, summary);
  } catch (e) { if (runId) await endRun(runId, false, added, String(e)); throw e; }
  if (failures.length) throw new Error(failures.join("; "));
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("state lobbying added", await run()); process.exit(0); }
