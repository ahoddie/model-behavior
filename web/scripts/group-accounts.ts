// Finds the Bluesky accounts of the groups on the site, for scripts/importers/social.ts. An account counts only when the
// group's own website proves it: the handle is the site's domain (Bluesky checks that), or the homepage links to it.
// A matching display name is never enough. Prints what it finds; --apply saves to stmt_handles.
import "./env.ts";
import { pool, q } from "../src/lib/db.ts";
import { politeFetch, sleep } from "./lib/ingest.ts";

const apply = process.argv.includes("--apply");
const API = "https://public.api.bsky.app/xrpc";
const SHARED = /(^|\.)(gov|wikipedia\.org|wikimedia\.org|fec\.gov|x\.com|twitter\.com|facebook\.com|linkedin\.com|youtube\.com|substack\.com|medium\.com|crunchbase\.com|bsky\.app)$/i;
const profile = async (actor: string) => { const r = await politeFetch(`${API}/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`); return r.ok ? r.json() as Promise<{ did: string; handle: string; displayName?: string; followersCount?: number; postsCount?: number }> : null; };

const groups = await q<{ id: string; name: string; sites: string[] }>(`
  SELECT n.id, n.name, array_remove(array_agg(DISTINCT u), NULL) AS sites FROM nodes n
  LEFT JOIN LATERAL (SELECT f.url::text AS u FROM facts f WHERE f.node_id=n.id AND f.label='Website' UNION SELECT n.logo_source_url::text) s ON true
  WHERE n.type IN ('lab','think_tank','nonprofit','funder','investor','pac')
    AND NOT n.external_ids ? 'bluesky' AND NOT EXISTS (SELECT 1 FROM stmt_handles h WHERE h.node_id=n.id AND h.platform='bluesky' AND h.status='verified')
  GROUP BY n.id, n.name ORDER BY n.id`);
let found = 0;
for (const g of groups) {
  const hosts = [...new Set(g.sites.map((u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } }).filter((h) => h && !SHARED.test(h)))];
  for (const host of hosts) {
    let via = `https://${host}/`, p = await profile(host);
    if (!p) {
      const res = await politeFetch(via, { signal: AbortSignal.timeout(20_000) }, 1);
      const html = res.ok ? await res.text().catch(() => "") : "";
      const links = [...new Set([...html.matchAll(/https?:\/\/(?:www\.)?bsky\.app\/profile\/([A-Za-z0-9._:-]+)/g)].map((m) => m[1].toLowerCase()))];
      if (links.length === 1) { via = res.url || via; p = await profile(links[0]); } // several accounts: whose is whose is not certain
    }
    if (!p?.postsCount) { await sleep(300); continue; }
    found++;
    console.log(`${g.id} | ${g.name} | @${p.handle} "${p.displayName ?? ""}" ${p.followersCount} followers, ${p.postsCount} posts | ${via}`);
    if (apply) await pool.query(`INSERT INTO stmt_handles (node_id, platform, handle, did, status, verified_via, verified_at, followers) VALUES ($1,'bluesky',$2,$3,'verified',$4,now(),$5)
      ON CONFLICT (node_id, platform, handle) DO UPDATE SET did=$3, status='verified', verified_via=$4, verified_at=now(), followers=$5`, [g.id, p.handle, p.did, via, p.followersCount ?? null]);
    break;
  }
}
console.log(`${found} accounts found for ${groups.length} groups${apply ? "" : " (nothing saved; add --apply)"}`);
await pool.end();
