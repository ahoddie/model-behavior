// Posts from the actors' own accounts.
//  Bluesky: daily pull of each tracked handle's feed via the public AppView; `--firehose` subscribes to Jetstream
//           (the filtered Bluesky firehose) for live posts from the tracked DIDs.
//  X: only if X_BEARER_TOKEN is set (API v2 user timelines).
// Bluesky handles come from stmt_handles (only those verified against the account holder's own site or domain; see
// scripts/group-accounts.ts and statements/handles.ts) and from external_ids.bluesky. X: external_ids.x = "username".
// Posts are kept only when they touch AI policy; quotes come from the post text itself.
import "../env.ts";
import { q } from "../../src/lib/db.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO } from "../env.ts";
import { startRun, endRun, politeFetch, sleep } from "../lib/ingest.ts";
import { ingestDocument, tryIngest, POLICY_TERMS } from "../lib/text.ts";

const BSKY = "https://public.api.bsky.app/xrpc";
const postUrl = (handle: string, uri: string) => `https://bsky.app/profile/${handle}/post/${uri.split("/").pop()}`;

// Posts already read, so the model reads each once. SOCIAL_BUDGET_MIN stops a run; the posts left are read next time.
const readFile_ = join(REPO, "data/cache/social-read.json");
const BUDGET_MS = Number(process.env.SOCIAL_BUDGET_MIN ?? 0) * 60_000;
let summary = "";
async function bluesky(nodes: { id: string; external_ids: any }[]) {
  let added = 0, answered = 0, posts = 0, about = 0, left = 0;
  const read = new Set<string>(existsSync(readFile_) ? JSON.parse(readFileSync(readFile_, "utf8")) : []), t0 = Date.now();
  for (const n of nodes) {
    const handle = n.external_ids.bluesky;
    const res = await politeFetch(`${BSKY}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(handle)}&limit=50&filter=posts_no_replies`);
    if (!res.ok) { console.warn(`bluesky ${handle}: ${res.status}`); continue; }
    answered++;
    for (const item of (await res.json()).feed ?? []) {
      const p = item.post;
      if (p.author?.handle !== handle) continue; // skip reposts
      posts++;
      const text: string = p.record?.text ?? "";
      if (!POLICY_TERMS.test(text) || !/\bAI\b|artificial intelligence|\bcompute\b|\bchips?\b/i.test(text)) continue;
      const date = String(p.record?.createdAt ?? p.indexedAt).slice(0, 10);
      if (read.has(p.uri) || Date.parse(date) < Date.now() - 30 * 864e5) continue;
      if (BUDGET_MS && Date.now() - t0 > BUDGET_MS) { left++; continue; }
      about++;
      const got = await tryIngest({ text, url: postUrl(handle, p.uri), date, platform: "Bluesky", kind: "post", only: [n.id], origin: "importer:bluesky" });
      if (got === null) continue; // the model failed on it: tried again next time
      added += got; read.add(p.uri);
      mkdirSync(join(REPO, "data/cache"), { recursive: true });
      writeFileSync(readFile_, JSON.stringify([...read].slice(-10000)));
    }
    await sleep(500);
  }
  summary = `${answered} of ${nodes.length} accounts read, ${posts} posts, ${about} new on AI policy${left ? `, ${left} left for next time` : ""}`;
  if (nodes.length && !answered) throw new Error("no Bluesky account answered");
  return added;
}

async function firehose(nodes: { id: string; external_ids: any }[]) {
  const dids = new Map<string, { id: string; handle: string }>();
  for (const n of nodes) {
    const r = await politeFetch(`${BSKY}/com.atproto.identity.resolveHandle?handle=${n.external_ids.bluesky}`);
    if (r.ok) dids.set((await r.json()).did, { id: n.id, handle: n.external_ids.bluesky });
  }
  const url = `wss://jetstream2.us-east.bsky.network/subscribe?wantedCollections=app.bsky.feed.post&${[...dids.keys()].map((d) => `wantedDids=${d}`).join("&")}`;
  console.log(`jetstream: following ${dids.size} accounts`);
  const ws = new WebSocket(url);
  ws.onmessage = async (ev) => {
    const m = JSON.parse(String(ev.data));
    const who = dids.get(m.did);
    const rec = m.commit?.record;
    if (!who || m.commit?.operation !== "create" || !rec?.text || !POLICY_TERMS.test(rec.text)) return;
    const n = await ingestDocument({ text: rec.text, url: `https://bsky.app/profile/${who.handle}/post/${m.commit.rkey}`, date: rec.createdAt.slice(0, 10),
      platform: "Bluesky", kind: "post", only: [who.id], origin: "importer:bluesky" });
    if (n) console.log(`+${n} from ${who.handle}`);
  };
  await new Promise(() => {}); // run until stopped
}

async function x(nodes: { id: string; external_ids: any }[]) {
  const token = process.env.X_BEARER_TOKEN;
  if (!token) { console.log("x: X_BEARER_TOKEN not set, skipping"); return 0; }
  let added = 0;
  const h = { Authorization: `Bearer ${token}` };
  for (const n of nodes) {
    const u = await politeFetch(`https://api.x.com/2/users/by/username/${n.external_ids.x}`, { headers: h });
    if (!u.ok) continue;
    const uid = (await u.json()).data?.id;
    const t = await politeFetch(`https://api.x.com/2/users/${uid}/tweets?max_results=50&exclude=retweets,replies&tweet.fields=created_at`, { headers: h });
    if (!t.ok) continue;
    for (const tw of (await t.json()).data ?? []) {
      if (!POLICY_TERMS.test(tw.text)) continue;
      added += await tryIngest({ text: tw.text, url: `https://x.com/${n.external_ids.x}/status/${tw.id}`, date: tw.created_at.slice(0, 10), platform: "X",
        kind: "post", only: [n.id], origin: "importer:x" }) ?? 0;
    }
    await sleep(1000);
  }
  return added;
}

export async function run() {
  const bs = await q<{ id: string; external_ids: any }>(
    `SELECT DISTINCT ON (h) id, jsonb_build_object('bluesky', h) AS external_ids FROM (
       SELECT id, external_ids->>'bluesky' AS h FROM nodes WHERE external_ids ? 'bluesky'
       UNION ALL SELECT node_id, handle FROM stmt_handles WHERE platform='bluesky' AND status='verified') a ORDER BY h, id`);
  if (process.argv.includes("--firehose")) return firehose(bs);
  const runId = await startRun("social");
  let added = 0;
  try {
    added += await bluesky(bs);
    added += await x(await q(`SELECT id, external_ids FROM nodes WHERE external_ids ? 'x'`));
    console.log(`social: ${summary}`);
    await endRun(runId, true, added, summary);
  } catch (e) { await endRun(runId, false, added, String(e)); throw e; }
  return added;
}
if (import.meta.url === `file://${process.argv[1]}`) { console.log("social added", await run()); process.exit(0); }
