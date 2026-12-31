// Company blogs and newsrooms (config/feeds.json): RSS feeds, plus index pages for sites without RSS.
// Only posts that touch AI policy are kept; statements are attributed to the publishing company's node.
import { REPO } from "../env.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Parser from "rss-parser";
import { q } from "../../src/lib/db.ts";
import { nodeExists, startRun, endRun, sleep } from "../lib/ingest.ts";
import { done, ifChanged } from "../lib/if-changed.ts";
import { fetchText, policyPassages, tryIngest, AI_TERMS, POLICY_TERMS } from "../lib/text.ts";

const cfg = JSON.parse(readFileSync(join(REPO, "config/feeds.json"), "utf8"));
const parser = new Parser();
const sinceDays = Number(process.argv.find((a) => a.startsWith("--days="))?.slice(7) ?? 14);
const cutoff = Date.now() - sinceDays * 864e5;
// BLOGS_BUDGET_MIN stops a run after that many minutes; the posts left are read next time. Unset = no cap.
const BUDGET_MS = Number(process.env.BLOGS_BUDGET_MIN ?? 0) * 60_000;
// Posts already handled, kept or not. Most say nothing on policy, and without this each run read all of them again.
const readFile_ = join(REPO, "data/cache/blogs-read.json");

export async function run() {
  const runId = await startRun("blogs");
  let added = 0;
  try {
    const t0 = Date.now();
    const read = new Set<string>(existsSync(readFile_) ? JSON.parse(readFileSync(readFile_, "utf8")) : []);
    const mark = (url: string) => { read.add(url); mkdirSync(join(REPO, "data/cache"), { recursive: true }); writeFileSync(readFile_, JSON.stringify([...read].slice(-5000))); };
    const known = new Set((await q<{ url: string }>(`SELECT url FROM feed_items WHERE origin='importer:blogs'`)).map((r) => r.url));
    const pages: string[] = []; let same = 0, failed = 0, down = 0, left = 0, asked = 0; // pages that changed, and those that did not
    const posts: { node: string; url: string; date: string }[] = [];
    for (const f of cfg.rss) {
      if (!(await nodeExists(f.node))) continue;
      const res = await ifChanged(f.url);
      if (!res) { same++; continue; }
      const feed = res.ok ? await res.text().then((t) => parser.parseString(t)).catch((e) => { console.warn(`rss ${f.url}: ${e.message}`); return null; })
        : (console.warn(`rss ${f.url}: ${res.status}`), null);
      if (!feed) down++;
      if (feed) pages.push(f.url);
      for (const i of feed?.items ?? []) {
        const d = new Date(i.isoDate ?? i.pubDate ?? 0);
        if (i.link && d.getTime() > cutoff) posts.push({ node: f.node, url: i.link, date: d.toISOString().slice(0, 10) });
      }
    }
    for (const f of cfg.index) {
      if (!(await nodeExists(f.node))) continue;
      const res = await ifChanged(f.url);
      if (!res) { same++; continue; }
      if (!res.ok) { console.warn(`index ${f.url}: ${res.status}`); down++; continue; }
      pages.push(f.url);
      const html = await res.text();
      const re = new RegExp(f.pattern);
      const links = [...new Set([...html.matchAll(/href="([^"#?]+)"/g)].map((m) => m[1]).filter((h) => re.test(h)))].slice(0, 25);
      for (const l of links) posts.push({ node: f.node, url: new URL(l, f.url).toString(), date: "" });
    }
    for (const p of posts) {
      if (known.has(p.url) || read.has(p.url)) continue;
      if (BUDGET_MS && Date.now() - t0 > BUDGET_MS) { left++; continue; }
      const page = await fetchText(p.url);
      if (!page) continue;
      if (!POLICY_TERMS.test(page.text) || !AI_TERMS.test(page.text)) { mark(p.url); continue; }
      // Index pages have no date: take the first date printed on the post.
      const date = p.date || (page.text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, 20\d\d\b/)?.[0] ?? "");
      const iso = date.length === 10 ? date : date ? new Date(date).toISOString().slice(0, 10) : null;
      if (!iso || new Date(iso).getTime() < cutoff) { mark(p.url); continue; }
      asked++;
      const n = await tryIngest({ text: policyPassages(page.text), url: p.url, date: iso, platform: new URL(p.url).hostname.replace(/^www\./, ""), kind: "blog post", only: [p.node], origin: "importer:blogs" });
      if (n === null) failed++; else { added += n; mark(p.url); }
      await sleep(800);
    }
    if (!failed && !left) for (const u of pages) done(u); // after a failure every page is read again next time
    const summary = `${pages.length} pages changed, ${same} unchanged${down ? `, ${down} did not answer` : ""}; ${asked} new posts read${failed ? `, ${failed} failed` : ""}${left ? `, ${left} left for next time` : ""}`;
    console.log(`blogs: ${summary}`);
    await endRun(runId, pages.length + same > 0, added, summary);
  } catch (e) { await endRun(runId, false, added, String(e)); throw e; }
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("blogs added", await run()); process.exit(0); }
