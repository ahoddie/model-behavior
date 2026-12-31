// Fetch a page and reduce it to readable text; run extraction; store pending feed items.
import { q } from "../../src/lib/db.ts";
import { extract } from "./extract.ts";
import { insertFeed, politeFetch } from "./ingest.ts";
import { LlmRateLimited } from "./llm.ts";

export function htmlToText(html: string): string {
  const body = html.match(/<article[\s\S]*?<\/article>/i)?.[0] ?? html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? html;
  return body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<nav[\s\S]*?<\/nav>|<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<\/(p|div|h\d|li|br)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, h, d) => { const c = h ? parseInt(h, 16) : Number(d); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : " "; })
    .replace(/&nbsp;|\u00a0/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;|&[lr]squo;/g, "’").replace(/&ldquo;/g, "“").replace(/&rdquo;/g, "”")
    .replace(/&[a-z#0-9]+;/g, " ").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

export async function fetchText(url: string): Promise<{ text: string; finalUrl: string } | null> {
  try {
    const res = await politeFetch(url, { redirect: "follow", signal: AbortSignal.timeout(30000) } as RequestInit);
    if (!res.ok || !/html|text/.test(res.headers.get("content-type") ?? "")) return null;
    return { text: htmlToText(await res.text()), finalUrl: res.url };
  } catch { return null; }
}

let cache: { cands: { id: string; name: string; type: string }[]; targets: { id: string; name: string }[] } | null = null;
export async function candidates() {
  cache ??= {
    cands: await q(`SELECT id, name, type FROM nodes WHERE type NOT IN ('bill','race','rule','lawmaker','agency')`),
    targets: await q(`SELECT id, name FROM nodes WHERE type IN ('bill','race','rule')`),
  };
  return cache;
}

/**
 * The parts of a document around some places in it, plus its opening, in order. The model reads these and not the whole
 * page: on a GitHub runner a full article takes it more than five minutes, and these about one.
 */
function around(text: string, places: [number, number][], pad: number, max = 6000): string {
  const spans: [number, number][] = [[0, Math.min(300, text.length)]];
  for (const [from, to] of places.sort((a, b) => a[0] - b[0])) {
    // Widened to the nearest space, so no word is cut in half.
    const a = Math.max(0, text.lastIndexOf(" ", Math.max(0, from - pad))), z = text.indexOf(" ", to + pad);
    const last = spans.at(-1)!, end = z < 0 ? text.length : z;
    if (a <= last[1]) last[1] = Math.max(last[1], end); else spans.push([a, end]);
  }
  let out = "";
  for (const [a, z] of spans) { const part = text.slice(a, z).trim(); if (out && out.length + part.length > max) break; out += (out ? "\n…\n" : "") + part.slice(0, max); }
  return out;
}

/**
 * Who a document might be quoting, and the passages where: people and groups on the site whose full name is in it and who
 * are named (a person's last name counts) within 300 characters of a quotation of five words or more. Reading takes the
 * model a minute or more on a CPU, so articles that only mention someone are left out here.
 */
export async function quoted(text: string): Promise<{ ids: string[]; passages: string }> {
  const { cands } = await candidates();
  text = text.slice(0, 40000);
  const quotes = [...text.matchAll(/[“"]([^”"\n]{25,400})[”"]/g)].filter((m) => m[1].trim().split(/\s+/).length >= 5)
    .map((m) => ({ at: [m.index, m.index + m[0].length] as [number, number], near: text.slice(Math.max(0, m.index - 300), m.index + m[0].length + 300) }));
  const ids: string[] = [], places = new Set<[number, number]>();
  if (quotes.length) for (const c of cands) {
    const full = c.name.replace(/\s*\(.*?\)/g, "").trim();
    if (!text.includes(full)) continue;
    const last = full.split(" ").at(-1)!;
    const lastRx = c.type === "person" && last.length > 2 ? new RegExp(`\\b${last.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) : null;
    const mine = quotes.filter((s) => s.near.includes(full) || lastRx?.test(s.near));
    if (mine.length) { ids.push(c.id); for (const m of mine) places.add(m.at); }
  }
  return { ids, passages: ids.length ? around(text, [...places], 300) : "" };
}

/** Whether a quotation has this speaker's name (a person's last name counts) within 300 characters of it. */
export function nameNear(text: string, quote: string, who: { name: string; type: string }): boolean {
  const flat = (t: string) => t.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ");
  const t = flat(text), at = t.indexOf(flat(quote).trim()), full = flat(who.name.replace(/\s*\(.*?\)/g, "")).trim();
  if (at < 0) return false;
  const near = t.slice(Math.max(0, at - 300), at) + " | " + t.slice(at + quote.length, at + quote.length + 300);
  return near.includes(full) || (who.type === "person" && near.includes(full.split(" ").at(-1)!));
}

/** The passages of a post that touch policy, for a post written by the group itself. */
export function policyPassages(text: string): string {
  return around(text, [...text.matchAll(new RegExp(POLICY_TERMS.source, "gi"))].map((m) => [m.index, m.index + m[0].length]), 350);
}

/** Extract statements from a document and store them as pending. `only` restricts speakers (e.g. a post's author). */
export async function ingestDocument(opts: { text: string; url: string; date: string; platform: string; kind: string; only?: string[]; origin: string; requireQuote?: boolean }) {
  const { cands, targets } = await candidates();
  // A speaker is a candidate only if the document names them in full; a last word like "AI" matches almost anything.
  const pool = opts.only ? cands.filter((c) => opts.only!.includes(c.id)) : cands.filter((c) => opts.text.includes(c.name.replace(/\s*\(.*?\)/g, "").trim()));
  if (!pool.length) return 0;
  let n = 0;
  for (const x of await extract(opts.text, pool, targets)) {
    // News items need the speaker's own words: a paraphrase-only summary is a reporter's reading, not a statement.
    if (opts.requireQuote && !x.excerpt) continue;
    // And their name must be near those words: the model sometimes gives a reporter's line, or someone else's, to a company named elsewhere.
    if (opts.requireQuote && !nameNear(opts.text, x.excerpt!, cands.find((c) => c.id === x.node)!)) continue;
    // The same quote syndicated across papers is one statement: keep the first copy, whatever its status now.
    if (x.excerpt && (await q(`SELECT 1 FROM feed_items WHERE node_id=$1 AND regexp_replace(lower(excerpt), '[^a-z0-9]+', '', 'g') = regexp_replace(lower($2), '[^a-z0-9]+', '', 'g') LIMIT 1`, [x.node, x.excerpt])).length) continue;
    if (await insertFeed({ node: x.node, date: opts.date, kind: opts.kind, excerpt: x.excerpt, summary: x.summary, url: opts.url, platform: opts.platform,
      issues: x.issues, stance: x.stance, target: x.target }, opts.origin, "pending")) n++;
  }
  return n;
}

let failuresInARow = 0;
/**
 * ingestDocument, but one document the model fails on (a timeout, invalid output) returns null instead of ending the run.
 * Three in a row means the model itself is down, so that still throws.
 */
export async function tryIngest(opts: Parameters<typeof ingestDocument>[0]): Promise<number | null> {
  try {
    const n = await ingestDocument(opts);
    failuresInARow = 0;
    return n;
  } catch (e) {
    if (e instanceof LlmRateLimited || ++failuresInARow >= 3) throw e;
    console.warn(`skipped ${opts.url}: ${(e as Error).message}`);
    return null;
  }
}

// An article must be about AI, not just name someone who works in it (the Huang board coverage, stock news, outages).
export const AI_TERMS = /\b(artificial intelligence|A\.I\.|AI|chatbots?|frontier models?|large language models?|generative)\b/;
export const POLICY_TERMS = /\b(regulat|legislat|congress|senate|bill|SB ?\d+|AB ?\d+|RAISE Act|preempt|moratorium|policy|lawmaker|governor|executive order|export control|safety institute|super PAC|lobby|federal|state law)/i;
