import { getGraph } from "@/lib/data";
import type { GraphSources } from "@/lib/graph";

// Where each name and connection on the map comes from, for the phone view (components/SteppedList).
export async function GET() {
  const { nodes, links } = await getGraph();
  const out: GraphSources = { nodes: Object.fromEntries(nodes.map((n) => [n.id, n.source_url])), links: Object.fromEntries(links.map((l) => [l.id, l.source_url])) };
  return Response.json(out);
}
