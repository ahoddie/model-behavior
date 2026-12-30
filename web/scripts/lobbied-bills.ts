// Connect federal lobbying reports to the bills they name (tables lobbied_bills and lobbying_bill_mentions,
// db/migrations/221). Bill numbers come from the report text stored in filings.description; titles and status come from
// GovInfo BILLSTATUS (no key). Bill numbers restart every Congress, so each number is checked against the bill's titles.
//   tsx scripts/lobbied-bills.ts                 dry run: reads only, prints counts
//   tsx scripts/lobbied-bills.ts --apply         write new mentions, and refresh open bills not checked for a week
//   --all           with --apply, work through every report again instead of only numbers not seen yet
//   --cache <dir>   keep GovInfo files here between runs
//   --out <file>    write every mention with its text to a JSON file, for checking by hand
import "./env.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "../src/lib/db.ts";
import { politeFetch, sleep } from "./lib/ingest.ts";
import { aiMatch } from "./lib/bills.ts";
import { congressOn, parseBillStatus, stageFor } from "./importers/bills-federal.ts";

const BULK = "https://www.govinfo.gov/bulkdata/BILLSTATUS";
const LABEL: Record<string, string> = { hr: "H.R.", s: "S.", hjres: "H.J.Res.", sjres: "S.J.Res." };
const URL_KIND: Record<string, string> = { hr: "house-bill", s: "senate-bill", hjres: "house-joint-resolution", sjres: "senate-joint-resolution" };
const STORED_TEXT = 1500; // the LDA importer keeps this many characters of a report's text

// ── Bill numbers in the text ──
// "H.R. 1", "HR1", "S.2296", "s. 2934", "H.J. Res. 140", "SJ Res 91". Not H.Res. or H.Con.Res. (not bills), not "U.S. 232",
// not "S.Amdt. 3505", not "Section 230", not "S-3 GROUP".
const BILL_RX = /(?<![A-Za-z0-9'’&]|\b[A-Z]\.\s?)(?:([HS])\.?\s?J\.?\s?Res\.?|(H)\.?\s?R\.?|(S)\.?)\s?(\d{1,5})(?![\d-]*[A-Za-z0-9%])(?!,\d{3})/gi;
const BILL_START = new RegExp(BILL_RX.source, "i");
export type Mention = { named: string; type: string; number: number; written: string; at: number; end: number };

/** The report's own words, without the "3rd Quarter - Report. Via FIRM." opening the importer adds. */
export function reportText(description: string): string {
  return description.replace(/^[\s\S]*?\.\s(?=Via |In-house\.)/, "").replace(/^(In-house\.|Via [^|]{2,90}?\.)\s+/, "");
}

export function billNumbers(text: string, cut: boolean): Mention[] {
  const out: Mention[] = [];
  const add = (type: string, n: string, written: string, at: number, end: number) => {
    if (cut && end >= text.length) return; // the stored text ends inside or right after this number, so digits may be missing
    if (Number(n) > 0 && !n.startsWith("0")) out.push({ named: `${type}${n}`, type, number: Number(n), written: written.replace(/\s+/g, " "), at, end });
  };
  for (const m of text.matchAll(BILL_RX)) {
    const type = m[1] ? `${m[1].toLowerCase()}jres` : m[2] ? "hr" : "s";
    const end = m.index + m[0].length;
    add(type, m[4], m[0], m.index, end);
    // "S.J.Res. 49 and 63"
    const more = type.endsWith("jres") && text.slice(end).match(/^\s*(?:and|&)\s*(\d{1,3})(?=\s*(?:[,;|.)]|$|and\b))/);
    if (more) add(type, more[1], `${m[0]}${more[0]}`, m.index, end + more[0].length);
  }
  return out;
}

// ── Matching the words around a number to a bill's titles ──
const STOP = new Set("a an the of and or for to in on by with from act bill s resolution other purposes provide amend title united states code fiscal year".split(" "));
const norm = (s: string) => ` ${s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f'’.]/g, "")
  .replace(/\bartificial intelligence\b/g, "ai").replace(/\bndaa\b/g, "national defense authorization act").replace(/\b(?:fy|fiscal year)\s?(?:20)?(\d{2})\b/g, "fiscal year 20$1")
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim()} `;
// "Chips" and "Chip", "Building" and "Build" count as the same word.
const stem = (w: string) => w.length > 5 ? w.replace(/(?:ing|s)$/, "") : w.length > 3 ? w.replace(/s$/, "") : w;
const words = (s: string) => [...new Set(s.trim().split(" ").filter((w) => w.length > 1 && !STOP.has(w) && !/^20[12]\d$/.test(w)).map(stem))];

export function titleFits(title: string, near: string): boolean {
  const t = norm(title), w = words(t);
  const years = [...t.matchAll(/fiscal year (20\d\d)/g)].map((m) => m[1]);
  if (years.length && / fiscal year 20\d\d /.test(near) && !years.some((y) => near.includes(` fiscal year ${y} `))) return false;
  // A title of one or two telling words ("PREVAIL Act") must appear as written; a longer one needs most of its words.
  const phrase = t.replace(/(?: for)? fiscal year 20\d\d /g, " ").replace(/ of 20\d\d /, " ").replace(/^ the /, " ");
  const stems = (s: string) => ` ${s.trim().split(" ").map(stem).join(" ")} `;
  if (w.length && stems(near).includes(stems(phrase))) return true;
  if (w.length < 3) return false;
  const have = new Set(near.trim().split(" ").map(stem));
  const need = w.length > 4 && !/^ (?:to|a bill|an act|a joint|making) /.test(t) ? 0.6 : 0.75;
  return w.filter((x) => have.has(x)).length / w.length >= need;
}

// ── Bill records ──
const OFFICIAL = /^(a bill|an act|a joint resolution|to|making) /i; // a formal title, not a name
type Bill = ReturnType<typeof parseBillStatus> & { id: string; whole: string[]; titles: string[]; dataUrl: string };
const unxml = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&").trim();
/** Every title on the record. whole leaves out titles that name only a part of the bill. */
export function allTitles(xml: string): { whole: string[]; titles: string[] } {
  const own = xml.replace(/<relatedBills>[\s\S]*?<\/relatedBills>/g, "").match(/<titles>([\s\S]*?)<\/titles>/)?.[1] ?? "";
  const items = [...own.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => ({
    type: m[1].match(/<titleType>([\s\S]*?)<\/titleType>/)?.[1] ?? "", title: unxml(m[1].match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "") })).filter((x) => x.title);
  return { whole: [...new Set(items.filter((x) => !/portion/i.test(x.type)).map((x) => x.title))], titles: [...new Set(items.flatMap((x) => [x.title, ...(x.title.match(/ and (National Defense Authorization Act.*)$/)?.slice(1) ?? [])]))] };
}

const opt = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const APPLY = process.argv.includes("--apply"), ALL = process.argv.includes("--all"), CACHE = opt("--cache"), OUT = opt("--out");
if (CACHE) mkdirSync(CACHE, { recursive: true });

const loaded = new Map<string, Promise<Bill | null>>();
let fetched = 0;
/** The bill, or null when GovInfo has no such number. Any other failure throws, so it is never read as "no such bill". */
function getBill(congress: number, type: string, number: number): Promise<Bill | null> {
  const id = `us-${congress}-${type}${number}`;
  if (!loaded.has(id)) loaded.set(id, (async () => {
    const file = `BILLSTATUS-${congress}${type}${number}.xml`, dataUrl = `${BULK}/${congress}/${type}/${file}`, kept = CACHE && join(CACHE, file);
    let xml: string;
    if (kept && existsSync(kept)) xml = readFileSync(kept, "utf8");
    else {
      const res = await politeFetch(dataUrl, { signal: AbortSignal.timeout(180_000) });
      if (!res.ok && res.status !== 404) throw new Error(`GovInfo ${res.status} for ${file}`);
      xml = res.ok ? await res.text() : "";
      if (res.ok && !/<billStatus>/.test(xml)) throw new Error(`GovInfo sent something other than a bill for ${file}`);
      if (kept) writeFileSync(kept, xml);
      if (++fetched % 100 === 0) console.log(`  ${fetched} bill records read`);
      await sleep(150);
    }
    if (!xml) return null;
    const p = parseBillStatus(xml), t = allTitles(xml);
    // The record leads with the formal title when a law dropped its name; readers know the bill by the name.
    const title = OFFICIAL.test(p.title) ? t.whole.find((x) => !OFFICIAL.test(x)) ?? p.title : p.title;
    return { ...p, title, id, whole: [...new Set([p.title, ...t.whole])], titles: [...new Set([p.title, ...t.titles])], dataUrl };
  })());
  return loaded.get(id)!;
}

// ── Relevance: plain rules, in order ──
// Broad bills with a documented AI provision that their title does not show.
const NAMED_VEHICLES: Record<string, string> = {
  "us-119-hr1": "budget reconciliation; the House text held a 10-year moratorium on state AI laws, which the Senate struck",
};
export function relevanceOf(b: Pick<Bill, "id" | "whole" | "subjects">, aiBills: Set<string>): { relevance: "ai" | "vehicle" | "other"; reason: string } {
  if (NAMED_VEHICLES[b.id]) return { relevance: "vehicle", reason: NAMED_VEHICLES[b.id] };
  // "To amend the National Defense Authorization Act for ..." is a bill about that law, not the yearly defense bill.
  const names = b.whole.filter((t) => !OFFICIAL.test(t));
  const yearly = names.map((t) => t.match(/(National Defense|Intelligence) Authorization Act/i)?.[1]).find(Boolean);
  if (yearly) return { relevance: "vehicle", reason: `yearly ${/intel/i.test(yearly) ? "intelligence" : "defense"} authorization` };
  if (aiBills.has(b.id)) return { relevance: "ai", reason: "in the bills table" };
  if (aiMatch("", b.subjects)) return { relevance: "ai", reason: "subject" };
  if (b.whole.some((t) => aiMatch(t))) return { relevance: "ai", reason: "title" };
  return { relevance: "other", reason: "no rule matched" };
}

// ── Which Congress ──
/** Last day of a filing period: "2026 Q3", "2020 H1". */
export function periodEnd(period: string): string | null {
  const m = period.match(/^(\d{4}) (Q[1-4]|H[12])$/);
  return m ? `${m[1]}-${({ Q1: "03-31", Q2: "06-30", Q3: "09-30", Q4: "12-31", H1: "06-30", H2: "12-31" } as Record<string, string>)[m[2]]}` : null;
}
type Match = "title" | "number" | "uncertain" | "unresolved";
export type Found = { bill: Bill | null; match: Match; note: string | null };

export async function resolveBill(text: string, spots: Mention[], period: string, filed: string | null, get = getBill): Promise<Found> {
  const { type, number } = spots[0];
  const end = periodEnd(period);
  if (!end) return { bill: null, match: "unresolved", note: `cannot read the period "${period}"` };
  const current = congressOn(new Date(`${end}T00:00:00Z`));
  // A report can name a bill introduced between the quarter's end and its filing, due 20 days later.
  const due = new Date(Date.parse(`${end}T00:00:00Z`) + 20 * 86_400_000).toISOString().slice(0, 10);
  const latest = filed && filed > end ? filed : due;
  const near = norm(spots.map((s) => text.slice(Math.max(0, s.at - 160), s.end + 240)).join(" | "));
  const stated = spots.map((s) => text.slice(s.end, s.end + 80).match(/^[^|;]*?\b(1[01]\d)(?:th|st|nd|rd)\s+Cong/i)?.[1]).find(Boolean);
  const tried = [...new Set([...(stated ? [Number(stated)] : []), current, current - 1])];
  const bills = new Map<number, Bill | null>();
  for (const c of tried) {
    const b = await get(c, type, number);
    bills.set(c, b);
    if (b && b.titles.some((t) => titleFits(t, near))) return { bill: b, match: "title", note: null };
  }
  if (stated && bills.get(Number(stated))) return { bill: bills.get(Number(stated))!, match: "number", note: "the report states the Congress" };
  const now = bills.get(current);
  if (now && (now.introduced ?? "") <= latest) {
    // Is there a title next to the number that simply isn't this bill's? "S. 5364 App Store Accountability Act", "REINS Act (HR 142)"
    const titled = spots.some((x) => {
      const after = text.slice(x.end, x.end + 130), next = after.search(BILL_START);
      return /^[\s,:;.\-–—"“]*(?:(?:the|re|on)\s+)?[A-Z][^|;)]{3,110}?\bAct\b/.test(next < 0 ? after : after.slice(0, next)) || /\bAct\b[^.;|()]{0,12}\(\s*$/.test(text.slice(Math.max(0, x.at - 30), x.at));
    });
    return titled ? { bill: now, match: "uncertain", note: "the words after the number match no title of this bill" } : { bill: now, match: "number", note: null };
  }
  const before = bills.get(current - 1);
  if (before) return { bill: before, match: "uncertain", note: `no such number in the ${current}th Congress by then; the ${current - 1}th has one` };
  return { bill: null, match: "unresolved", note: "no bill with this number had been introduced" };
}

type Row = { filing: number; node: string; period: string; url: string; named: string; written: string; found: Found; context: string };
const count = <T,>(xs: T[], key: (x: T) => string) => xs.reduce<Record<string, number>>((o, x) => { const k = key(x); o[k] = (o[k] ?? 0) + 1; return o; }, {});

async function main() {
  const db = await pool.connect();
  if (!APPLY) await db.query(`SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`);
  try {
    const have = (await db.query(`SELECT to_regclass('lobbying_bill_mentions') IS NOT NULL AS ok`)).rows[0].ok as boolean;
    if (APPLY && !have) throw new Error("run db/migrations/221_lobbied_bills.sql first");
    const seen = new Set<string>(have && !ALL ? (await db.query(`SELECT filing_id || '|' || named AS k FROM lobbying_bill_mentions`)).rows.map((r) => r.k) : []);
    const aiBills = new Set<string>((await db.query(`SELECT id FROM bills WHERE jurisdiction='us'`)).rows.map((r) => r.id));
    const filings = (await db.query(`SELECT id::int, node_id, period, filed_date::text AS filed, url, description FROM filings
      WHERE filing_type='LDA' AND description IS NOT NULL AND period IS NOT NULL ORDER BY id`)).rows;

    const rows: Row[] = [];
    let failed = 0;
    for (const f of filings) {
      const text = reportText(f.description);
      const groups = new Map<string, Mention[]>();
      for (const m of billNumbers(text, text.length >= STORED_TEXT - 1)) groups.set(m.named, [...(groups.get(m.named) ?? []), m]);
      for (const [named, spots] of groups) {
        if (seen.has(`${f.id}|${named}`)) continue;
        try {
          const found = await resolveBill(text, spots, f.period, f.filed);
          rows.push({ filing: f.id, node: f.node_id, period: f.period, url: f.url, named, written: spots[0].written, found,
            context: text.slice(Math.max(0, spots[0].at - 60), spots[0].end + 120) });
        } catch (e) { failed++; console.warn(`skipped ${named} in filing ${f.id}: ${(e as Error).message}`); }
      }
    }

    const bills = new Map(rows.filter((r) => r.found.bill).map((r) => [r.found.bill!.id, r.found.bill!]));
    const rel = new Map([...bills].map(([id, b]) => [id, relevanceOf(b, aiBills)]));
    const shown = rows.filter((r) => ["title", "number"].includes(r.found.match) && rel.get(r.found.bill!.id)!.relevance !== "other");
    const tally = (rs: Row[]) => ({ mentions: rs.length, reports: new Set(rs.map((r) => r.filing)).size, bills: new Set(rs.map((r) => r.found.bill?.id).filter(Boolean)).size,
      organizations: new Set(rs.map((r) => r.node)).size, pairs: new Set(rs.filter((r) => r.found.bill).map((r) => `${r.node}|${r.found.bill!.id}`)).size, match: count(rs, (r) => r.found.match) });
    console.log(JSON.stringify({ reportsRead: filings.length, failed, all: tally(rows), since2025: tally(rows.filter((r) => r.period >= "2025")), shown: tally(shown),
      shownSince2025: tally(shown.filter((r) => r.period >= "2025")), billsByRelevance: count([...rel.values()], (r) => r.relevance) }, null, 2));
    if (OUT) writeFileSync(OUT, JSON.stringify(rows.map(({ found, ...r }) => ({ ...r, bill: found.bill?.id ?? null, title: found.bill?.title ?? null,
      introduced: found.bill?.introduced ?? null, match: found.match, note: found.note, ...(found.bill ? rel.get(found.bill.id) : {}) })), null, 1));
    if (!APPLY) { console.log("Dry run: nothing written."); return; }

    // Open bills whose record is a week old are read again, so their stage stays current.
    const today = congressOn();
    const stale = (await db.query(`SELECT congress, bill_type, number FROM lobbied_bills WHERE checked_at < now() - interval '7 days' AND stage NOT IN ('enacted','vetoed','failed')`)).rows;
    for (const s of stale) {
      try { const b = await getBill(s.congress, s.bill_type, s.number); if (b) { bills.set(b.id, b); rel.set(b.id, relevanceOf(b, aiBills)); } }
      catch (e) { console.warn(`not refreshed: ${(e as Error).message}`); }
    }
    await db.query("BEGIN");
    for (const b of bills.values()) {
      const s = stageFor(b.actions, b.hasLaw, b.congress < today), r = rel.get(b.id)!;
      await db.query(`INSERT INTO lobbied_bills (id, congress, bill_type, number, identifier, title, introduced_date, stage, stage_date, status_text, status_date, source_url, data_url, relevance, relevance_reason)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title, introduced_date=EXCLUDED.introduced_date, stage=EXCLUDED.stage, stage_date=EXCLUDED.stage_date, status_text=EXCLUDED.status_text,
          status_date=EXCLUDED.status_date, source_url=EXCLUDED.source_url, data_url=EXCLUDED.data_url, relevance=EXCLUDED.relevance, relevance_reason=EXCLUDED.relevance_reason, checked_at=now()`,
        [b.id, b.congress, b.type, Number(b.number), `${LABEL[b.type]} ${b.number}`, b.title, b.introduced, s.stage, s.date, b.latest.text, b.latest.date,
         b.url ?? `https://www.congress.gov/bill/${b.congress}th-congress/${URL_KIND[b.type]}/${b.number}`, b.dataUrl, r.relevance, r.reason]);
    }
    if (ALL && !failed) await db.query(`DELETE FROM lobbying_bill_mentions`);
    for (let i = 0; i < rows.length; i += 500) await db.query(`INSERT INTO lobbying_bill_mentions (filing_id, node_id, named, as_written, bill_id, match, note)
      SELECT filing_id, node_id, named, as_written, bill_id, match, note FROM jsonb_to_recordset($1::jsonb) AS t(filing_id bigint, node_id text, named text, as_written text, bill_id text, match text, note text)
      ON CONFLICT (filing_id, named) DO UPDATE SET node_id=EXCLUDED.node_id, as_written=EXCLUDED.as_written, bill_id=EXCLUDED.bill_id, match=EXCLUDED.match, note=EXCLUDED.note`,
      [JSON.stringify(rows.slice(i, i + 500).map((r) => ({ filing_id: r.filing, node_id: r.node, named: r.named, as_written: r.written, bill_id: r.found.bill?.id ?? null, match: r.found.match, note: r.found.note })))]);
    // A report moved to another profile (merged duplicates) takes its mentions along; a bill since added to the AI list counts as one.
    await db.query(`UPDATE lobbying_bill_mentions m SET node_id=f.node_id FROM filings f WHERE f.id=m.filing_id AND f.node_id <> m.node_id`);
    await db.query(`UPDATE lobbied_bills l SET relevance='ai', relevance_reason='in the bills table' FROM bills b WHERE b.id=l.id AND l.relevance='other'`);
    await db.query("COMMIT");
    console.log(`Wrote ${rows.length} mentions and ${bills.size} bills.`);
  } catch (e) { if (APPLY) await db.query("ROLLBACK").catch(() => {}); throw e; } finally { db.release(); }
}
if (import.meta.url === `file://${process.argv[1]}`) { await main(); await pool.end(); }
