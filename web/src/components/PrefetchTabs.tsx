"use client";
// Tab bars whose tabs are separate URLs (Policy, Open data): once the page settles, fetch every tab in full, the same
// fetch a link does when the reader points at it, so a click or tap swaps the tab in with no loading step between.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";

export default function PrefetchTabs({ hrefs }: { hrefs: string[] }) {
  const router = useRouter();
  const key = hrefs.join(" ");
  useEffect(() => {
    const go = () => { for (const h of key.split(" ")) router.prefetch(h, { kind: PrefetchKind.FULL }); };
    const id = "requestIdleCallback" in window ? requestIdleCallback(go, { timeout: 2000 }) : setTimeout(go, 600);
    return () => { if ("cancelIdleCallback" in window) cancelIdleCallback(id as number); clearTimeout(id as number); };
  }, [key, router]);
  return null;
}
