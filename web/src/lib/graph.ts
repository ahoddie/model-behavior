// The network map's data as it travels to the browser: rows instead of objects, links naming their ends by position, and
// nothing the map does not draw. Sent as page props the full record was 1.4 MB, parsed on the main thread on every page
// that linked to the map; this is about a quarter of that, and only the map asks for it.
import type { GNode, GLink } from "./data";

export const GRAPH_URL = "/api/graph";
// Source addresses are most of the record's bytes, and only the phone view shows them, so it fetches them on its own.
export const GRAPH_SOURCES_URL = "/api/graph/sources";

const TYPES = ["money", "person", "idea", "position"] as const;
type NodeRow = [id: string, type: string, name: string, descriptor: string | null, cluster: string, issues: string[]];
type LinkRow = [id: number, from: number, to: number, type: number, subtype: string | null, amount: number | null, start: string | null, stance: string | null];
export type PackedGraph = { nodes: NodeRow[]; links: LinkRow[] };
export type GraphSources = { nodes: Record<string, string>; links: Record<number, string> };

export function packGraph({ nodes, links }: { nodes: GNode[]; links: GLink[] }): PackedGraph {
  const at = new Map(nodes.map((n, i) => [n.id, i]));
  return {
    nodes: nodes.map((n) => [n.id, n.type, n.name, n.descriptor, n.cluster, n.issues]),
    links: links.flatMap((l) => {
      const from = at.get(l.from), to = at.get(l.to);
      return from === undefined || to === undefined ? [] : [[l.id, from, to, TYPES.indexOf(l.type), l.subtype, l.amount, l.date_start, l.stance] as LinkRow];
    }),
  };
}

export function unpackGraph(g: PackedGraph): { nodes: GNode[]; links: GLink[] } {
  const nodes = g.nodes.map(([id, type, name, descriptor, cluster, issues]) => ({ id, type, name, descriptor, cluster, issues, source_url: "", first_date: null }));
  const links = g.links.map(([id, from, to, type, subtype, amount, date_start, stance]) => ({ id, from: nodes[from].id, to: nodes[to].id, type: TYPES[type], subtype, amount,
    date_start, date_end: null, stance, note: null, source_url: "" }));
  return { nodes, links };
}

export type Graph = ReturnType<typeof unpackGraph>;
// In the browser: one download, kept for as long as the router keeps a page it has fetched, so going back to the map is
// immediate. components/Link starts it when a reader rests on a link to the map; components/MapLoader waits for it.
const KEEP_MS = 5 * 60_000;
let held: { at: number; graph: Promise<Graph> } | null = null;
export function loadGraph(): Promise<Graph> {
  if (held && Date.now() - held.at < KEEP_MS) return held.graph;
  const graph = fetch(GRAPH_URL).then((r) => { if (!r.ok) throw new Error(`map data: ${r.status}`); return r.json() as Promise<PackedGraph>; }).then(unpackGraph);
  held = { at: Date.now(), graph };
  graph.catch(() => { held = null; });
  return graph;
}
