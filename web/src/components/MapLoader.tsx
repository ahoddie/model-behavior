"use client";
// Fetches the map's data once per visit and hands it to the map. The page itself stays a few kilobytes, so links to it can
// be fetched ahead cheaply; a reader who lands here directly has the data on its way before the scripts run (the preload in
// app/map/page.tsx).
import { useEffect, useState } from "react";
import InfluenceMap from "./InfluenceMap";
import CityLoading from "./CityLoading";
import { loadGraph, type Graph } from "@/lib/graph";

export default function MapLoader() {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    loadGraph().then((g) => { if (live) setGraph(g); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [attempt]);
  if (failed) return <p className="page" role="alert">The map&apos;s data did not load. <button className="linkish" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>Try again</button></p>;
  if (!graph) return <CityLoading page />;
  if (!graph.links.length) return <p className="page">No sourced links are loaded yet. Run <code>pnpm load</code> after the research files land in <code>data/research</code>.</p>;
  return <InfluenceMap nodes={graph.nodes} links={graph.links} />;
}
