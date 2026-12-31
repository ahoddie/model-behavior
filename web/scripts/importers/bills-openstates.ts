// State AI bills from Open States' public copy of its database (open.pluralpolicy.com/data, public domain, no key). A new
// copy comes out on the first of each month: 11 GB, of which this reads the bills, their actions, and their sources,
// about 1.3 GB, once. Other nights it only asks whether a new copy is out.
//
// It works alongside NCSL's list (bills-ncsl), which is a person's pick of AI bills but turns some visits away. A bill
// already on file keeps its row, title, and author, and takes Open States' history only when that is newer. Bills whose
// title or subject names AI are added. California comes from LegInfo.
import "../env.ts";
import { pool } from "../../src/lib/db.ts";
import { startRun, endRun } from "../lib/ingest.ts";
import { openDump, rows, list, type Row } from "../lib/pgdump.ts";
import { aiMatch, upsertBill, saveHistory, linkCuratedBills, actionKind, type Stage } from "../lib/bills.ts";
import { billKey, bestMatch, yearsOf, type BillFace } from "../lib/same-bill.ts";
import { stageFor } from "./bills-states.ts";

const URL_FOR = (d: Date) => `https://data.openstates.org/postgres/monthly/${d.toISOString().slice(0, 7)}-public.pgdump`;
const FIRST_YEAR = 2025;
const RANK: Record<Stage, number> = { proposed: 0, introduced: 1, in_committee: 2, passed_one_chamber: 3, passed_legislature: 4, failed: 5, vetoed: 6, enacted: 7 };
const chamber = (c: string | null | undefined) => (c === "upper" || c === "lower" || c === "executive" ? c : c === "legislature" ? "joint" : null);

type Found = BillFace & { id: string; row: Row; session: Row; org: string | null; ai: "subject" | "title" | null };

export async function run(opts: { dry?: boolean; force?: boolean } = {}): Promise<number> {
  const runId = opts.dry ? null : await startRun("bills-openstates");
  let added = 0, updated = 0;
  try {
    const now = new Date(), lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const dump = (await openDump(URL_FOR(now))) ?? (await openDump(URL_FOR(lastMonth)));
    if (!dump) throw new Error("neither this month's nor last month's file is there");
    const cut = dump.modified.slice(0, 10);
    const seen = (await pool.query(`SELECT key FROM bill_scan WHERE source='openstates-file'`)).rows[0]?.key;
    if (seen === `${dump.url}|${dump.modified}` && !opts.force) {
      if (runId) await endRun(runId, true, 0, `no new copy since ${cut}`);
      return 0;
    }

    const states = new Set((await pool.query(`SELECT code FROM jurisdictions WHERE level='state' AND code <> 'ca'`)).rows.map((r: any) => r.code));
    const orgs = new Map<string, string | null>();
    for await (const r of rows(dump, "opencivicdata_organization")) orgs.set(r.id!, r.classification);
    const sessions = new Map<string, { row: Row; st: string; years: [number, number]; special: boolean }>();
    for await (const r of rows(dump, "opencivicdata_legislativesession")) {
      const m = r.jurisdiction_id!.match(/(?:state|territory|district):([a-z]{2})\//), st = m?.[1];
      if (!st || !states.has(st)) continue;
      const years = yearsOf(`${r.name} ${r.identifier}`, [r.start_date, r.end_date].filter(Boolean).map((d) => d!.slice(0, 4)));
      if (years[1] >= FIRST_YEAR) sessions.set(r.id!, { row: r, st, years, special: r.classification === "special" || /special|extraordinary|called/i.test(r.name ?? "") });
    }

    const mine: (BillFace & { id: string; r: any })[] = (await pool.query(
      `SELECT id, jurisdiction, session, identifier, title, source, stage, stage_date::text, status_date::text, introduced_date::text, sponsor, ai_match, source_url, external_ids
       FROM bills WHERE source IN ('ncsl','openstates')`)).rows.map((r: any) => ({ id: r.id, r, st: r.jurisdiction, identifier: r.identifier, title: r.title,
      introduced: r.introduced_date, special: /special/.test(r.session), years: yearsOf(r.session, r.external_ids?.years ?? []) }));
    const wanted = new Set(mine.map((b) => billKey(b.st, b.identifier)));

    // 1. Bills: the ones on file, by number, and any whose title or subject names AI. Resolutions, drafts, and dockets not
    // yet given a bill number are left out, as for the other sources.
    const found = new Map<string, Found[]>();
    let read = 0;
    for await (const r of rows(dump, "opencivicdata_bill")) {
      read++;
      const s = sessions.get(r.legislative_session_id!);
      if (!s || !list(r.classification).includes("bill") || /^(LC|HD|SD)\b/.test(r.identifier!)) continue;
      const key = billKey(s.st, r.identifier!), ai = aiMatch(r.title ?? "", list(r.subject));
      if (!ai && !wanted.has(key)) continue;
      found.set(key, [...(found.get(key) ?? []), { id: r.id!, row: r, session: s.row, org: orgs.get(r.from_organization_id!) ?? null, ai,
        st: s.st, identifier: r.identifier!, years: s.years, special: s.special, title: r.title ?? "", introduced: r.first_action_date?.slice(0, 10) ?? null }]);
    }

    // 2. Pair them with what is on file.
    const pairs = new Map<string, (typeof mine)[number] | null>(), byId = new Map<string, Found>();
    let unmatched = 0;
    for (const m of mine) {
      const list_ = found.get(billKey(m.st, m.identifier)) ?? [];
      const hit = list_.find((f) => f.id === m.r.external_ids?.openstates) ?? bestMatch(m, list_);
      if (!hit || pairs.has(hit.id)) { unmatched++; if (opts.dry) console.log("no match", m.id, m.title.slice(0, 50), "~", list_.map((f) => `${f.session.identifier} ${f.introduced} ${f.title.slice(0, 40)}`).join(" / ")); continue; }
      pairs.set(hit.id, m); byId.set(hit.id, hit);
    }
    // New bills. Virginia lists a bill carried over to the next year under both sessions, so one with the number and date of
    // a bill already here is that bill. Maine's list uses other numbers than NCSL's, so nothing is added there.
    for (const list_ of found.values()) for (const f of [...list_].sort((a, b) => a.years[0] - b.years[0])) {
      if (!f.ai || pairs.has(f.id) || f.st === "me") continue;
      const near = (d: string | null) => !!d && !!f.introduced && Math.abs(Date.parse(d) - Date.parse(f.introduced)) <= 21 * 864e5;
      if (mine.some((m) => billKey(m.st, m.identifier) === billKey(f.st, f.identifier) && m.special === f.special && near(m.introduced))) continue;
      if (list_.some((g) => g !== f && pairs.has(g.id) && g.special === f.special && near(g.introduced))) continue;
      pairs.set(f.id, null); byId.set(f.id, f);
    }

    // 3. Their actions, sources, and, for new bills, authors.
    const idIn = (at: "bill_id", table: string) => { const i = dump.tables.get(table)!.columns.indexOf(at); return (line: string) => pairs.has(line.split("\t")[i]); };
    const actions = new Map<string, { date: string; order: number; text: string; org: string; classification: string[] }[]>(), source = new Map<string, string>(), author = new Map<string, string>();
    for await (const r of rows(dump, "opencivicdata_billaction", idIn("bill_id", "opencivicdata_billaction"))) {
      const date = (r.date ?? "").slice(0, 10);
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || date > cut) continue; // some states list the day a law takes effect as an action
      actions.set(r.bill_id!, [...(actions.get(r.bill_id!) ?? []), { date, order: Number(r.order), text: r.description ?? "", org: orgs.get(r.organization_id!) ?? "", classification: list(r.classification) }]);
    }
    for await (const r of rows(dump, "opencivicdata_billsource", idIn("bill_id", "opencivicdata_billsource")))
      if (/^https?:\/\//.test(r.url ?? "") && !/openstates|pluralpolicy|\/api\/|\.(xml|json|zip)$|ftp/i.test(r.url!) && !source.has(r.bill_id!)) source.set(r.bill_id!, r.url!.trim().replace(/\s/g, "%20"));
    if ([...pairs.values()].some((m) => !m)) for await (const r of rows(dump, "opencivicdata_billsponsorship", idIn("bill_id", "opencivicdata_billsponsorship")))
      if (r.primary === "t" && r.name && !author.has(r.bill_id!)) author.set(r.bill_id!, r.name);

    // 4. Save.
    for (const [osid, m] of pairs) {
      const f = byId.get(osid)!, acts = (actions.get(osid) ?? []).sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order), last = acts.at(-1);
      if (!last || (!m && last.date < `${FIRST_YEAR}-01-01`)) continue;
      // "saved" is written once a bill's history is in, so a bill cut off halfway is saved again.
      const whole = m?.r.source !== "openstates" || m.r.external_ids?.saved === m.r.status_date;
      if (m && whole && last.date <= (m.r.status_date ?? "")) continue;
      const over = !m && !!f.session.end_date && f.session.end_date < now.toISOString().slice(0, 10);
      let { stage, date } = stageFor(acts, f.st === "ne", over);
      // A bill does not go back a stage; the two sources read some steps differently.
      if (m && RANK[stage] < RANK[m.r.stage as Stage]) { stage = m.r.stage; date = m.r.stage_date; }
      const named = `${f.session.name} ${f.session.identifier}`.match(/20\d\d/g)?.map(Number);
      const session = m?.r.session ?? `${named ? Math.min(...named) : f.years[0]}${f.special ? `-special-${f.session.identifier!.toLowerCase().replace(/[^a-z0-9]+/g, "")}` : ""}`;
      const id = m?.id ?? `${f.st}-${session}-${f.identifier.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
      const page = `https://open.pluralpolicy.com/${f.st}/bills/${encodeURIComponent(f.session.identifier!)}/${f.identifier.replace(/\s/g, "")}/`;
      if (opts.dry) console.log(m ? "newer" : "new", id, "|", m ? `${m.r.stage} ${m.r.status_date}` : f.ai, "->", stage, last.date, "|", last.text.slice(0, 60), "|", f.title.slice(0, 90), "|", source.get(osid) ?? page, "|", m?.r.sponsor ?? author.get(osid) ?? "");
      if (m) updated++; else added++;
      if (opts.dry) continue;
      await upsertBill({
        id, jurisdiction: f.st, session, identifier: m?.identifier ?? f.identifier, bill_type: f.identifier.match(/^[A-Za-z]+/)?.[0].toLowerCase() ?? null,
        number: f.identifier.match(/\d+(?!.*\d)/)?.[0] ?? null, chamber: f.st === "ne" ? "joint" : f.org === "upper" ? "upper" : f.org === "lower" ? "lower" : "joint",
        title: m?.title ?? f.title, introduced_date: m?.introduced ?? acts[0].date, stage, stage_date: date, status_text: last.text, status_date: last.date,
        sponsor: m?.r.sponsor ?? author.get(osid) ?? null, subjects: list(f.row.subject), ai_match: m?.r.ai_match ?? f.ai!, source: "openstates",
        source_url: source.get(osid) ?? m?.r.source_url ?? page, data_url: page,
        external_ids: { openstates: osid, years: [...new Set([...(m?.r.external_ids?.years ?? []), ...(m ? [] : f.years.map(String))])] }, source_modified: f.row.updated_at,
      });
      await saveHistory(id, acts.map((a) => ({ date: a.date, text: a.text, chamber: chamber(a.org),
        kind: a.classification.some((c) => c === "became-law" || c === "executive-signature") ? "enacted" : a.classification.includes("executive-veto") ? "vetoed" : actionKind(a.text) })));
      await pool.query(`UPDATE bills SET external_ids = external_ids || jsonb_build_object('saved', $2::text) WHERE id=$1`, [id, last.date]);
    }
    const message = `${added + updated} bills new or changed (${added} new, ${updated} with newer actions), from ${read} in the copy of ${cut}; ${unmatched} on file are not in it`;
    console.log(`bills-openstates: ${message}`);
    if (!opts.dry) {
      await linkCuratedBills();
      await pool.query(`DELETE FROM bill_scan WHERE source='openstates-file'`);
      await pool.query(`INSERT INTO bill_scan (source, key, modified) VALUES ('openstates-file', $1, $2)`, [`${dump.url}|${dump.modified}`, dump.modified]);
      await endRun(runId!, true, added, message);
    }
  } catch (e) { if (runId) await endRun(runId, false, added, String(e)); throw e; }
  return added + updated;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  await run({ dry: process.argv.includes("--dry-run"), force: process.argv.includes("--force") });
  await pool.end();
}
