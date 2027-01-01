// Who took a side on each state AI bill, from the states that publish it. Official records, no key.
//  CO: data.colorado.gov "Professional Lobbyist Bills" (sche-yqzf): every client's position on every bill, by month.
//  IA: legis.iowa.gov lobbyist declarations: for, against, or undecided, by bill.
//  NE: nebraskalegislature.gov lobbyist positions by bill. Its robots.txt asks for 3 seconds between requests.
//  TX: capitol.texas.gov witness lists: for, against, or on. Only the organization is kept, never the witness.
//  NY: data.ny.gov client semi-annual reports (qym9-xzj6): who lobbied on a bill, without which side.
// Every AI bill in the bills table from these states is looked up. Rows go to bill_positions. A group on the site that is
// for or against a bill on the map also gets a position link.
//   --dry-run prints and saves nothing. --states=co,ia reads only those.
import "../env.ts";
import { pool, q } from "../../src/lib/db.ts";
import { latest, type Filed as Position } from "../../src/lib/bill-sides.ts";
import { insertLink, startRun, endRun, politeFetch, sleep } from "../lib/ingest.ts";
import { sameFiler, tokens } from "../lib/names.ts";

type Bill = { id: string; identifier: string; session: string; node_id: string | null };
export type Row = { bill: Bill; org: string; position: Position; filed: string; first: string | null; last: string | null; url: string; source: string };
const DRY = process.argv.includes("--dry-run");
const ONLY = process.argv.find((a) => a.startsWith("--states="))?.slice(9).split(",");

const WORDS: Record<string, Position> = { support: "support", supporting: "support", for: "support", oppose: "oppose", opposing: "oppose", against: "oppose",
  amend: "amend", amending: "amend", neutral: "neutral", undecided: "neutral", on: "neutral", monitor: "monitor", monitoring: "monitor" };
export const positionOf = (word: string): Position | null => WORDS[word.trim().toLowerCase()] ?? null;
const iso = (s: string) => { const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; };
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&rsquo;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const cells = (tr: string) => [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => text(m[1]));
async function page(url: string, ms = 60_000, charset = "utf-8"): Promise<string | null> {
  const get = () => politeFetch(url, { signal: AbortSignal.timeout(ms) });
  let r = await get();
  if (r.status >= 500) { await sleep(5000); r = await get(); } // a slow page (599) often answers the second time
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url.slice(0, 120)}`);
  return new TextDecoder(charset).decode(await r.arrayBuffer());
}

// One page that doesn't answer costs that bill, not the state. The rest are read, and the bill is tried again next time.
let unread: string[] = [];
async function each(bills: Bill[], read: (b: Bill) => Promise<void>) {
  for (const b of bills) try { await read(b); } catch (e) {
    unread.push(b.identifier); console.warn(`${b.identifier}: ${(e as Error).message}`);
    if (unread.length > Math.max(3, bills.length / 4)) throw e;
  }
}

/** "SB25-0318" and "SB25-318" are one bill; special-session bills keep their letter. */
export const coKey = (s: string) => { const m = s.toUpperCase().match(/^([SH]B)(\d\d)([A-Z]?)-0*(\d+)$/); return m ? `${m[1]}${m[2]}${m[3]}-${m[4].padStart(3, "0")}` : null; };
/** "Opposing 04/12/2024 to 05/01/2024, Amending 05/01/2024 to 06/30/2024" */
export const coPositions = (s: string) => [...s.matchAll(/([A-Za-z]+) (\d\d\/\d\d\/\d{4}) to (\d\d\/\d\d\/\d{4})/g)].map((m) => ({ filed: m[1], first: iso(m[2]), last: iso(m[3]) }));
async function colorado(bills: Bill[]): Promise<Row[]> {
  const byKey = new Map(bills.flatMap((b) => { const k = coKey(b.identifier); return k ? [[k, b] as const] : []; }));
  const base = "https://data.colorado.gov/resource/sche-yqzf.json", out: Row[] = [], keys = [...byKey.keys()];
  for (let i = 0; i < keys.length; i += 10) for (let offset = 0; ; offset += 50_000) {
    const rows = JSON.parse((await page(`${base}?${new URLSearchParams({ $select: "distinct billnumber,clientname,position", $order: "billnumber,clientname,position",
      $where: `billnumber in(${keys.slice(i, i + 10).map((k) => `'${k}'`).join(",")})`, $limit: "50000", $offset: String(offset) })}`, 180_000))!) as any[];
    for (const r of rows) for (const p of coPositions(r.position ?? "")) {
      const position = positionOf(p.filed), bill = byKey.get(r.billnumber);
      if (position && bill && r.clientname) out.push({ bill, org: r.clientname, position, filed: p.filed, first: p.first, last: p.last, source: "co-lobbyist-positions",
        url: `${base}?${new URLSearchParams({ billnumber: r.billnumber, clientname: r.clientname })}` });
    }
    if (rows.length < 50_000) break;
  }
  return out;
}

export function parseIowa(html: string, no: string) {
  const table = html.slice(html.indexOf('id="declarationsTable"'));
  return [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => cells(m[1])).filter((c) => c.some((x) => x.replace(/\s/g, "") === no))
    .flatMap((c) => { const d = c.findIndex((x) => positionOf(x)); return d < 0 || !c[d + 1] ? [] : [{ filed: c[d], org: c[d + 1], date: iso(c[d + 2] ?? "") }]; });
}
async function iowa(bills: Bill[]): Promise<Row[]> {
  const out: Row[] = [];
  await each(bills, async (bill) => {
    const no = bill.identifier.replace(/\s/g, ""), year = Number(bill.session.slice(0, 4));
    if (!/^(HF|SF|HSB|SSB|HJR|SJR)\d+$/.test(no)) return;
    const url = `https://www.legis.iowa.gov/lobbyist/reports/declarations?ga=${91 + Math.floor((year - 2025) / 2)}&ba=${no}`;
    for (const r of parseIowa((await page(url)) ?? "", no)) out.push({ bill, org: r.org, position: positionOf(r.filed)!, filed: r.filed, first: r.date, last: r.date, url, source: "ia-lobbyist-declarations" });
    await sleep(1000);
  });
  return out;
}

// The table cuts a long name short ("Computer & Communications Industry ..."). cut is then the id of the group's own page,
// which has the whole name.
export const parseNebraska = (html: string) => [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => ({ c: cells(m[1]), id: m[1].match(/link=view_principal&(?:amp;)?id=(\d+)/)?.[1] }))
  .filter(({ c }) => c.length === 4 && positionOf(c[2])).map(({ c, id }) => ({ org: c[1], filed: c[2], ...(c[1].endsWith("...") && id ? { cut: id } : {}) }));
export const nebraskaName = (html: string) => text(html.match(/id="PrincipalName">([\s\S]*?)<\/span>/)?.[1] ?? "") || null;
async function nebraska(bills: Bill[]): Promise<Row[]> {
  const out: Row[] = [], full = new Map<string, string>();
  const whole = async (r: { org: string; cut?: string }) => {
    if (!r.cut) return r.org;
    if (!full.has(r.cut)) {
      const name = nebraskaName((await page(`https://nebraskalegislature.gov/lobbyist/view.php?link=view_principal&id=${r.cut}`)) ?? "");
      if (!name) throw new Error(`no full name for "${r.org}"`);
      full.set(r.cut, name);
      await sleep(3000);
    }
    return full.get(r.cut)!;
  };
  await each(bills, async (bill) => {
    const m = bill.identifier.match(/^(LB|LR)\s*(\d+)$/), year = Number(bill.session.slice(0, 4));
    if (!m) return;
    const url = `https://nebraskalegislature.gov/lobbyist/view.php?link=view_bill_search&Legislature=${109 + Math.floor((year - 2025) / 2)}&Prefix=${m[1]}&Number=${m[2]}&Suffix=&submit=Search`;
    let before = "";
    for (let p = 1; p <= 40; p++) {
      const rows = parseNebraska((await page(`${url}&page=${p}`)) ?? "");
      await sleep(3000);
      const now = JSON.stringify(rows);
      if (!rows.length || now === before) break; // past the last page the site repeats it or shows none
      before = now;
      for (const r of rows) out.push({ bill, org: await whole(r), position: positionOf(r.filed)!, filed: r.filed, first: null, last: null, url, source: "ne-lobbyist-positions" });
    }
  });
  return out;
}

/** Organizations on a Texas witness list. Witnesses' names, and people speaking only for themselves, are left out. */
export function parseTexas(html: string) {
  const lines = html.replace(/<[^>]+>/g, "\n").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;/g, "'").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const out: { org: string; filed: string }[] = [];
  let side = "";
  for (const l of lines) {
    const head = l.match(/^(For|Against|On)\s*:?$/); if (head) { side = head[1]; continue; }
    if (l === ":") continue;
    const m = side && l.match(/^[^()]+,[^()]+\((.+)\)(?:,.*)?$/);
    if (m) for (const org of m[1].split(/;/).map((x) => x.replace(/^(also )?(providing written testimony|self and)\s*/i, "").trim())) if (org && !/^(self|myself|himself|herself|themselves)\b/i.test(org)) out.push({ org, filed: side });
  }
  return out;
}
const hearing = (html: string) => { const m = text(html).match(/\b(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2}), (\d{4})/); return m ? new Date(`${m[0]} UTC`).toISOString().slice(0, 10) : null; };
async function texas(bills: Bill[]): Promise<Row[]> {
  const out: Row[] = [];
  await each(bills, async (bill) => {
    const m = bill.identifier.match(/^([HS]B)\s*(\d+)$/), s = bill.session.match(/^(\d{4})(?:-special-(\d))?/);
    if (!m || !s) return;
    const session = `${89 + Math.floor((Number(s[1]) - 2025) / 2)}${s[2] ?? "R"}`;
    for (const chamber of ["H", "S"]) {
      const url = `https://capitol.texas.gov/tlodocs/${session}/witlistbill/html/${m[1]}${m[2].padStart(5, "0")}${chamber}.htm`;
      const html = await page(url, 60_000, "windows-1252"); // what these pages are saved in; read as UTF-8, spaces and quotes break
      await sleep(700);
      if (!html || !/WITNESS LIST/i.test(html)) continue; // no hearing, so no list
      const date = hearing(html);
      for (const r of parseTexas(html)) out.push({ bill, org: r.org, position: positionOf(r.filed)!, filed: r.filed, first: date, last: date, url, source: "tx-witness-lists" });
    }
  });
  return out;
}

// New York's budget bills run to hundreds of pages on every subject, so lobbying on one says nothing about AI.
export const nyBudget = (identifier: string) => /^(?:[SA]\s?300\d|S\s?900\d|A\s?1000\d)$/.test(identifier.trim());
async function newYork(bills: Bill[]): Promise<Row[]> {
  const base = "https://data.ny.gov/resource/qym9-xzj6.json", out: Row[] = [];
  const bySession = new Map<number, Map<string, Bill>>();
  for (const b of bills) {
    if (nyBudget(b.identifier)) continue;
    const y = Number(b.session.slice(0, 4)), start = y % 2 ? y : y - 1;
    const m = bySession.get(start) ?? new Map<string, Bill>(); bySession.set(start, m);
    // "S 6953" is asked for as S6953 and its amended prints, S6953-A to S6953-C and S6953A to S6953C.
    for (const [, c, n] of b.identifier.matchAll(/\b([SA])\s?0*(\d+)/g)) for (const x of ["", "-A", "-B", "-C", "A", "B", "C"]) m.set(`${c}${n}${x}`, b);
  }
  for (const [start, m] of bySession) {
    const nos = [...m.keys()];
    for (let i = 0; i < nos.length; i += 200) for (let offset = 0; ; offset += 50_000) {
      const res = await politeFetch(`${base}?${new URLSearchParams({ $select: "distinct contractual_client_name,reporting_year,reporting_period,focus_identifying_number", $order: "contractual_client_name,reporting_year,reporting_period,focus_identifying_number",
        $where: `reporting_year in('${start}','${start + 1}') AND focus_identifying_number in(${nos.slice(i, i + 200).map((n) => `'${n}'`).join(",")})`, $limit: "50000", $offset: String(offset) })}`, { signal: AbortSignal.timeout(280_000) });
      if (!res.ok) throw new Error(`New York: HTTP ${res.status}`);
      const rows = (await res.json()) as any[];
      for (const r of rows) {
        const first = /^jan/i.test(r.reporting_period);
        if (r.contractual_client_name) out.push({ bill: m.get(r.focus_identifying_number)!, org: r.contractual_client_name, position: "lobbied", filed: "Lobbied on", source: "ny-client-semiannual",
          first: `${r.reporting_year}-${first ? "01-01" : "07-01"}`, last: `${r.reporting_year}-${first ? "06-30" : "12-31"}`,
          url: `${base}?${new URLSearchParams({ contractual_client_name: r.contractual_client_name, reporting_year: r.reporting_year, focus_identifying_number: r.focus_identifying_number })}` });
      }
      if (rows.length < 50_000) break;
    }
  }
  return out;
}

/** One row per bill, organization, and position, spanning the dates on record and linking to the latest. */
export function fold(rows: Row[]) {
  const out = new Map<string, Row & { key: string }>();
  for (const r0 of rows) {
    const r = { ...r0, org: r0.org.replace(/\s+/g, " ").trim() };
    const key = tokens(r.org).join(" "); if (!key) continue;
    const k = `${r.bill.id}|${key}|${r.position}`, o = out.get(k);
    if (!o) { out.set(k, { ...r, key }); continue; }
    if (r.first && (!o.first || r.first < o.first)) o.first = r.first;
    if (r.last && (!o.last || r.last > o.last)) { o.last = r.last; o.url = r.url; o.org = r.org; }
  }
  return [...out.values()];
}

/**
 * The side a group ended on: its latest position on record, across every name it files under. Null when that is not for or
 * against, and when the record shows two at once: Colorado lists each lobbyist's position, and Nebraska gives no dates.
 */
export function side(rows: { position: Position; last: string | null }[]): "support" | "oppose" | null {
  const now = latest(rows);
  return now.length === 1 && (now[0] === "support" || now[0] === "oppose") ? now[0] : null;
}

// Company names some tracked groups file under that their name here doesn't contain.
const FILES_AS: Record<string, string[]> = { google: ["Google Client Services LLC"], encode: ["Encode AI Corporation"] };
/** The names to look for, with and without a part in brackets: "... Association (CCIA)" is filed both ways. */
export const namesFor = (a: { id: string; name: string; external_ids?: any }) => [a.name, a.external_ids?.ny_lobby_name, a.external_ids?.calaccess_name, FILES_AS[a.id]].flat().filter(Boolean)
  .flatMap((n) => [String(n).replace(/\s*\(.*?\)/g, ""), String(n)]).map(tokens).filter((t) => t.length);

const STATES = { co: colorado, ia: iowa, ne: nebraska, tx: texas, ny: newYork };
export async function run() {
  const runId = DRY ? null : await startRun("state-positions");
  const notes: string[] = [], failures: string[] = [];
  let added = 0;
  try {
    const actors = (await q<{ id: string; name: string; external_ids: any }>(`SELECT id,name,external_ids FROM nodes WHERE type IN ('lab','investor','funder','think_tank','nonprofit') ORDER BY id`))
      .map((a) => ({ id: a.id, names: namesFor(a) }));
    // One state being down does not keep the others from being read.
    for (const [st, read] of Object.entries(STATES)) {
      if (ONLY && !ONLY.includes(st)) continue;
      try {
        const bills = await q<Bill>(`SELECT id, identifier, session, node_id FROM bills WHERE jurisdiction=$1 ORDER BY id`, [st]);
        unread = [];
        const rows = fold(await read(bills));
        if (!rows.length) throw new Error(`${bills.length} bills looked up and no positions found; the page may have changed`);
        let fresh = 0;
        const groups = new Map<string, (typeof rows)[number][]>(); // a tracked group's rows on one bill
        for (const r of rows) {
          const node = actors.find((a) => a.names.some((n) => sameFiler(n, r.key.split(" "))))?.id ?? null;
          if (node) { const k = `${node}|${r.bill.id}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
          if (DRY) { if (node || process.argv.includes("--all")) console.log([r.bill.identifier, node ?? "-", r.org, r.position, r.first ?? "", r.last ?? ""].join(" | ")); continue; }
          const res = await pool.query(`INSERT INTO bill_positions (bill_id,org_key,org_name,node_id,position,as_filed,first_date,last_date,source,source_url) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            ON CONFLICT (bill_id,org_key,position) DO UPDATE SET org_name=EXCLUDED.org_name, node_id=EXCLUDED.node_id, first_date=EXCLUDED.first_date, last_date=EXCLUDED.last_date, source_url=EXCLUDED.source_url, updated_at=now()
            RETURNING (xmax=0) AS inserted`, [r.bill.id, r.key, r.org, node, r.position, r.filed, r.first, r.last, r.source, r.url]);
          if (res.rows[0].inserted) fresh++;
        }
        let links = 0, changed = 0;
        for (const [k, rs] of groups) {
          const node = k.split("|")[0], to = rs[0].bill.node_id, s = side(rs);
          if (!to) continue;
          const r = s && rs.filter((x) => x.position === s).sort((x, y) => (y.last ?? "").localeCompare(x.last ?? ""))[0];
          if (DRY) { console.log(`LINK ${node} -> ${to}: ${s ?? "none"} (${rs.map((x) => `${x.position} to ${x.last ?? "undated"}`).join(", ")})`); if (r) links++; continue; }
          // A group that has since changed sides loses the link this importer made for the old one.
          changed += (await pool.query(`DELETE FROM links WHERE origin='importer:state-positions' AND from_id=$1 AND to_id=$2 AND type='position' AND stance IS DISTINCT FROM $3`, [node, to, s])).rowCount ?? 0;
          if (r && await insertLink({ from: node, to, type: "position", subtype: s, stance: s, date_start: r.first, note: `Listed as "${r.filed}" on ${r.bill.identifier} in the state's own record.`, source_url: r.url }, "importer:state-positions")) links++;
        }
        added += fresh;
        notes.push(`${st}: ${rows.length} positions from ${new Set(rows.map((r) => r.key)).size} groups on ${new Set(rows.map((r) => r.bill.id)).size} of ${bills.length} bills, ${fresh} new; ${links} position links${changed ? `, ${changed} dropped after a change of side` : ""}${unread.length ? `; not read this time: ${unread.join(", ")}` : ""}`);
      } catch (e) { failures.push(`${st}: ${(e as Error).message}`); }
      console.log(notes.at(-1) ?? "", failures.at(-1) ?? "");
    }
    if (runId) await endRun(runId, !failures.length, added, [...failures, ...notes].join("; "));
  } catch (e) { if (runId) await endRun(runId, false, added, String(e)); throw e; }
  if (failures.length) throw new Error(failures.join("; "));
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("state positions added", await run()); process.exit(0); }
