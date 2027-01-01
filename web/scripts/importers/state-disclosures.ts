// Lobbying reports from the states and cities that publish them as open data, for groups already on the site. No keys.
//  WA: data.wa.gov "Lobbyist Employers Summary" (biux-xiwe): one total per employer and year.
//  CO: data.colorado.gov "Professional Lobbyist Income" (dxfk-9ifj): what each lobbyist was paid by each client, by month.
//  IL: Secretary of State "Active Lobbying Entities and Their Clients" (2hsr-n93j): who is hired. Illinois gives no amounts.
//  Chicago: data.cityofchicago.org "Lobbyist Data - Compensation" (dw2f-w78u), by quarter.
//  Los Angeles: data.lacity.org "Payments Made by Clients to Registered Lobbying Firms" (h6ky-vznd), by quarter.
//  New York City: data.cityofnewyork.us "eLobbyist Data" (fmf3-knd8). New York State's reports (state-lobbying.ts) also
//      cover lobbying of city governments, so the amounts here are left out: adding both would count one payment twice.
// Each becomes one filing per group, name on the record, and year. The current year's row is updated as reports come in.
//   --dry-run prints and saves nothing. --only=wa,co reads only those.
import "../env.ts";
import { pool, q } from "../../src/lib/db.ts";
import { insertFiling, startRun, endRun, politeFetch, sleep } from "../lib/ingest.ts";
import { sameFiler, tokens } from "../lib/names.ts";

export type Filing = { client: string; key: string; period: string; amount: number | null; description: string; url: string };
const DRY = process.argv.includes("--dry-run");
const ONLY = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const SINCE = 2023, NOW = new Date().getFullYear();
const sq = (s: string) => `'${s.replace(/'/g, "''")}'`;
const n = (x: unknown) => Number(String(x ?? "").replace(/[$,]/g, "")) || 0;
const money = (x: number) => Math.round(x) || null;
const list = (xs: unknown[], max = 6) => { const u = [...new Set(xs.map((x) => String(x ?? "").replace(/\s+/g, " ").trim()).filter(Boolean))]; return u.length > max ? `${u.slice(0, max).join("; ")}; and ${u.length - max} more` : u.join("; ").replace(/\.$/, ""); };
async function get(base: string, params: Record<string, string>): Promise<any[]> {
  const r = await politeFetch(`${base}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(180_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${base}`);
  await sleep(300);
  return r.json();
}
const link = (base: string, params: Record<string, string>) => `${base}?${new URLSearchParams(params)}`;
/** Rows gathered under one key, in the order first seen. */
export function groupBy<T>(rows: T[], key: (r: T) => string) { const m = new Map<string, T[]>(); for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r]); return m; }

type Source = { base: string; client: string; where?: string; read: (names: string[], base: string) => Promise<Filing[]> };
const inNames = (col: string, names: string[]) => `${col} in(${names.map(sq).join(",")})`;
export const SOURCES: Record<string, Source> = {
  wa: { base: "https://data.wa.gov/resource/biux-xiwe.json", client: "employer_name", where: `year>='${SINCE}'`,
    // Washington lists registrations through the end of the two-year term, so years still to come are skipped.
    read: async (names, base) => (await get(base, { $select: "id,year,employer_name,total_exp", $where: `${inNames("employer_name", names)} AND year between '${SINCE}' and '${NOW}'`, $limit: "50000" }))
      .map((r) => ({ client: r.employer_name, key: `WA-${r.id}`, period: `WA ${r.year}`, amount: money(n(r.total_exp)), url: link(base, { id: r.id }),
        description: n(r.total_exp) ? "Washington lobbyist employer: pay and expenses for the year." : "Registered as a lobbyist employer in Washington, with no spending on record for the year." })) },
  co: { base: "https://data.colorado.gov/resource/dxfk-9ifj.json", client: "clientname", where: `dateincomereceived>='${SINCE}-01-01'`,
    read: async (names, base) => [...groupBy(await get(base, { $select: "clientname,fiscalyear,lobbyistname,sum(incomeamount) as paid", $group: "clientname,fiscalyear,lobbyistname",
      $where: `${inNames("clientname", names)} AND fiscalyear>='${SINCE - 1}'`, $limit: "50000" }), (r) => `${r.clientname}|${r.fiscalyear}`).values()]
      .map((rs) => ({ client: rs[0].clientname, key: `CO-${rs[0].clientname}-${rs[0].fiscalyear}`, period: `CO ${rs[0].fiscalyear}`, amount: money(rs.reduce((t, r) => t + n(r.paid), 0)),
        url: link(base, { clientname: rs[0].clientname, fiscalyear: rs[0].fiscalyear }), description: `Colorado lobbyist income from this client, for the state fiscal year (July to June). Lobbyists: ${list(rs.map((r) => r.lobbyistname))}.` })) },
  il: { base: "https://illinois-edp.data.socrata.com/resource/2hsr-n93j.json", client: "client_name", where: `ent_reg_year>='${SINCE}'`,
    read: async (names, base) => [...groupBy(await get(base, { $where: `${inNames("client_name", names)} AND ent_reg_year>='${SINCE}'`, $limit: "50000" }), (r) => `${r.client_name}|${r.ent_reg_year}`).values()]
      .map((rs) => ({ client: rs[0].client_name, key: `IL-${rs[0].client_name}-${rs[0].ent_reg_year}`, period: `IL ${rs[0].ent_reg_year}`, amount: null,
        url: link(base, { client_name: rs[0].client_name, ent_reg_year: rs[0].ent_reg_year }), description: `Registered lobbying client in Illinois, which publishes no amounts. Registered through: ${list(rs.map((r) => r.entity_name))}.` })) },
  chicago: { base: "https://data.cityofchicago.org/resource/dw2f-w78u.json", client: "client_name", where: `period_start>='${SINCE}-01-01'`,
    read: async (names, base) => [...groupBy(await get(base, { $select: "client_name,date_extract_y(period_start) as year,lobbyist_first_name,lobbyist_last_name,sum(compensation_amount) as paid",
      $group: "client_name,year,lobbyist_first_name,lobbyist_last_name", $where: `${inNames("client_name", names)} AND period_start>='${SINCE}-01-01'`, $limit: "50000" }), (r) => `${r.client_name}|${r.year}`).values()]
      .map((rs) => ({ client: rs[0].client_name, key: `CHI-${rs[0].client_name}-${rs[0].year}`, period: `Chicago ${rs[0].year}`, amount: money(rs.reduce((t, r) => t + n(r.paid), 0)),
        url: link(base, { $where: `client_name=${sq(rs[0].client_name)} AND date_extract_y(period_start)=${rs[0].year}` }),
        description: `Pay to lobbyists of Chicago city government. Lobbyists: ${list(rs.map((r) => `${r.lobbyist_first_name} ${r.lobbyist_last_name}`))}.` })) },
  la: { base: "https://data.lacity.org/resource/h6ky-vznd.json", client: "client_last_name", where: `report_year>='${SINCE}'`,
    read: async (names, base) => [...groupBy(await get(base, { $select: "client_last_name,report_year,lobbying_firm,sum(amount_paid) as paid", $group: "client_last_name,report_year,lobbying_firm",
      $where: `${inNames("client_last_name", names)} AND report_year>='${SINCE}'`, $limit: "50000" }), (r) => `${r.client_last_name}|${r.report_year}`).values()]
      .map((rs) => ({ client: rs[0].client_last_name, key: `LA-${rs[0].client_last_name}-${rs[0].report_year}`, period: `Los Angeles ${rs[0].report_year}`, amount: money(rs.reduce((t, r) => t + n(r.paid), 0)),
        url: link(base, { client_last_name: rs[0].client_last_name, report_year: rs[0].report_year }), description: `Lobbied Los Angeles city government. ${rs.some((r) => n(r.paid)) ? `Firms paid: ${list(rs.filter((r) => n(r.paid)).map((r) => r.lobbying_firm))}.` : "No payment to a firm on record."}` })) },
  nyc: { base: "https://data.cityofnewyork.us/resource/fmf3-knd8.json", client: "client_name", where: `report_year>='${SINCE}'`,
    read: async (names, base) => [...groupBy(await get(base, { $select: "distinct client_name,report_year,lobbyist_name,lobbyist_activities", $where: `${inNames("client_name", names)} AND report_year>='${SINCE}'`, $limit: "50000" }), (r) => `${r.client_name}|${r.report_year}`).values()]
      .map((rs) => ({ client: rs[0].client_name, key: `NYC-${rs[0].client_name}-${rs[0].report_year}`, period: `NYC ${rs[0].report_year}`, amount: null,
        url: link(base, { client_name: rs[0].client_name, report_year: rs[0].report_year }),
        description: `Lobbied New York City government through ${list(rs.map((r) => r.lobbyist_name))}. On: ${list(rs.map((r) => r.lobbyist_activities), 4).slice(0, 700)}. Pay is left out because New York State's reports can include it.` })) },
};

export async function run() {
  const runId = DRY ? null : await startRun("state-disclosures");
  const notes: string[] = [], failures: string[] = [];
  let added = 0;
  try {
    const actors = (await q<{ id: string; name: string; external_ids: any }>(`SELECT id,name,external_ids FROM nodes WHERE type IN ('lab','investor','funder','think_tank','nonprofit') ORDER BY id`))
      .map((a) => ({ id: a.id, names: [a.name, a.external_ids?.ny_lobby_name, a.external_ids?.calaccess_name].flat().filter(Boolean).map((x) => tokens(String(x).replace(/\s*\(.*?\)/g, ""))) }));
    for (const [id, s] of Object.entries(SOURCES)) {
      if (ONLY && !ONLY.includes(id)) continue;
      try {
        const clients = (await get(s.base, { $select: `${s.client} as c`, $group: s.client, $limit: "50000", ...(s.where ? { $where: s.where } : {}) })).map((r) => r.c).filter(Boolean) as string[];
        if (clients.length < 50) throw new Error(`only ${clients.length} clients listed; the file may have changed`);
        const node = new Map(clients.flatMap((c) => { const a = actors.find((x) => x.names.some((t) => sameFiler(t, tokens(c)))); return a ? [[c, a.id] as const] : []; }));
        const names = [...node.keys()], rows: Filing[] = [];
        for (let i = 0; i < names.length; i += 40) rows.push(...await s.read(names.slice(i, i + 40), s.base));
        let fresh = 0;
        for (const f of rows) {
          const to = node.get(f.client);
          if (!to) continue;
          if (DRY) { console.log([f.period, to, f.client, f.amount ?? "-", f.description.slice(0, 170), f.url].join(" | ")); continue; }
          if (await insertFiling({ node: to, filing_type: "state lobbying", period: f.period, amount: f.amount, description: f.description, url: f.url, filing_id: f.key }, "importer:state-disclosures")) fresh++;
          else await pool.query(`UPDATE filings SET amount=$2, description=$3 WHERE filing_id=$1 AND origin='importer:state-disclosures' AND (amount IS DISTINCT FROM $2 OR description IS DISTINCT FROM $3)`, [f.key, f.amount, f.description]);
        }
        added += fresh;
        notes.push(`${id}: ${rows.length} filings for ${new Set(rows.map((f) => node.get(f.client))).size} groups, ${clients.length} clients read, ${fresh} new`);
        console.log(notes.at(-1));
      } catch (e) { failures.push(`${id}: ${(e as Error).message}`); console.warn(failures.at(-1)); }
    }
    if (runId) await endRun(runId, !failures.length, added, [...failures, ...notes].join("; "));
  } catch (e) { if (runId) await endRun(runId, false, added, String(e)); throw e; }
  if (failures.length) throw new Error(failures.join("; "));
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("state disclosures added", await run()); process.exit(0); }
