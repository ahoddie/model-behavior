// News quotes, in two passes that share one time budget:
//  1. Publishers' own feeds (config/feeds.json, "news"). Each article is read once and checked against everyone on the
//     site, so a few hundred articles a week cover every person and lab at the same time.
//  2. GDELT, one person or lab at a time in rotation, for outlets without a feed here.
// An article is read only if it is about AI policy and quotes someone near the name of a person or group on the site.
// Quotes are stored as pending. Google News was dropped 2026-12-30: its links stay on Google's own redirect page, so
// not one of its articles could ever be read.
import "../env.ts";
import Parser from "rss-parser";
import { q } from "../../src/lib/db.ts";
import { startRun, endRun, politeFetch, sleep } from "../lib/ingest.ts";
import { done as handled, ifChanged } from "../lib/if-changed.ts";
import { fetchText, quotedNames, tryIngest, POLICY_TERMS, AI_TERMS } from "../lib/text.ts";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "../env.ts";

const timespan = process.argv.find((a) => a.startsWith("--timespan="))?.slice(11) ?? "2d";
// Caps, for the nightly GitHub Actions job (a full pass over every person and lab took up to 9 hours). Unset = no cap.
//   NEWS_BUDGET_MIN   stop after this many minutes
//   NEWS_MAX_ACTORS   stop after this many actors
// Actors are taken in id order from where the last run stopped (data/cache/news-cursor.json), wrapping around, so a
// capped run each night still reaches everyone in rotation. The 2-day --timespan should then be widened to match the
// rotation length; the nightly job passes --timespan to cover it.
const BUDGET_MS = Number(process.env.NEWS_BUDGET_MIN ?? 0) * 60_000;
const MAX_ACTORS = Number(process.env.NEWS_MAX_ACTORS ?? 0);
const parser = new Parser();
const feeds: string[] = JSON.parse(readFileSync(join(REPO, "config/feeds.json"), "utf8")).news;

type Art = { url: string; date: string };
// GDELT allows one request every 5 seconds per IP, and runner IPs are shared, so it often answers 429. null = refused,
// which is not the same as "no articles": the caller tries that name again next run.
let lastGdelt = 0;
async function gdelt(name: string): Promise<Art[] | null> {
  const query = `"${name}" "artificial intelligence" (regulation OR legislation OR policy OR congress OR lawmakers)`;
  const u = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}&mode=artlist&format=json&maxrecords=25&timespan=${timespan}&sourcelang=english`;
  for (const extra of [0, 15_000, 30_000]) {
    await sleep(Math.max(0, lastGdelt + 6000 - Date.now()) + extra);
    const res = await politeFetch(u, {}, 1).catch(() => null);
    lastGdelt = Date.now();
    if (!res?.ok) continue;
    const body = await res.text().catch(() => "");
    if (/limit requests/i.test(body)) continue;
    try { return (JSON.parse(body).articles ?? []).map((a: any) => ({ url: a.url, date: `${a.seendate.slice(0, 4)}-${a.seendate.slice(4, 6)}-${a.seendate.slice(6, 8)}` })); }
    catch { return []; } // GDELT answers a query it finds too short or too common with a sentence, not JSON
  }
  return null;
}
// Items from the last 7 days that a publisher's feed lists. Items without a date are skipped rather than dated today.
// null: the feed has not changed since every item on it was handled.
async function feedItems(url: string): Promise<Art[] | null> {
  const res = await ifChanged(url);
  if (!res) return null;
  if (!res.ok) throw new Error(String(res.status));
  const feed = await parser.parseString(await res.text());
  return feed.items.map((i) => ({ url: i.link ?? "", t: Date.parse(i.isoDate ?? i.pubDate ?? "") }))
    .filter((i) => /^https?:/.test(i.url) && i.t > Date.now() - 7 * 864e5)
    .map((i) => ({ url: i.url, date: new Date(i.t).toISOString().slice(0, 10) }));
}

export async function run() {
  const runId = await startRun("news");
  let added = 0;
  // Articles fetched on earlier nights are not fetched again; the list keeps the last 20,000.
  const seenFile = join(REPO, "data/cache/news-seen.json");
  const prior: string[] = existsSync(seenFile) ? JSON.parse(readFileSync(seenFile, "utf8")) : [];
  const seen = new Set<string>(prior);
  const cursorFile = join(REPO, "data/cache/news-cursor.json");
  const save = (last?: string) => {
    mkdirSync(join(REPO, "data/cache"), { recursive: true });
    writeFileSync(seenFile, JSON.stringify([...seen].slice(-20000)));
    if (last !== undefined) writeFileSync(cursorFile, JSON.stringify({ last, at: new Date().toISOString() }));
  };
  const t0 = Date.now();
  const spent = () => BUDGET_MS > 0 && Date.now() - t0 > BUDGET_MS;
  let found = 0, read = 0; // articles not seen before, and those the model read
  // Fetch one article and read it if it qualifies. Reading takes the runner's CPU a few minutes, so callers check the
  // budget before each one.
  const take = async (art: Art) => {
    seen.add(art.url); found++;
    const page = await fetchText(art.url);
    if (!page || !POLICY_TERMS.test(page.text) || !AI_TERMS.test(page.text)) return;
    const speakers = await quotedNames(page.text);
    if (!speakers.length) return;
    read++;
    const n = await tryIngest({ text: page.text, url: page.finalUrl, date: art.date, platform: new URL(page.finalUrl).hostname.replace(/^www\./, ""),
      kind: "quote", origin: "importer:news", requireQuote: true, only: speakers });
    if (n === null) seen.delete(art.url); else added += n; // a failed article is tried again next time
  };
  try {
    // 1. Publishers' feeds.
    let feedsRead = 0, same = 0;
    for (const url of feeds) {
      if (spent()) break;
      let items: Art[] | null, cut = false;
      try { items = await feedItems(url); feedsRead++; } catch (e) { console.warn(`feed ${url}: ${(e as Error).message}`); continue; }
      if (!items) { same++; continue; }
      for (const art of items) {
        if (seen.has(art.url)) continue;
        if (spent()) { cut = true; break; }
        await take(art);
        if (!seen.has(art.url)) cut = true; // failed: read this feed again next time
        await sleep(1000);
      }
      if (!cut) handled(url);
      save(); // a run cut off by the job's own timeout still keeps its progress
    }
    console.log(`news: ${feedsRead} of ${feeds.length} feeds (${same} unchanged), ${found} new articles, ${read} read, ${added} quotes`);

    // 2. GDELT, in rotation.
    const all = await q<{ id: string; name: string }>(`SELECT id, name FROM nodes WHERE type IN ('person','lab') ORDER BY id`);
    const capped = BUDGET_MS > 0 || MAX_ACTORS > 0;
    const after: string = capped && existsSync(cursorFile) ? JSON.parse(readFileSync(cursorFile, "utf8")).last ?? "" : "";
    const start = Math.max(0, all.findIndex((a) => a.id > after));
    const actors = capped ? [...all.slice(start), ...all.slice(0, start)] : all;
    let done = 0, why = "";
    for (const a of actors) {
      if (spent() || (MAX_ACTORS && done >= MAX_ACTORS)) { why = "time budget reached"; break; }
      const arts = await gdelt(a.name);
      // Refused three times over 45 seconds: stop here. The cursor stays before this name, so nobody is skipped.
      if (!arts) { why = "GDELT refused more requests"; break; }
      let cut = false;
      for (const art of arts) {
        if (!art.url || seen.has(art.url)) continue;
        if (spent()) { cut = true; break; }
        await take(art);
      }
      if (cut) { why = `time budget reached partway through ${a.id}`; break; }
      done++;
      if (capped && done % 10 === 0) save(a.id);
    }
    save(capped && done ? actors[done - 1].id : undefined);
    const summary = `${feedsRead} feeds (${same} unchanged) and ${done} of ${all.length} names searched, ${found} new articles, ${read} read${why ? `; ${why}` : ""}`;
    console.log(`news: ${summary}`);
    await endRun(runId, true, added, summary);
  } catch (e) { await endRun(runId, false, added, String(e)); throw e; }
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("news added", await run()); process.exit(0); }
