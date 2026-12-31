// State AI bills, keyless, from NCSL's public Artificial Intelligence Legislation Database (ncsl.org; records supplied
// to NCSL by LexisNexis State Net). It lists every state bill NCSL staff count as AI legislation since 2025, each with
// its title, status, last action date, author, and dated action history. We keep those plain record fields only, not
// NCSL's summaries or topic tags. One search per state and year, a few seconds apart.
//
// California's bills come from LegInfo, so here NCSL's California list only widens which LegInfo bills count as AI
// (bill_scan source 'ncsl-ca'). bills-openstates refreshes these same rows when its copy is newer.
import "../env.ts";
import { createHash } from "node:crypto";
import { pool } from "../../src/lib/db.ts";
import { startRun, endRun, politeFetch, sleep } from "../lib/ingest.ts";
import { billKey, bestMatch, yearsOf, type BillFace } from "../lib/same-bill.ts";
import { upsertBill, saveHistory, linkCuratedBills, actionKind, type Stage, type BillAction } from "../lib/bills.ts";

const URL_DB = "https://www.ncsl.org/financial-services/artificial-intelligence-legislation-database";
const GAP_MS = 5000;
const P = "dnn$ctr34167$StateNetDB$";

// How each legislature writes its bill numbers, from State Net's one-letter chamber codes.
function identifierFor(st: string, type: string, num: string, year: string, code: string): string | null {
  if (/R/.test(type)) return null; // resolutions are left out, as for Congress and California
  const n = String(Number(num));
  if (st === "co") return `${type === "H" ? "HB" : "SB"}${year.slice(2)}${code !== "000" ? "B" : ""}-${num.padStart(code !== "000" ? 3 : 4, "0")}`;
  if (st === "ne") return `LB ${n}`;
  if (["ny", "nj", "ma", "vt"].includes(st)) return `${type} ${n}`;
  if (["mn", "ia"].includes(st)) return `${type === "H" ? "HF" : type === "S" ? "SF" : type} ${n}`;
  if (["nv", "wi"].includes(st) && type === "A") return `AB ${n}`;
  return `${type === "H" ? "HB" : type === "S" ? "SB" : type === "A" ? "AB" : type} ${n}`;
}

const mdy = (s: string) => { const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; };
const clean = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const chamberOf = (t: string): BillAction["chamber"] =>
  /GOVERNOR/.test(t) ? "executive" : /\bSENATE\b/.test(t) ? "upper" : /\b(HOUSE|ASSEMBLY)\b/.test(t) ? "lower" : /LEGISLATURE/.test(t) ? "joint" : null;

export type NcslBill = { sid: string; st: string; year: string; code: string; type: string; num: string; title: string; status: string;
  lastAction: string | null; author: string | null; history: { date: string; text: string }[]; link: string };

export function parseResults(html: string): NcslBill[] {
  const parts = html.split(/<a href='(?=https?:\/\/custom\.statenet\.com\/public\/resources\.cgi\?id=ID:bill:)/).slice(1);
  const out: NcslBill[] = [];
  for (const p of parts) {
    const link = p.slice(0, p.indexOf("'"));
    const sid = link.match(/ID:bill:([A-Z0-9]+)/)?.[1] ?? "";
    const m = sid.match(/^([A-Z]{2})(\d{4})(\d{3})([A-Z]+)(\d+)$/);
    if (!m) continue;
    const field = (label: string) => p.match(new RegExp(`<b>${label}:\\s*</b>([\\s\\S]*?)<br`))?.[1];
    const hist = p.match(/class="historyList"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
    out.push({
      sid, st: m[1].toLowerCase(), year: m[2], code: m[3], type: m[4], num: m[5], link: link.replace(/&amp;/g, "&"),
      title: clean(p.match(/<div style="font-weight: bold;">([\s\S]*?)<\/div>/)?.[1] ?? ""),
      status: clean(field("Status") ?? ""), lastAction: mdy(field("Date of Last Action") ?? ""), author: clean(field("Author") ?? "") || null,
      history: hist.split(/<br\s*\/?>/).map((l) => clean(l)).map((l) => ({ date: mdy(l.slice(0, 10)) ?? "", text: l.replace(/^\d{1,2}\/\d{1,2}\/\d{4}\s*-\s*/, "") }))
        .filter((h) => h.date && h.text),
    });
  }
  return out;
}

/** Stage from NCSL's status line, and for pending bills from which chambers the history says passed it. */
export function stageFor(b: NcslBill): { stage: Stage; date: string | null } {
  const s = b.status.toLowerCase();
  const last = (rx: RegExp) => b.history.filter((h) => rx.test(h.text)).at(-1)?.date ?? null;
  if (s.startsWith("enacted")) return { stage: "enacted", date: last(/signed by governor|enacted|became law|chapter|act no|public act|approved by governor/i) ?? b.lastAction };
  if (s.startsWith("vetoed") || s.startsWith("override pending")) return { stage: "vetoed", date: last(/veto/i) ?? b.lastAction };
  if (s.startsWith("to governor")) return { stage: "passed_legislature", date: last(/to governor|enrolled/i) ?? b.lastAction };
  if (s.startsWith("failed")) return { stage: "failed", date: b.lastAction };
  // In conference: each chamber passed its own version, so the legislature has not passed one bill (ma-h5576-2026).
  if (/conference/.test(s)) return { stage: "passed_one_chamber", date: last(/\bPassed (SENATE|HOUSE|ASSEMBLY|LEGISLATURE)\b/i) ?? b.lastAction };
  const passed = new Set(b.history.filter((h) => /\bPassed (SENATE|HOUSE|ASSEMBLY|LEGISLATURE)\b/i.test(h.text)).map((h) => h.text.match(/Passed (\w+)/i)![1].toUpperCase()));
  if (passed.size >= 2 || (b.st === "ne" && passed.size >= 1)) return { stage: "passed_legislature", date: last(/\bPassed (SENATE|HOUSE|ASSEMBLY|LEGISLATURE)\b/i) };
  if (passed.size === 1) return { stage: "passed_one_chamber", date: last(/\bPassed (SENATE|HOUSE|ASSEMBLY|LEGISLATURE)\b/i) };
  const ref = b.history.find((h) => /committee|referred/i.test(h.text));
  if (ref || /committee/i.test(s)) return { stage: "in_committee", date: ref?.date ?? null };
  return { stage: "introduced", date: b.history[0]?.date ?? null };
}

// Some visits, mostly from GitHub's servers, get "Security verification required" (HTTP 403) in place of the page. That is
// NCSL turning an automated reader away, so the run stops at the first one and asks again the next night. It is not
// retried or worked around; bills-openstates keeps the same bills current from a source that is open to programs.
class Refused extends Error { constructor() { super("NCSL turned this visit away (HTTP 403)"); } }

async function search(st: string, year: string): Promise<string> {
  const r0 = await politeFetch(URL_DB, { signal: AbortSignal.timeout(90_000) });
  const cookie = (r0.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const page = await r0.text();
  if (r0.status === 403) throw new Refused();
  const idx = page.match(new RegExp(`name="${P.replace(/\$/g, "\\$")}ckBxStates\\$(\\d+)" value="${st.toUpperCase()}"`))?.[1];
  if (idx === undefined) throw new Error(`no state box for ${st} (HTTP ${r0.status}, ${page.length} characters, "${clean(page.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "no title").slice(0, 80)}")`);
  const f = new URLSearchParams();
  for (const m of page.matchAll(/name="(__[A-Z]+)"[^>]*value="([^"]*)"/g)) f.set(m[1], m[2]);
  f.set(`${P}ckBxStates$${idx}`, st.toUpperCase());
  f.set(`${P}ddlYear`, year); f.set(`${P}ddlStatus`, "NA");
  for (const k of ["txtKeyword", "txtBillNumber", "txtAuthor"]) f.set(P + k, "");
  f.set(`${P}btnSearch`, "Search");
  await sleep(1500);
  const r = await politeFetch(URL_DB, { method: "POST", body: f, signal: AbortSignal.timeout(180_000),
    headers: { cookie, "Content-Type": "application/x-www-form-urlencoded" } });
  if (r.status === 403) throw new Refused();
  if (!r.ok) throw new Error(`NCSL ${st} ${year}: HTTP ${r.status}`);
  return r.text();
}

export async function run(opts: { states?: string[]; years?: string[] } = {}) {
  const runId = await startRun("bills-ncsl");
  const now = new Date().getUTCFullYear();
  const years = opts.years ?? [String(now - 1), String(now)].filter((y) => Number(y) >= 2025);
  const states = opts.states ?? (await pool.query(`SELECT code FROM jurisdictions WHERE level='state' ORDER BY sort`)).rows.map((r: any) => r.code);
  let kept = 0, added = 0, missed = 0;
  const failures: string[] = [], unread: string[] = [];
  let same = 0, refused = false;
  try {
    const byId = new Map<string, NcslBill & { years: Set<string> }>();
    states: for (const st of states) for (const year of years) {
      let html: string;
      try { html = await search(st, year); missed = 0; } catch (e) {
        if (e instanceof Refused) { refused = true; failures.push(e.message); break states; }
        failures.push(`${st} ${year}: ${(e as Error).message}`);
        // The page itself is down or changed: stop asking after five in a row instead of trying every state.
        if (++missed >= 5) { failures.push("stopped after five misses in a row"); break states; }
        await sleep(GAP_MS); continue;
      }
      const found = parseResults(html);
      // Bills on the page that the reader above cannot make out mean NCSL changed how it writes them. In December 2026 its
      // 2026 links went from http to https, and every 2026 bill was dropped for a month on nights that looked fine.
      const listed = new Set(html.match(/ID:bill:[A-Z0-9]+/g) ?? []).size;
      if (listed > found.length) unread.push(`${st} ${year}: read ${found.length} of ${listed} bills`);
      for (const b of found) {
        const prev = byId.get(b.sid);
        // The same bill shows in both years of a two-year session; the later listing has the newer history.
        if (!prev || (b.history.length >= prev.history.length)) byId.set(b.sid, { ...b, years: new Set([...(prev?.years ?? []), year]) });
        else prev.years.add(year);
      }
      console.log(`bills-ncsl ${st} ${year}: ${found.length}`);
      await sleep(GAP_MS);
    }
    // A fingerprint of everything saved for a bill. A bill whose fingerprint is already on file is not written again, and
    // neither is one whose history from Open States is as new as NCSL's.
    const rows = (await pool.query(`SELECT id, jurisdiction, session, identifier, title, source, status_date::text, introduced_date::text, external_ids FROM bills WHERE source IN ('ncsl','openstates')`)).rows;
    const onFile = new Map<string, any>(rows.map((r: any) => [r.id, r]));
    const theirs = new Map<string, (BillFace & { id: string })[]>(); // bills Open States listed first, under its own session names
    for (const r of rows) if (r.source === "openstates") {
      const k = billKey(r.jurisdiction, r.identifier);
      theirs.set(k, [...(theirs.get(k) ?? []), { id: r.id, st: r.jurisdiction, identifier: r.identifier, title: r.title, introduced: r.introduced_date, special: /special/.test(r.session), years: yearsOf(r.session, r.external_ids?.years ?? []) }]);
    }
    const caIndex: string[] = [];
    for (const b of byId.values()) {
      if (b.st === "ca") {
        // LegInfo id: session start year + session code + type + number, e.g. 202520260SB53.
        const start = Number(b.year) % 2 ? Number(b.year) : Number(b.year) - 1;
        if (!/R/.test(b.type)) caIndex.push(`${start}${start + 1}${b.code === "000" ? "0" : b.code.slice(-1)}${b.type === "A" ? "AB" : b.type === "S" ? "SB" : b.type}${b.num.replace(/^0+/, "")}`);
        continue;
      }
      const ident = identifierFor(b.st, b.type, b.num, b.year, b.code);
      if (!ident || !b.title) continue;
      const session = b.code === "000" ? b.year : `${b.year}-special-${Number(b.code)}`;
      const introduced = b.history.find((h) => /introduc|prefiled|filed/i.test(h.text))?.date ?? b.history[0]?.date ?? null;
      let id = `${b.st}-${session}-${ident.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      if (!onFile.has(id)) id = bestMatch({ st: b.st, identifier: ident, title: b.title, introduced, special: b.code !== "000", years: yearsOf(b.year, [...b.years]) }, theirs.get(billKey(b.st, ident)) ?? [])?.id ?? id;
      const was = onFile.get(id);
      const { stage, date } = stageFor(b);
      const sig = createHash("sha1").update(JSON.stringify([b.title, b.status, b.lastAction, b.author, b.link, b.history, [...b.years].sort(), stage, date])).digest("hex").slice(0, 16);
      const lastH = b.history.at(-1);
      if (was?.source === "openstates" ? (was.status_date ?? "") >= (lastH?.date ?? b.lastAction ?? "") : was?.external_ids?.sig === sig) { same++; continue; }
      if (await upsertBill({
        id, jurisdiction: b.st, session, identifier: ident, bill_type: ident.replace(/[\s\d-].*$/, "").toLowerCase(), number: String(Number(b.num)),
        chamber: b.st === "ne" ? "joint" : b.type.startsWith("H") || b.type === "A" ? "lower" : "upper", title: b.title,
        introduced_date: introduced,
        stage, stage_date: date, status_text: lastH?.text ?? b.status, status_date: lastH?.date ?? b.lastAction,
        sponsor: b.author, ai_match: "ncsl", source: "ncsl", source_url: b.link, data_url: URL_DB,
        external_ids: { statenet: b.sid, years: [...new Set([b.year, ...b.years])], ncsl_status: b.status },
      })) added++;
      await saveHistory(id, b.history.map((h) => ({ date: h.date, text: h.text, chamber: chamberOf(h.text), kind: actionKind(h.text) })));
      await pool.query(`UPDATE bills SET external_ids = external_ids || jsonb_build_object('sig', $2::text) WHERE id=$1`, [id, sig]); // last, so a bill cut off partway is saved again
      kept++;
    }
    // Only a full pass replaces the California list; a run cut short would shorten it.
    if (caIndex.length && !failures.length && !unread.length) {
      await pool.query(`DELETE FROM bill_scan WHERE source='ncsl-ca'`);
      await pool.query(`INSERT INTO bill_scan (source, key, modified, relevant) SELECT 'ncsl-ca', k, now(), true FROM unnest($1::text[]) k ON CONFLICT DO NOTHING`, [caIndex]);
    }
    await linkCuratedBills();
    await endRun(runId, !refused && failures.length < states.length && missed < 5 && !unread.length, added, `${kept} bills new or changed, ${same} unchanged${[...unread, ...failures].map((f) => `; ${f}`).join("")}`.slice(0, 1900));
    if (failures.length) console.log("bills-ncsl failures:", failures);
  } catch (e) { await endRun(runId, false, kept, String(e)); throw e; }
  return kept;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const states = process.argv.slice(2).filter((a) => /^[a-z]{2}$/.test(a));
  console.log("bills-ncsl kept", await run(states.length ? { states } : {}));
  await pool.end();
}
