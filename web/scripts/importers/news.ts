// News quotes, in two passes that share one time budget:
//  1. Publishers' own feeds (config/feeds.json, "news"). Each article is read once and checked against everyone on the
//     site, so a few hundred articles a week cover every person and lab at the same time.
//  2. GDELT's quotation files, for outlets without a feed here: every quotation GDELT found in the world's online news,
//     with the words around it, in two files every quarter hour. All of the site's names are looked for at once, and only
//     articles that quote one of them about AI policy are opened. Until 2026-12-31 this asked GDELT's search about one name
//     at a time; it refuses most requests from GitHub's shared addresses, so whole weeks reached none of the 599 names.
// An article is read only if it is about AI policy and quotes someone near the name of a person or group on the site.
// Quotes are stored as pending. Google News was dropped 2026-12-30: its links stay on Google's own redirect page, so
// not one of its articles could ever be read.
import "../env.ts";
import Parser from "rss-parser";
import { gunzipSync } from "node:zlib";
import { startRun, endRun, politeFetch, sleep } from "../lib/ingest.ts";
import { done as handled, ifChanged } from "../lib/if-changed.ts";
import { candidates, fetchText, quoted, tryIngest, POLICY_TERMS, AI_TERMS } from "../lib/text.ts";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "../env.ts";

// NEWS_BUDGET_MIN stops a run after that many minutes; unset = no cap. GDELT's files are read from where the last run
// stopped (data/cache/news-gdelt.json), at most --days back.
const DAYS = Number(process.argv.find((a) => a.startsWith("--days="))?.slice(7) ?? 3);
const BUDGET_MS = Number(process.env.NEWS_BUDGET_MIN ?? 0) * 60_000;
const parser = new Parser();
const cfg = JSON.parse(readFileSync(join(REPO, "config/feeds.json"), "utf8"));
// "news_general" holds outlets that cover everything, mostly statehouse newsrooms. Their feeds carry the article or a
// summary, so only items that mention AI there are opened. The list starts at a different place each run, so the outlets at
// the end still get read when time runs out.
const general: string[] = cfg.news_general ?? [], turn = general.length ? (Math.floor(Date.now() / (6 * 36e5)) * 17) % general.length : 0;
const feeds: string[] = [...cfg.news, ...general.slice(turn), ...general.slice(0, turn)];

/** Whether a feed item's own text mentions AI: its title, summary, tags, or, where the feed carries it, the article. */
export const mentionsAI = (i: Record<string, any>) => AI_TERMS.test([i.title, i["content:encoded"], i.content, i.summary, ...(i.categories ?? []).map((c: any) => c?._ ?? c)].filter(Boolean).join(" ").replace(/<[^>]+>/g, " "));

type Art = { url: string; date: string };
type Quoted = Art & { key: string };
const GQG = "https://data.gdeltproject.org/gdeltv3/gqg";
const stamp = (t: number) => new Date(t).toISOString().replace(/\D/g, "").slice(0, 12);
/**
 * One quarter hour of GDELT's quotation files: the articles that quote someone on the site about AI policy. The files are
 * dated a minute or two after the quarter hour (:01 and :02), now and then a third. null = no file there yet.
 */
export async function gdelt(quarter: number, names: string[]): Promise<Quoted[] | null> {
  const out: Quoted[] = [];
  let files = 0;
  for (const min of [1, 2, 3]) {
    const res = await politeFetch(`${GQG}/${stamp(quarter + min * 60_000)}00.gqg.json.gz`, {}, 1);
    if (!res.ok) { if (res.status !== 404) throw new Error(`HTTP ${res.status}`); continue; }
    files++;
    for (const line of gunzipSync(Buffer.from(await res.arrayBuffer())).toString("utf8").split("\n")) {
      if (!line || !AI_TERMS.test(line) || !POLICY_TERMS.test(line)) continue; // cheap first look at the raw line
      let r: { date: string; url: string; title: string; lang: string; quotes: { pre: string; quote: string; post: string }[] };
      try { r = JSON.parse(line); } catch { continue; }
      const words = [r.title, ...r.quotes.flatMap((x) => [x.pre, x.quote, x.post])].join(" ");
      if (r.lang !== "ENGLISH" || !AI_TERMS.test(words) || !POLICY_TERMS.test(words)) continue;
      const hit = r.quotes.find((x) => x.quote.trim().split(/\s+/).length >= 5 && names.some((n) => x.pre.includes(n) || x.post.includes(n)));
      // The same wire story runs in dozens of papers: the quotation itself is the key, so one copy is opened.
      if (hit) out.push({ url: r.url, date: r.date.slice(0, 10), key: `q:${hit.quote.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 80)}` });
    }
  }
  return files ? out : null;
}
// Items from the last 7 days that a publisher's feed lists. Items without a date are skipped rather than dated today.
// null: the feed has not changed since every item on it was handled.
async function feedItems(url: string): Promise<Art[] | null> {
  const res = await ifChanged(url);
  if (!res) return null;
  if (!res.ok) throw new Error(String(res.status));
  const feed = await parser.parseString(await res.text());
  return feed.items.filter((i) => !general.includes(url) || mentionsAI(i)).map((i) => ({ url: i.link ?? "", t: Date.parse(i.isoDate ?? i.pubDate ?? "") }))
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
  const cursorFile = join(REPO, "data/cache/news-gdelt.json");
  const save = (next?: number) => {
    mkdirSync(join(REPO, "data/cache"), { recursive: true });
    writeFileSync(seenFile, JSON.stringify([...seen].slice(-20000)));
    if (next !== undefined) writeFileSync(cursorFile, JSON.stringify({ next }));
  };
  const t0 = Date.now();
  const spent = (share = 1) => BUDGET_MS > 0 && Date.now() - t0 > BUDGET_MS * share;
  let found = 0, read = 0; // articles not seen before, and those the model read
  // Fetch one article and read it if it qualifies. Reading takes the runner's CPU a minute or more, so callers check the
  // budget before each one.
  const take = async (art: Art) => {
    seen.add(art.url); found++;
    const page = await fetchText(art.url);
    if (!page || !POLICY_TERMS.test(page.text) || !AI_TERMS.test(page.text)) return;
    const { ids, passages } = await quoted(page.text);
    if (!ids.length) return;
    read++;
    const n = await tryIngest({ text: passages, url: page.finalUrl, date: art.date, platform: new URL(page.finalUrl).hostname.replace(/^www\./, ""),
      kind: "quote", origin: "importer:news", requireQuote: true, only: ids });
    if (n === null) seen.delete(art.url); else added += n; // a failed article is tried again next time
  };
  try {
    // 1. Publishers' feeds, for at most two thirds of the time.
    let feedsRead = 0, same = 0;
    for (const url of feeds) {
      if (spent(2 / 3)) break;
      let items: Art[] | null, cut = false;
      try { items = await feedItems(url); feedsRead++; } catch (e) { console.warn(`feed ${url}: ${(e as Error).message}`); continue; }
      if (!items) { same++; continue; }
      for (const art of items) {
        if (seen.has(art.url)) continue;
        if (spent(2 / 3)) { cut = true; break; }
        await take(art);
        if (!seen.has(art.url)) cut = true; // failed: read this feed again next time
        await sleep(1000);
      }
      if (!cut) handled(url);
      save(); // a run cut off by the job's own timeout still keeps its progress
    }
    console.log(`news: ${feedsRead} of ${feeds.length} feeds (${same} unchanged), ${found} new articles, ${read} read, ${added} quotes`);

    // 2. GDELT's quotation files, a quarter hour at a time.
    const names = [...new Set((await candidates()).cands.map((c) => c.name.replace(/\s*\(.*?\)/g, "").trim()).filter((n) => n.length > 2))];
    const Q = 15 * 60_000;
    const oldest = Math.ceil((Date.now() - DAYS * 864e5) / Q) * Q;
    let next = Math.max(oldest, existsSync(cursorFile) ? JSON.parse(readFileSync(cursorFile, "utf8")).next : 0);
    const from = next, end = Date.now() - 40 * 60_000; // a file can appear half an hour late
    let quarters = 0, quotes = 0, why = "";
    for (; next < end; next += Q) {
      if (spent()) { why = "time budget reached"; break; }
      let arts: Quoted[] | null;
      try { arts = await gdelt(next, names); } catch (e) { why = `GDELT: ${(e as Error).message}`; break; }
      if (arts) quarters++;
      let cut = false;
      for (const art of arts ?? []) {
        if (seen.has(art.url) || seen.has(art.key)) continue;
        if (spent()) { cut = true; break; }
        quotes++;
        await take(art);
        if (seen.has(art.url)) seen.add(art.key);
      }
      if (cut) { why = "time budget reached"; break; }
      save(next + Q);
    }
    save(next);
    const hours = Math.round((next - from) / 36e5);
    const summary = `${feedsRead} of ${feeds.length} feeds (${same} unchanged) and ${hours} hours of GDELT quotations (${quarters} files, ${quotes} matches), ${found} new articles, ${read} read${why ? `; ${why}` : ""}`;
    // Nothing from any feed, or no GDELT file over half a day, is a broken source and not a quiet day.
    const broken = !feedsRead || (hours >= 12 && !quarters) || why.startsWith("GDELT");
    console.log(`news: ${summary}`);
    await endRun(runId, !broken, added, summary);
  } catch (e) { await endRun(runId, false, added, String(e)); throw e; }
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("news added", await run()); process.exit(0); }
