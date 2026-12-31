// "Only if it changed": sends the validators a server gave last time (ETag, Last-Modified), so an unchanged page or feed
// answers 304 with no body. They live in data/cache/http-seen.json, which the workflows carry from run to run.
// Call done(url) only once everything on the page has been handled, so a run cut short reads the page again next time.
import { REPO } from "../env.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { politeFetch } from "./ingest.ts";

type Seen = { etag?: string; modified?: string };
const file = join(REPO, "data/cache/http-seen.json");
const seen: Record<string, Seen> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
const fresh = new Map<string, Seen>();

/** The response, or null when the server says nothing has changed since the last time done(url) was called. */
export async function ifChanged(url: string): Promise<Response | null> {
  const s = seen[url] ?? {};
  const res = await politeFetch(url, { headers: { ...(s.etag && { "If-None-Match": s.etag }), ...(s.modified && { "If-Modified-Since": s.modified }) } });
  if (res.status === 304) return null;
  if (res.ok) fresh.set(url, { etag: res.headers.get("etag") ?? undefined, modified: res.headers.get("last-modified") ?? undefined });
  return res;
}
export function done(url: string) {
  const f = fresh.get(url);
  if (!f || (!f.etag && !f.modified)) return;
  seen[url] = f;
  mkdirSync(join(REPO, "data/cache"), { recursive: true });
  writeFileSync(file, JSON.stringify(seen));
}
