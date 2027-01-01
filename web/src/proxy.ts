import { NextResponse, type NextRequest } from "next/server";

// /money, /targets, /data and every profile choose what they show from the query string (?from, ?kind, ?view, ?tab…). A page
// that reads the query string is rendered for each request, which kept a reader looking at "Loading the record…" for a second
// or more on every visit. So the query is moved into the path of an internal route (the v/ folder beside each page), where
// each combination is a prebuilt page kept on disk and refreshed from the record like every other page (lib/data, cached()).
// The address in the browser does not change. "_" stands for a parameter that is not set.
const KEYS: Record<string, string[]> = { money: ["from"], targets: ["kind", "cycle", "stage", "show", "state", "office", "money"], data: ["view"], node: ["tab", "kind", "issue"] };
const seg = (v: string | null) => (v ? encodeURIComponent(v) : "_");

export function proxy(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;
  const [, section, id] = pathname.split("/");
  const keys = KEYS[section];
  if (!keys) return NextResponse.next();
  // A query key not listed above (a filter added to a page after this list was written) goes to the live page, which reads
  // the whole query string: slower, but nothing is dropped. Add the key to KEYS (and to the v/ route) to prebuild it.
  // _rsc is the router's own cache-busting key.
  const unknown = [...searchParams.keys()].filter((k) => k !== "_rsc" && !keys.includes(k));
  if (unknown.length) {
    if (process.env.NODE_ENV !== "production") console.warn(`[proxy] ${pathname}: ?${unknown.join(", ?")} not in KEYS; serving the live page`);
    return NextResponse.next();
  }
  const vals = keys.map((k) => searchParams.get(k));
  const base = section === "node" ? `/node/${id}/v` : `/${section}/v`;
  // With nothing set, a section page has its own prebuilt copy with no parameters, so a link to it can be prefetched whole.
  const path = section !== "node" && vals.every((v) => !v) ? base : `${base}/${vals.map(seg).join("/")}`;
  const url = req.nextUrl.clone();
  url.pathname = path;
  return NextResponse.rewrite(url);
}

// Only an address that sets one of those keys comes through here. The plain address of each page, which is nearly every
// visit, is matched to its prebuilt copy by the rewrites in next.config.ts instead: running this function first took longer
// than sending the page. Next reads the matcher at build time, so it is written out; keep it in step with KEYS.
export const config = {
  matcher: [
    { source: "/money", has: [{ type: "query", key: "from" }] },
    { source: "/data", has: [{ type: "query", key: "view" }] },
    { source: "/targets", has: [{ type: "query", key: "kind" }] },
    { source: "/targets", has: [{ type: "query", key: "cycle" }] },
    { source: "/targets", has: [{ type: "query", key: "stage" }] },
    { source: "/targets", has: [{ type: "query", key: "show" }] },
    { source: "/targets", has: [{ type: "query", key: "state" }] },
    { source: "/targets", has: [{ type: "query", key: "office" }] },
    { source: "/targets", has: [{ type: "query", key: "money" }] },
    { source: "/node/:id", has: [{ type: "query", key: "tab" }] },
    { source: "/node/:id", has: [{ type: "query", key: "kind" }] },
    { source: "/node/:id", has: [{ type: "query", key: "issue" }] },
  ],
};
