import MapLoader from "@/components/MapLoader";
import { GRAPH_URL } from "@/lib/graph";
import { pageMeta, pageTitle } from "@/lib/meta";

export const metadata = pageMeta(pageTitle("Network map"), "A map of who gives money, who receives it, and which AI bills, races, and agencies it reaches. Every line links to its source.", "/map");

// Fully prebuilt: the page reads nothing from the request. The opening view and focus (?view=time, ?focus=id) are applied
// in the browser by InfluenceMap, so every /map link is served the same static file. The record is not in it: MapLoader
// fetches that from /api/graph.
export default function MapPage() {
  return (
    <>
      <link rel="preload" as="fetch" href={GRAPH_URL} crossOrigin="anonymous" />
      <div className="home-head">
        <h1>Who shapes AI policy?</h1>
        <p>Follow the Valley&apos;s labs, investors, and tech leaders on the left through the PACs, think tanks, and filings in the middle to the elections, bills, and rules they fund.</p>
      </div>
      <MapLoader />
    </>
  );
}
