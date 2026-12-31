"use client";
// Gets the top bar's pages ready before a click, so it swaps the page in with no loading step. The small ones (about 140 KB
// together, before compression) are fetched once the page settles. Policy, Statements, the homepage, and the map's data are
// larger, so they wait until the pointer reaches the top bar, which leaves time to finish before the click. A page that is
// already in the router's cache is not fetched again.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { loadGraph } from "@/lib/graph";
import PrefetchTabs from "./PrefetchTabs";

const LIGHT = ["/map", "/money", "/data", "/about"];
const HEAVY = ["/targets", "/statements", "/"];

export default function WarmNav() {
  const router = useRouter();
  useEffect(() => {
    const bar = document.querySelector(".masthead");
    const warm = () => {
      if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
      for (const h of HEAVY) router.prefetch(h, { kind: PrefetchKind.FULL });
      loadGraph().catch(() => {}); // the map asks again, and says so, if this fails
    };
    bar?.addEventListener("pointerenter", warm);
    return () => bar?.removeEventListener("pointerenter", warm);
  }, [router]);
  return <PrefetchTabs hrefs={LIGHT} />;
}
