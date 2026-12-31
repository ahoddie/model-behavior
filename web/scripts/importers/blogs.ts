// Company blogs and newsrooms (config/feeds.json): RSS feeds, plus index pages for sites without RSS.
// Only posts that touch AI policy are kept; statements are attributed to the publishing company's node.
import { REPO } from "../env.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Parser from "rss-parser";
import { q } from "../../src/lib/db.ts";
import { nodeExists, startRun, endRun, sleep } from "../lib/ingest.ts";
import { done, ifChanged } from "../lib/if-changed.ts";
import { fetchText, tryIngest, POLICY_TERMS } from "../lib/text.ts";

const cfg = JSON.parse(readFileSync(join(REPO, "config/feeds.json"), "utf8"));
const parser = new Parser();
const sinceDays = Number(process.argv.find((a) => a.startsWith("--days="))?.slice(7) ?? 14);
const cutoff = Date.now() - sinceDays * 864e5;

export async function run() {
  const runId = await startRun("blogs");
  let added = 0;
  try {
    const known = new Set((await q<{ url: string }>(`SELECT url FROM feed_items WHERE origin='importer:blogs'`)).map((r) => r.url));
    const pages: string[] = []; let same = 0, failed = 0; // pages that changed, and those that did not
    const posts: { node: string; url: string; date: string }[] = [];
    for (const f of cfg.rss) {
      if (!(await nodeExists(f.node))) continue;
      const res = await ifChanged(f.url);
      if (!res) { same++; continue; }
      const feed = res.ok ? await res.text().then((t) => parser.parseString(t)).catch((e) => { console.warn(`rss ${f.url}: ${e.message}`); return null; })
        : (console.warn(`rss ${f.url}: ${res.status}`), null);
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
      if (!res.ok) continue;
      pages.push(f.url);
      const html = await res.text();
      const re = new RegExp(f.pattern);
      const links = [...new Set([...html.matchAll(/href="([^"#?]+)"/g)].map((m) => m[1]).filter((h) => re.test(h)))].slice(0, 25);
      for (const l of links) posts.push({ node: f.node, url: new URL(l, f.url).toString(), date: "" });
    }
    for (const p of posts) {
      if (known.has(p.url)) continue;
      const page = await fetchText(p.url);
      if (!page || !POLICY_TERMS.test(page.text)) continue;
      // Index pages have no date: take the first date printed on the post.
      const date = p.date || (page.text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, 20\d\d\b/)?.[0] ?? "");
      const iso = date.length === 10 ? date : date ? new Date(date).toISOString().slice(0, 10) : null;
      if (!iso || new Date(iso).getTime() < cutoff) continue;
      const n = await tryIngest({ text: page.text, url: p.url, date: iso, platform: new URL(p.url).hostname.replace(/^www\./, ""), kind: "blog post", only: [p.node], origin: "importer:blogs" });
      if (n === null) failed++; else added += n;
      await sleep(800);
    }
    if (!failed) for (const u of pages) done(u); // after a failure every page is read again next time
    await endRun(runId, true, added, `${pages.length} pages changed, ${same} unchanged, ${posts.length} posts${failed ? `; ${failed} failed` : ""}`);
  } catch (e) { await endRun(runId, false, added, String(e)); throw e; }
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("blogs added", await run()); process.exit(0); }
