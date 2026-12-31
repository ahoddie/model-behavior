import { getGraph } from "@/lib/data";
import { packGraph } from "@/lib/graph";

// The network map's data (components/MapLoader), prebuilt and refreshed with the record like a page.
export async function GET() {
  return Response.json(packGraph(await getGraph()));
}
