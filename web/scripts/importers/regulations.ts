// Comments on federal rules (Regulations.gov) from the labs, think tanks, advocacy groups, funders, and investors on the
// site. Each comment by one of them becomes a docket-comment filing and a pending feed item.
//  1. One search for every comment that mentions artificial intelligence since the last run: a request or two a night,
//     which finds all the groups at once.
//  2. With what is left of the day's requests, a search by name for a few groups in rotation, for their comments on
//     other subjects.
// Who sent a comment is read from Mirrulations, a public copy of Regulations.gov kept on Amazon's open data program,
// which needs no key and has no daily limit. Regulations.gov itself allows about 10 requests a day without a key. Until
// 2026-12-31 each comment was opened there, so a night covered 1 group of 192.
import "../env.ts";
import { q } from "../../src/lib/db.ts";
import { insertFiling, insertFeed, startRun, endRun, politeFetch, sleep } from "../lib/ingest.ts";
import { sameFiler, tokens } from "../lib/names.ts";
import { REPO } from "../env.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DRY = process.argv.includes("--dry-run");
const KEY = process.env.DATA_GOV_KEY || "DEMO_KEY";
const since = process.argv.find((a) => a.startsWith("--since="))?.slice(8);
const strip = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, " ").replace(/\s+/g, " ").trim();
// REGULATIONS_BUDGET_MIN stops a run cleanly after that many minutes.
const BUDGET_MS = Number(process.env.REGULATIONS_BUDGET_MIN ?? 0) * 60_000;
// Where the rotation by name stands, and the day the AI search has reached.
const cursorFile = join(REPO, "data/cache/regulations-cursor.json");
// Comments already looked at, by comment number; a comment never changes hands.
const readFile_ = join(REPO, "data/cache/regulations-read.json");
const load = <T>(file: string, none: T): T => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : none;
const store = (file: string, x: unknown) => { if (DRY) return; mkdirSync(join(REPO, "data/cache"), { recursive: true }); writeFileSync(file, JSON.stringify(x)); };

type Org = { id: string; name: string };
type Hit = { id: string; attributes: { agencyId: string; postedDate: string; title: string } };

/** Which group sent this? One-word names (Meta, Apple) must be the sender's whole name; longer ones may be one of several signers. */
function sender(orgs: Org[], organization: string, title: string): Org | undefined {
  const from = title.match(/\b(?:from|submitted by|on behalf of)\s+(.+)$/i)?.[1] ?? "";
  const names = [organization, ...from.split(/\s*(?:,| and | & )\s*/)].filter(Boolean).map(tokens);
  const all = ` ${organization} | ${title} `.toLowerCase();
  return orgs.find((o) => {
    const t = tokens(o.name.replace(/\s*\(.*?\)/g, ""));
    return names.some((n) => sameFiler(t, n)) || (t.length > 1 && new RegExp(`[^a-z0-9]${o.name.replace(/\s*\(.*?\)/g, "").toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^a-z0-9]`).test(all));
  });
}

export async function run() {
  const runId = DRY ? null : await startRun("regulations");
  let added = 0;
  try {
    const orgs = await q<Org>(`SELECT id, name FROM nodes WHERE type IN ('lab','think_tank','nonprofit','funder','investor') ORDER BY id`);
    const cursor = load<{ next?: string; ai?: string }>(cursorFile, {});
    const read = new Set<string>([...load<string[]>(readFile_, []).map((k) => k.split("|").at(-1)!),
      ...(await q<{ k: string }>(`SELECT filing_id AS k FROM filings WHERE filing_type='docket comment' AND filing_id IS NOT NULL`)).map((r) => r.k)]);
    const t0 = Date.now();
    const spent = () => BUDGET_MS > 0 && Date.now() - t0 > BUDGET_MS;
    let limited = false, looked = 0, waiting = 0;

    const search = async (term: string, from: string, page: number): Promise<{ data: Hit[]; meta: { totalPages: number; totalElements: number } } | null> => {
      const res = await politeFetch(`https://api.regulations.gov/v4/comments?${new URLSearchParams({ "filter[searchTerm]": `"${term}"`, "filter[postedDate][ge]": from, "page[size]": "250", "page[number]": String(page), sort: "postedDate,documentId", api_key: KEY })}`, {}, 1);
      if (res.status === 429) { limited = true; return null; }
      if (!res.ok) throw new Error(`Regulations.gov: HTTP ${res.status}`);
      return res.json();
    };
    // Reads who sent a comment from the public copy, and saves it if it is one of ours. False: not copied yet, so ask again.
    const look = async (c: Hit): Promise<boolean> => {
      const docket = c.id.replace(/-\d+$/, "");
      const res = await politeFetch(`https://mirrulations.s3.amazonaws.com/raw-data/${docket.split(/[-_]/)[0]}/${docket}/text-${docket}/comments/${c.id}.json`);
      if (!res.ok && res.status !== 403 && res.status !== 404) return false;
      const a = res.ok ? ((await res.json()) as any).data?.attributes ?? {} : {};
      looked++;
      const title = strip(a.title ?? c.attributes.title ?? "Comment");
      const org = sender(orgs, a.organization ?? "", title);
      if (!org) return res.ok;
      const url = `https://www.regulations.gov/comment/${c.id}`, date = (a.postedDate ?? c.attributes.postedDate).slice(0, 10);
      if (DRY) { console.log(`${org.id} <- ${c.id} ${date} ${a.organization ?? ""} | ${title}`); added++; return true; }
      if (await insertFiling({ node: org.id, filing_type: "docket comment", period: date.slice(0, 4), filed_date: date, description: `${title} (docket ${docket}).`, url, filing_id: c.id }, "importer:regulations")) added++;
      await insertFeed({ node: org.id, date, kind: "docket comment", summary: `Filed a comment on docket ${docket}: ${title}.`.slice(0, 300), url, platform: "regulations.gov", issues: [] }, "importer:regulations", "pending");
      return true;
    };
    // True when every comment was handled in the time allowed.
    const lookAll = async (list: Hit[]) => {
      let all = true;
      for (const c of list) {
        if (read.has(c.id)) continue;
        if (spent()) { all = false; break; }
        if (await look(c)) read.add(c.id); else waiting++;
        await sleep(60);
      }
      store(readFile_, [...read]);
      return all;
    };

    // 1. Every comment about AI, oldest first, so a run that is cut short goes on from the day it reached. Ten days of
    // overlap: agencies post some comments late, and the copy can lag a day.
    const from = since ?? (cursor.ai ? new Date(Date.parse(cursor.ai) - 10 * 864e5).toISOString().slice(0, 10) : "2025-01-01");
    let total = 0, done = false, ai = cursor.ai;
    for (let page = 1; page <= 20; page++) {
      const j = await search("artificial intelligence", from, page);
      if (!j) break;
      total = j.meta.totalElements;
      if (!(await lookAll(j.data))) break;
      done = page >= j.meta.totalPages;
      ai = done ? new Date().toISOString().slice(0, 10) : j.data.at(-1)?.attributes.postedDate.slice(0, 10) ?? ai;
      if (!since) store(cursorFile, { ...cursor, ai });
      if (done) break;
      await sleep(1500);
    }
    const asked = total > 0 || done;

    // 2. By name, from where the last run stopped.
    let searched = 0;
    if (!since && !DRY) {
      const start = Math.max(0, orgs.findIndex((o) => o.id >= (cursor.next ?? "")));
      let next = cursor.next ?? "";
      for (const o of [...orgs.slice(start), ...orgs.slice(0, start)]) {
        if (limited || spent()) break;
        const j = await search(o.name, "2023-01-01", 1);
        if (!j || !(await lookAll(j.data))) break;
        searched++;
        next = orgs[(orgs.indexOf(o) + 1) % orgs.length].id;
        await sleep(1500);
        if (searched === orgs.length) break;
      }
      store(cursorFile, { ai, next });
    }
    const summary = `${total} comments on AI since ${from}, ${looked} not seen before${done ? "" : `, read up to ${ai ?? from}`}; ${searched} of ${orgs.length} groups searched by name${waiting ? `; ${waiting} not copied yet` : ""}${limited ? "; stopped at the daily limit" : ""}`;
    console.log(`regulations: ${summary}`);
    // The daily limit is shared with strangers, so a night without a search is expected now and then; the page shows it as late if it lasts.
    if (runId) await endRun(runId, asked, added, asked ? summary : "HTTP 429 before the first search");
  } catch (e) { if (runId) await endRun(runId, false, added, String(e)); throw e; }
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("regulations added", await run()); process.exit(0); }
