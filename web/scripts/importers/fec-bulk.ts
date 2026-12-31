// FEC bulk files (no key needed): https://www.fec.gov/data/browse-data/?tab=bulk-data
//  - independent_expenditure (daily): what each PAC on the map spent for or against each candidate.
//  - webk (daily): the FEC's own total for each PAC, used to check ours and to stop a double count.
//  - pas2 (weekly): gifts from AI-focused and crypto PACs to candidates.
//  - oth (weekly): transfers between two committees on the map.
//  - indiv (weekly, 1.4 GB read as a stream and not stored): gifts from tracked donors to committees on the map.
// config/pac-focus.json sorts the PACs. AI-focused and crypto PACs get one row per candidate and side for the cycle; its
// amount is updated in place. General PACs get only a total, in pac_totals (db/migrations/230).
//
//   tsx scripts/importers/fec-bulk.ts [--dry-run] [--no-gifts] [--force] [--cycle=2024]
// --dry-run reads the database in a read-only transaction, writes nothing, and prints what would change.
// --cycle=2024 backfills gifts and transfers only. --force rereads weekly files FEC hasn't changed since the last run.
import { REPO } from "../env.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "../../src/lib/db.ts";
import { insertLink, upsertNode, startRun, endRun, politeFetch, canonicalId, rejections } from "../lib/ingest.ts";
import { BULK, eachZipLine, lastModified } from "../lib/fec-stream.ts";

const ORIGIN = "importer:fec-bulk";
type Focus = "ai" | "crypto" | "general";
type Pac = { node: string; fec: string | null; focus: Focus; reason: string; source: string };
type Stored = { from_id: string; to_id: string; subtype: string | null; amount: number; date: string | null; source_url: string; origin: string; removed: boolean };
type Gift = { from: string; to: string; date: string; amount: number; subtype: string; note: string; url: string; who?: { city: string; employer: string; text: string } };

const cents = (n: number) => Math.round(n * 100) / 100;
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const sum = (xs: number[]) => cents(xs.reduce((a, b) => a + b, 0));
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const group = <T>(xs: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of xs) { const k = key(x); const g = m.get(k); if (g) g.push(x); else m.set(k, [x]); } return m; };
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
// 04-MAY-26 (spending file), 05042026 (zipped files), or 05/04/2026 (summary) as 2026-05-04.
export function isoDay(s: string): string | null {
  let m = s.match(/^(\d{2})-([A-Z]{3})-(\d{2})$/);
  if (m) return MONTHS.includes(m[2]) ? `20${m[3]}-${String(MONTHS.indexOf(m[2]) + 1).padStart(2, "0")}-${m[1]}` : null;
  m = s.match(/^(\d{2})\/?(\d{2})\/?(\d{4})$/);
  return m ? `${m[3]}-${m[1]}-${m[2]}` : null;
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += c; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() ?? [];
  return rows.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

export type Spend = { committee: string; cand: string; candName: string; office: string; state: string; district: string; amount: number; stance: "support" | "oppose" | null; date: string | null };
/**
 * Independent expenditures that still stand. An amended filing replaces the whole filing named in prev_file_num, so every
 * line of a replaced filing is dropped (chains included: each version names the one before it). Within a filing a line is
 * its transaction id; ids repeat across filings at some PACs, so they are never compared between filings.
 */
export function standing(rows: Record<string, string>[]): Spend[] {
  const replaced = new Set(rows.filter((r) => r.prev_file_num && r.prev_file_num !== r.file_num).map((r) => `${r.spe_id}|${r.prev_file_num}`));
  const seen = new Set<string>();
  // Some lines name a candidate but leave out the id. The same name and seat elsewhere in the file supplies it.
  const seat = (r: Record<string, string>) => `${r.cand_name}|${r.can_office_state}|${r.can_office}`;
  const idOf = new Map(rows.filter((r) => r.cand_id).map((r) => [seat(r), r.cand_id]));
  const out: Spend[] = [];
  for (const r of rows) {
    const amount = Number(r.exp_amo);
    if (!amount || replaced.has(`${r.spe_id}|${r.file_num}`)) continue;
    const line = [r.spe_id, r.file_num, r.tran_id, r.cand_id, r.exp_amo, r.sup_opp].join("|");
    if (r.tran_id && seen.has(line)) continue;
    seen.add(line);
    out.push({ committee: r.spe_id, cand: r.cand_id || idOf.get(seat(r)) || "", candName: r.cand_name, office: r.can_office, state: r.can_office_state, district: r.can_office_dis, amount,
      stance: r.sup_opp === "S" ? "support" : r.sup_opp === "O" ? "oppose" : null, date: isoDay(r.exp_date) ?? isoDay(r.dissem_dt) });
  }
  return out;
}

// The FEC writes names as "BARR, GARLAND ANDY" and "BAIRD, JAMES R DR.".
const TITLES = /^(MR|MRS|MS|DR|HON|REP|SEN|SENATOR|REPRESENTATIVE|GOV|THE|HONORABLE|COL|LT|MD|PHD|ESQ)$/, SUFFIX = /^(JR|SR|II|III|IV|V)$/;
export function parseName(s: string) {
  const [l = "", ...rest] = s.toUpperCase().replace(/[.'"()]/g, "").split(",");
  const words = (x: string) => x.trim().split(/\s+/).filter((w) => w && !TITLES.test(w));
  const all = [...words(l), ...words(rest.join(" "))];
  return { last: words(l).filter((w) => !SUFFIX.test(w)).join(" "), given: words(rest.join(" ")).filter((w) => !SUFFIX.test(w)), suffix: all.find((w) => SUFFIX.test(w)) ?? "" };
}
const cap = (s: string) => s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\bMc([a-z])/g, (_, a) => `Mc${a.toUpperCase()}`);
const displayName = (s: string) => {
  const p = parseName(s), given = p.given.filter((w) => w.length > 1);
  return [...(given.length ? given : p.given).map(cap), cap(p.last), p.suffix ? (/^(JR|SR)$/.test(p.suffix) ? `${cap(p.suffix)}.` : p.suffix) : ""].filter(Boolean).join(" ");
};

// Memo lines that are not money to this committee; the same rule as fec.ts. Receipt types 15J and 18J are a party's share of
// a joint fundraising gift, already counted at the joint committee.
const passThrough = (memo: string, type: string) => /^(\*\s*)?EARMARK/i.test(memo) || /^\*\s/.test(memo) || /\bJFC\b|JOINT FUNDRAIS/i.test(memo) || /^(15J|18J|24I|24T|11J)$/.test(type);

// Names the FEC's capital letters can't be turned back into, or that use a name the person doesn't go by.
const NAMES: Record<string, string> = {
  H0WA08046: "Suzan DelBene", H4AR02141: "French Hill", H6IL02298: "Robert Peters", H8WI01156: "Bryan Steil", H2AK01083: "Nick Begich", H0AL01055: "Jerry Carl",
  H8VA06104: "Ben Cline", H0GA08099: "Austin Scott", H8SC04250: "William Timmons", H4TX09095: "Al Green", H6CA26266: "Jacqui Irwin", H2GA13012: "David Scott",
  S6IL00482: "Raja Krishnamoorthi", H8GA06393: "Lucy McBath",
};

// Relatives whose name also fits a donor's: Ronny Conway is Ron Conway's son.
const OTHERS: Record<string, string[]> = { "ron-conway": ["RONNY"] };

const DAY = 86400000;
/** The lines not already on the site. Each stored row accounts for one line with the same two parties, amount, and a date within `days`. */
export function missing(lines: Gift[], stored: Stored[], days: number) {
  const left = [...stored], add: Gift[] = [];
  const near = (a: string, b: string | null) => b != null && Math.abs(Date.parse(a) - Date.parse(b)) <= days * DAY;
  // Same-day matches first, so a nearby date is used only when nothing exact is left.
  let rest = lines;
  for (const same of [(l: Gift, s: Stored) => l.date === s.date, (l: Gift, s: Stored) => near(l.date, s.date)]) {
    const next: Gift[] = [];
    for (const l of rest) { const i = left.findIndex((s) => Math.abs(s.amount - l.amount) <= 1 && same(l, s)); if (i < 0) next.push(l); else left.splice(i, 1); }
    rest = next;
  }
  add.push(...rest);
  return { add, unmatched: left.filter((s) => !s.removed) };
}
/** Drops a voided or refunded payment together with the line that reverses it. */
function net(lines: Gift[]): Gift[] {
  const keep = lines.filter((l) => l.amount > 0);
  for (const n of lines.filter((l) => l.amount < 0)) { const i = keep.findIndex((l) => Math.abs(l.amount + n.amount) < 0.01); if (i >= 0) keep.splice(i, 1); }
  return keep;
}

export async function run(args: string[] = []): Promise<number> {
  const dry = args.includes("--dry-run"), force = args.includes("--force") || dry;
  const cycle = Number(args.find((a) => a.startsWith("--cycle="))?.slice(8) ?? 2026), yy = String(cycle).slice(2);
  const current = cycle === 2026;
  const file = (name: string) => `${BULK}/${cycle}/${name}`;
  const { pacs } = JSON.parse(readFileSync(join(REPO, "config/pac-focus.json"), "utf8")) as { pacs: Pac[] };

  // Every read happens in one read-only transaction, closed before anything is written.
  const db = await pool.connect();
  const read = async <T>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as T[];
  let nodes: { id: string; type: string; name: string; fec: string[]; race: string | null; descriptor: string | null }[], stored: Stored[], donors: { id: string; name: string }[];
  let last: Record<string, string> = {}, ready = false;
  try {
    await db.query("BEGIN TRANSACTION READ ONLY");
    nodes = await read(`SELECT id, type, name, descriptor, external_ids->>'race' AS race,
      CASE jsonb_typeof(external_ids->'fec') WHEN 'array' THEN ARRAY(SELECT jsonb_array_elements_text(external_ids->'fec')) WHEN 'string' THEN ARRAY[external_ids->>'fec'] ELSE '{}' END AS fec FROM nodes`);
    stored = await read(`SELECT from_id, to_id, subtype, amount::float8 AS amount, date_start::text AS date, source_url, origin, false AS removed FROM links WHERE type='money' AND amount > 0
      UNION ALL SELECT from_id, to_id, subtype, amount::float8, date_start::text, source_url, origin, true FROM links_removed WHERE type='money' AND amount > 0`);
    donors = await read(`SELECT DISTINCT n.id, n.name FROM nodes n JOIN links l ON l.from_id=n.id WHERE n.type='person' AND l.type='money' AND l.source_url ILIKE '%fec.gov%'
      UNION SELECT id, name FROM nodes WHERE type='person' AND external_ids ? 'fec_donor'`);
    ready = (await read<{ ok: boolean }>(`SELECT to_regclass('pac_totals') IS NOT NULL AS ok`))[0].ok;
    const [prev] = await read<{ message: string }>(`SELECT message FROM import_runs WHERE importer=$1 AND ok AND message LIKE '{%' ORDER BY id DESC LIMIT 1`, [`fec-bulk-${cycle}`]);
    try { last = JSON.parse(prev?.message ?? "{}"); } catch { /* an unreadable note only means the files are read again */ }
    await db.query("COMMIT");
  } finally { db.release(); }
  if (!ready && !dry && current) throw new Error("pac_totals is missing: apply db/migrations/230_pac_totals.sql first");

  const runId = dry ? 0 : await startRun(`fec-bulk-${cycle}`);
  let added = 0, updated = 0;
  try {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const list = pacs.filter((p) => byId.has(p.node) || (console.warn(`fec-bulk: ${p.node} is in pac-focus.json but not on the map`), false));
    const focus = new Map(list.map((p) => [p.node, p]));
    const nodeOf = new Map<string, string>();
    for (const n of nodes) if (n.type !== "lawmaker" && n.type !== "person") for (const c of n.fec) nodeOf.set(c, n.id);
    for (const p of list) if (p.fec) nodeOf.set(p.fec, p.node);
    for (const n of nodes) if (n.type === "pac" && !focus.has(n.id)) console.warn(`fec-bulk: ${n.id} is not sorted in config/pac-focus.json, so it is counted as general`);
    const live = stored.filter((s) => !s.removed);
    const seen: Record<string, string> = { ...last };
    // FEC_BULK_CACHE keeps the lines a run used, so a repeat while developing doesn't download the big files again.
    const cacheDir = process.env.FEC_BULK_CACHE;
    const lines = async (name: string, keep: (p: string[]) => boolean): Promise<string[][] | null> => {
      const cache = cacheDir ? join(cacheDir, `${name}.lines`) : null;
      if (cache && existsSync(cache)) return readFileSync(cache, "utf8").split("\n").filter(Boolean).map((l) => l.split("|")).filter(keep);
      const url = file(`${name}.zip`), mod = await lastModified(url);
      if (!force && mod && last[name] === mod) { console.log(`fec-bulk: ${name} unchanged since ${mod}`); return null; }
      const t = Date.now(), out: string[][] = [];
      const n = await eachZipLine(url, (l) => { const p = l.split("|"); if (keep(p)) out.push(p); });
      console.log(`fec-bulk: ${name}: ${n.toLocaleString()} lines in ${Math.round((Date.now() - t) / 1000)} s, ${out.length} used`);
      if (cache) writeFileSync(cache, out.map((p) => p.join("|")).join("\n"));
      if (mod) seen[name] = mod;
      return out;
    };
    const doc = (p: string[], tx: number) => `https://docquery.fec.gov/cgi-bin/fecimg/?${p[4]}${p[tx] ? `#tx-${p[tx].trim().replace(/\s/g, "%20")}` : ""}`; // some ids contain spaces

    // Lines for one pair of parties that aren't on the site. A pair is held, not added to, when the site has an FEC row in this
    // cycle that matches no line: it may be a sum of several lines, and adding them would count the same money twice.
    const held: string[] = [];
    const inCycle = (d: string | null) => !d || (d >= `${cycle - 1}-01-01` && d <= `${cycle}-12-31`);
    const pairs = async (all: Gift[], days: number) => {
      for (const [k, ls] of group(all.filter((l) => l.from !== l.to), (l) => `${l.from}|${l.to}`)) {
        const [from, to] = k.split("|");
        const have = stored.filter((s) => s.from_id === from && s.to_id === to && s.subtype !== "independent expenditure");
        const { add, unmatched } = missing(net(ls), have, days);
        const loose = unmatched.filter((s) => inCycle(s.date));
        const want = add.filter((l) => l.amount >= 1000);
        if (!want.length) continue;
        const text = `${from} → ${to}: ${want.length} of ${ls.length} lines, ${usd(sum(want.map((l) => l.amount)))}`;
        if (loose.length) { held.push(`${text}; ${loose.length} row(s) on the site match no line (${loose.map((s) => `${usd(s.amount)} ${s.date ?? "undated"}`).join(", ")})`); continue; }
        console.log(`  add ${text}`);
        for (const l of want) {
          if (dry) { added++; continue; }
          if (await insertLink({ from: l.from, to: l.to, type: "money", subtype: l.subtype, amount: l.amount, date_start: l.date, note: l.note, source_url: l.url }, ORIGIN)) added++;
        }
      }
    };

    // ── Candidates ──
    const cands = new Map<string, { name: string; party: string; state: string; office: string; district: string }>();
    await eachZipLine(file(`cn${yy}.zip`), (l) => { const p = l.split("|"); cands.set(p[0], { name: p[1], party: p[2], state: p[4], office: p[5], district: p[6] }); });
    const made = new Map<string, { node: any; race: any }>();
    const candNode = new Map<string, string>(), byName: string[] = [];
    for (const n of nodes) if (n.type === "lawmaker") for (const c of n.fec) candNode.set(c, n.id);
    // The FEC id decides. A candidate who changed offices has a second id, so next comes the same surname and state with a
    // shared given name. Anyone else is a new candidate. Two people can share a name (the site has two Mike Rogers).
    const resolve = (id: string, name: string, office: string, state: string, district: string): string => {
      const hit = candNode.get(id); if (hit) return hit;
      const p = parseName(name), st = state.toUpperCase();
      const inState = (n: (typeof nodes)[number]) => n.race?.startsWith(`race-${cycle}-${st.toLowerCase()}-`) || n.fec.some((f) => /^[HS]\d/.test(f) && f.slice(2, 4) === st);
      const same = nodes.filter((n) => {
        if (n.type !== "lawmaker" || !inState(n)) return false;
        const w = n.name.toUpperCase().replace(/[.']/g, "").split(/\s+/).filter((x) => !SUFFIX.test(x));
        return w.slice(1).join(" ").endsWith(p.last) && p.given.some((g) => g.length > 1 && w[0].length > 1 && (g.startsWith(w[0]) || w[0].startsWith(g)));
      });
      if (same.length === 1) { byName.push(`${name} (${id}) is ${same[0].id}`); candNode.set(id, same[0].id); return same[0].id; }
      const c = cands.get(id), label = NAMES[id] ?? displayName(c?.name || name), off = c?.office ?? office, dist = String(Number(c?.district ?? district) || 0);
      let nid = `lawmaker-${slug(label)}`;
      if (byId.has(nid) || made.has(nid)) nid += `-${st.toLowerCase()}`;
      const seat = off === "S" ? `${st} Senate` : `${st}${dist === "0" ? " at-large" : `-${dist}`} House`, race = `race-${cycle}-${st.toLowerCase()}-${off === "S" ? "sen" : dist === "0" ? "al" : dist}`;
      const raceUrl = off === "S" ? `https://www.fec.gov/data/elections/senate/${st}/${cycle}/` : `https://www.fec.gov/data/elections/house/${st}/${dist.padStart(2, "0")}/${cycle}/`;
      made.set(nid, { race: { id: race, type: "race", name: `${cycle} ${seat} race`, descriptor: `${cycle} election for ${seat}`, cluster: "races", source_url: raceUrl },
        node: { id: nid, type: "lawmaker", name: label, descriptor: `${cycle} candidate, ${seat}${c?.party ? ` (${c.party})` : ""}`, cluster: "lawmakers",
          external_ids: { fec: id, race }, source_url: `https://www.fec.gov/data/candidate/${id}/` } });
      candNode.set(id, nid);
      return nid;
    };
    const ensure = async (id: string) => { const m = made.get(id); if (!m || dry) return; if (!byId.has(m.race.id)) await upsertNode(m.race); await upsertNode(m.node); };

    if (current) {
      // ── Independent expenditures ──
      const res = await politeFetch(file(`independent_expenditure_${cycle}.csv`));
      if (!res.ok) throw new Error(`independent_expenditure_${cycle}.csv: HTTP ${res.status}`);
      const spend = group(standing(parseCsv(Buffer.from(await res.arrayBuffer()).toString("latin1"))).filter((s) => nodeOf.has(s.committee)), (s) => s.committee);
      if (!spend.size) throw new Error("the spending file has no lines for any PAC on the map; its format may have changed");
      const official = new Map<string, { ie: number; through: string | null }>();
      await eachZipLine(file(`webk${yy}.zip`), (l) => { const p = l.split("|"); if (nodeOf.has(p[0])) official.set(p[0], { ie: Number(p[23]) || 0, through: isoDay(p[p.length - 1]) }); });

      const table: string[][] = [["PAC", "Focus", "FEC lines", "FEC summary", "Stated total", "On the site", "To add", "Rows"]];
      const checks: string[] = [];
      for (const p of list) {
        const rows = p.fec ? spend.get(p.fec) ?? [] : [], off = p.fec ? official.get(p.fec) : undefined;
        const total = sum(rows.map((r) => r.amount)), best = Math.max(total, off?.ie ?? 0);
        // What the site states as the PAC's total: the FEC's summary, plus lines dated after the last report it covers.
        const stated = off?.ie ? cents(off.ie + sum(rows.filter((r) => off.through && r.date && r.date > off.through).map((r) => r.amount))) : total;
        const mine = live.filter((s) => s.from_id === p.node && s.origin === ORIGIN && s.subtype === "independent expenditure");
        const others = live.filter((s) => s.from_id === p.node && s.origin !== ORIGIN && s.subtype === "independent expenditure" && (!s.date || s.date >= `${cycle - 1}-01-01`));
        const site = sum(others.map((s) => s.amount)), fecSite = sum(others.filter((s) => s.source_url.includes("fec.gov")).map((s) => s.amount));
        // Compared across every row, so a candidate already covered by a hand-entered row gets only the part that is missing.
        const plan: { to: string; amount: number; fec: number; stance: Spend["stance"]; date: string | null; url: string; n: number }[] = [];
        if (p.focus !== "general") {
          const sides = group(rows.filter((r) => r.cand), (r) => `${resolve(r.cand, r.candName, r.office, r.state, r.district)}|${r.stance ?? ""}`);
          for (const [k, rs] of sides) {
            const [to, stance] = k.split("|"), fec = sum(rs.map((r) => r.amount));
            const had = sum(live.filter((s) => s.from_id === p.node && s.to_id === to && s.origin !== ORIGIN && s.subtype === "independent expenditure").map((s) => s.amount));
            const sides2 = [...sides.keys()].filter((x) => x.startsWith(`${to}|`)).length;
            // A stored row has no side to compare in this query, so with money on both sides of one candidate nothing is added next to hand-entered rows.
            const gap = cents(had && sides2 > 1 ? 0 : fec - had);
            const ids = [...new Set(rs.map((r) => r.cand))];
            if (gap >= 1000 || (gap > 0 && mine.some((m) => m.to_id === to))) plan.push({ to, amount: gap, fec, stance: (stance || null) as Spend["stance"], date: rs.map((r) => r.date).filter(Boolean).sort().at(-1) ?? null, n: rs.length,
              url: `https://www.fec.gov/data/independent-expenditures/?data_type=processed&committee_id=${p.fec}${ids.map((c) => `&candidate_id=${c}`).join("")}&cycle=${cycle}` });
          }
        }
        let toAdd = sum(plan.map((x) => x.amount));
        if (toAdd && site + toAdd > best + 1000) { checks.push(`${p.node}: ${usd(toAdd)} held, because the site would then show ${usd(site + toAdd)} against the FEC's ${usd(best)}`); plan.length = 0; toAdd = 0; }
        else if (fecSite > best * 1.005 && !p.fec?.startsWith("C3")) // C3 numbers file electioneering communications, which this file leaves out
           checks.push(`${p.node}: the site shows ${usd(fecSite)} from FEC filings, more than the FEC's ${usd(best)}; look for a filing counted twice`);
        if (off && total && Math.abs(off.ie - total) > Math.max(1000, 0.01 * off.ie)) checks.push(`${p.node}: FEC lines add to ${usd(total)} but its summary says ${usd(off.ie)} (through ${off.through})`);
        if (best || site) table.push([p.node, p.focus, usd(total), off ? usd(off.ie) : "none", usd(stated), usd(site), p.focus === "general" ? "total only" : usd(toAdd), String(plan.length)]);

        for (const m of mine) if (!plan.some((x) => x.to === m.to_id)) checks.push(`${p.node}: this importer's ${usd(m.amount)} row for ${m.to_id} no longer matches a filing or is now covered by another row; review it`);
        if (dry) { added += plan.filter((x) => !mine.some((m) => m.to_id === x.to)).length; continue; }
        for (const x of plan) {
          if (stored.some((s) => s.removed && s.origin === ORIGIN && s.from_id === p.node && s.to_id === x.to && s.subtype === "independent expenditure")) continue;
          await ensure(x.to);
          const to = await canonicalId(x.to);
          const name = made.get(x.to)?.node.name ?? byId.get(x.to)?.name;
          const note = `${x.stance === "oppose" ? "Against" : x.stance === "support" ? "For" : "Naming"} ${name}: ${x.n} independent expenditure${x.n === 1 ? "" : "s"} in the ${cycle} cycle${x.amount < x.fec ? `, ${usd(x.fec)} in all; this row is the part not listed separately` : ""}.`;
          // One row per PAC, candidate, and side. A later filing changes its amount instead of adding a second row.
          const u = await pool.query(`UPDATE links SET amount=$4, date_start=$5, note=$6, source_url=$7 WHERE from_id=$1 AND to_id=$2 AND type='money' AND subtype='independent expenditure'
            AND origin='${ORIGIN}' AND stance IS NOT DISTINCT FROM $3 RETURNING id`, [p.node, to, x.stance, x.amount, x.date, note, x.url]);
          if (u.rowCount) { updated += u.rowCount; continue; }
          if (await insertLink({ from: p.node, to, type: "money", subtype: "independent expenditure", amount: x.amount, date_start: x.date, stance: x.stance, note, source_url: x.url }, ORIGIN)) added++;
        }
        await pool.query(`INSERT INTO pac_totals (node_id,cycle,committee_id,focus,focus_reason,focus_source,ie_support,ie_oppose,ie_total,candidates,through,source_url)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (node_id,cycle) DO UPDATE SET committee_id=EXCLUDED.committee_id, focus=EXCLUDED.focus, focus_reason=EXCLUDED.focus_reason,
          focus_source=EXCLUDED.focus_source, ie_support=EXCLUDED.ie_support, ie_oppose=EXCLUDED.ie_oppose, ie_total=EXCLUDED.ie_total, candidates=EXCLUDED.candidates, through=EXCLUDED.through,
          source_url=EXCLUDED.source_url, updated_at=now()`,
          [p.node, cycle, p.fec, p.focus, p.reason, p.source, p.fec ? sum(rows.filter((r) => r.stance === "support").map((r) => r.amount)) : null, p.fec ? sum(rows.filter((r) => r.stance === "oppose").map((r) => r.amount)) : null,
           p.fec ? stated : null, p.fec ? new Set(rows.map((r) => r.cand)).size : null, off?.through ?? null,
           p.fec ? `https://www.fec.gov/data/independent-expenditures/?data_type=processed&committee_id=${p.fec}&cycle=${cycle}` : p.source]);
      }
      const w = table[0].map((_, i) => Math.max(...table.map((r) => r[i].length)));
      console.log(table.map((r) => r.map((c, i) => (i < 2 ? c.padEnd(w[i]) : c.padStart(w[i]))).join("  ")).join("\n"));
      if (checks.length) console.log(`\nTo check:\n  ${checks.join("\n  ")}`);

      // ── Gifts from AI-focused and crypto PACs to candidates ──
      const pas = await lines(`pas2${yy}`, (p) => { const n = nodeOf.get(p[0]); return !!n && (focus.get(n)?.focus ?? "general") !== "general" && /^24[KZ]$/.test(p[5]) && !!p[16]; });
      if (pas) {
        const gifts: Gift[] = [];
        for (const p of pas) {
          const c = cands.get(p[16]), date = isoDay(p[13]);
          if (!c || !date || p[19] === "X") continue;
          gifts.push({ from: nodeOf.get(p[0])!, to: resolve(p[16], c.name, c.office, c.state, c.district), date, amount: Number(p[14]), subtype: "contribution", note: `FEC Schedule B: contribution to ${p[7]}.`, url: doc(p, 17) });
        }
        console.log("\nPAC gifts to candidates");
        if (!dry) for (const id of new Set(gifts.map((g) => g.to))) await ensure(id);
        await pairs(gifts, 60);
      }
    }

    // ── Transfers between committees on the map ──
    // Both sides report a transfer. The giver's report is used, or the recipient's where it accounts for more.
    const oth = await lines(`oth${yy}`, (p) => nodeOf.has(p[0]) && nodeOf.has(p[15]) && p[18] !== "X" && Math.abs(Number(p[14])) >= 1000 && !passThrough(p[19] ?? "", p[5]));
    if (oth) {
      const out: Gift[] = [], into: Gift[] = [];
      for (const p of oth) {
        const a = nodeOf.get(p[0])!, b = nodeOf.get(p[15])!, date = isoDay(p[13]); if (!date) continue;
        const g = { date, amount: Number(p[14]), subtype: "transfer", url: doc(p, 16) };
        if (/^2[4]/.test(p[5])) out.push({ ...g, from: a, to: b, note: `FEC Schedule B: transfer to ${p[7]}.` });
        else if (/^1[0-8]/.test(p[5])) into.push({ ...g, from: b, to: a, note: `FEC Schedule A: transfer from ${p[7]}.` });
      }
      const key = (g: Gift) => `${g.from}|${g.to}`, gave = group(out, key), got = group(into, key);
      const total = (g?: Gift[]) => sum((g ?? []).map((x) => x.amount));
      console.log("\nTransfers between committees");
      await pairs([...new Set([...gave.keys(), ...got.keys()])].flatMap((k) => (total(got.get(k)) > total(gave.get(k)) ? got.get(k)! : gave.get(k)!)), 60);
    }

    // ── Gifts from tracked donors ──
    if (!args.includes("--no-gifts")) {
      const people = donors.map((d) => { const w = d.name.toUpperCase().replace(/[.,']/g, "").split(/\s+/).filter((x) => !SUFFIX.test(x)); return { id: d.id, first: w[0], last: w.at(-1)! }; }).filter((d) => d.first !== d.last);
      const byLast = group(people, (d) => d.last);
      const donor = (name: string) => { const n = parseName(name), first = n.given[0]; if (!first || first.length < 2) return null;
        const hits = (byLast.get(n.last) ?? []).filter((d) => !OTHERS[d.id]?.includes(first)).filter((d) => first.startsWith(d.first) || d.first.startsWith(first)); return hits.length === 1 ? hits[0].id : null; };
      const indiv = await lines(`indiv${yy}`, (p) => Number(p[14]) >= 1000 && p[6] === "IND" && nodeOf.has(p[0]) && !passThrough(p[19] ?? "", p[5]) && !!donor(p[7]));
      if (indiv) {
        console.log("\nGifts from tracked donors");
        const word = (x: string) => { const w = x.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").trim().split(/\s+/)[0] ?? ""; return /^(NOT|NONE|N|NA|RETIRED|SELF|UNEMPLOYED|INFORMATION|)$/.test(w) ? "" : w; };
        const gifts = indiv.flatMap((p): Gift[] => { const date = isoDay(p[13]); return date ? [{ from: donor(p[7])!, to: nodeOf.get(p[0])!, date, amount: Number(p[14]), subtype: "contribution",
          note: `FEC Schedule A: ${p[7]}${p[19] ? `. Memo: ${p[19]}` : ""}.`, url: doc(p, 16), who: { city: p[8] && `${p[8]}, ${p[9]}`, employer: word(p[11]), text: `${p[7]}, ${p[8]}, ${p[9]}, ${p[11] || "no employer listed"}` } }] : []; });
        // A shared name isn't proof. A line counts as the donor's when its city or employer also appears on a line that matches a
        // gift already on the site for them. Any other line is held.
        const sure: Gift[] = [];
        for (const [id, ls] of group(gifts, (g) => g.from)) {
          const known = ls.filter((l) => stored.some((s) => s.from_id === id && s.to_id === l.to && s.date === l.date && Math.abs(s.amount - l.amount) <= 1));
          const cities = new Set(known.map((l) => l.who!.city).filter(Boolean)), employers = new Set(known.map((l) => l.who!.employer).filter(Boolean));
          for (const l of ls) if (known.includes(l) || cities.has(l.who!.city) || employers.has(l.who!.employer)) sure.push(l);
            else held.push(`${id} → ${l.to}: ${usd(l.amount)} on ${l.date} is from "${l.who!.text}", which matches no gift on the site for this person (${l.url})`);
        }
        await pairs(sure, 3);
      }
    }
    if (held.length) console.log(`\nHeld for review (not added):\n  ${held.join("\n  ")}`);
    if (byName.length) console.log(`\nMatched to a person on the map by name and state: ${byName.join("; ")}`);
    if (made.size) console.log(`\n${made.size} candidates not yet on the map: ${[...made.values()].map((m) => `${m.node.name} (${m.node.descriptor.replace(/^\d+ candidate, /, "")})`).join(", ")}`);
    if (rejections.length) console.log(`\n${rejections.length} rows refused: ${[...new Set(rejections.map((r) => r.reason))].slice(0, 8).join("; ")}`);
    console.log(`\nfec-bulk: ${added} rows ${dry ? "would be added" : "added"}${dry ? "" : `, ${updated} brought up to date`}`);
    if (!dry) await endRun(runId, true, added, JSON.stringify(seen));
  } catch (e) { if (!dry) await endRun(runId, false, added, String(e)); throw e; }
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { await run(process.argv.slice(2)); process.exit(0); }
