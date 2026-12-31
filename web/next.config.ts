import type { NextConfig } from "next";

const without = (...keys: string[]) => keys.map((key) => ({ type: "query" as const, key }));
// Shared caches keep these for a while and refresh them in the background; browsers check back each time.
const SHARED = "public, max-age=0, s-maxage=300, stale-while-revalidate=3600";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  devIndicators: false,
  // NEXT_DIST_DIR=.next-verify builds and serves a second copy, so a build can be checked without touching the running site.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheLife: {
    // The record (see cached() in src/lib/data.ts). Readers are always served from cache: an entry older than a minute is
    // refreshed in the background, and it only stops being served after a month without a refresh. Writes clear it by tag.
    // stale stays at 5 minutes: below that, cached content is left out of the shell that links prefetch.
    record: { stale: 300, revalidate: 60, expire: 60 * 60 * 24 * 30 },
  },
  async rewrites() {
    // Each page's plain address goes straight to its prebuilt copy (the v/ folders). An address with one of these keys set
    // goes through src/proxy.ts, which picks the copy for that combination.
    return {
      beforeFiles: [
        { source: "/money", missing: without("from"), destination: "/money/v" },
        { source: "/data", missing: without("view"), destination: "/data/v" },
        { source: "/targets", missing: without("kind", "cycle", "stage", "show", "state", "office", "money"), destination: "/targets/v" },
        { source: "/node/:id", missing: without("tab", "kind", "issue"), destination: "/node/:id/v/_/_/_" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [
      // Logos change only when scripts/logos.ts runs. Without this a browser asked about every icon again on every page.
      { source: "/logos/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }] },
      { source: "/brand/:file*.png", headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }] },
      // Downloads and name lookups each ran a function, and the downloads a full-table read, for every request.
      { source: "/api/export/:table*", headers: [{ key: "Cache-Control", value: SHARED }] },
      { source: "/api/search", headers: [{ key: "Cache-Control", value: SHARED }] },
      { source: "/api/node/:id", headers: [{ key: "Cache-Control", value: SHARED }] },
    ];
  },
  async redirects() {
    // Old links to the map (/?focus=…, /?view=time) still work. The query string is carried over.
    return [
      { source: "/", has: [{ type: "query", key: "focus" }], destination: "/map", permanent: false },
      { source: "/", has: [{ type: "query", key: "view", value: "time" }], destination: "/map", permanent: false },
      // The Stances page is now Statements.
      { source: "/topics", destination: "/statements", permanent: true },
    ];
  },
};

export default nextConfig;
