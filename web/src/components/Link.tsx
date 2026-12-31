"use client";
// The site's link. Next's default fetches a visible link's destination ahead of time: for a profile that is one small shell
// every profile shares, but /map, /targets, /statements, /money, and / are each one prebuilt page, so the default would
// download and parse all of them, megabytes, on every visit to any page. Those wait for intent: once the reader rests on,
// focuses, or touches a link, the router fetches that exact page. The top bar's pages get a longer head start (components/WarmNav).
// A link to the page the reader is already on (a tab, a filter, a section) takes the place of the current history entry, so
// the browser's Back always leaves for the page before and never steps through panels.
import NextLink from "next/link";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { loadGraph } from "@/lib/graph";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import type { ComponentProps } from "react";

// How long the pointer must rest on a link before its page is fetched, so sweeping across a list fetches nothing.
const REST_MS = 60;
const sharesShell = (href: unknown) => typeof href === "string" && href.startsWith("/node/");

export default function Link({ onMouseEnter, onMouseLeave, onFocus, onTouchStart, onNavigate, prefetch, ...rest }: ComponentProps<typeof NextLink>) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const intent = () => {
    if (typeof rest.href !== "string" || !rest.href.startsWith("/")) return;
    router.prefetch(rest.href, { kind: PrefetchKind.FULL });
    if (/^\/map(\?|$)/.test(rest.href)) loadGraph().catch(() => {}); // the map's data comes apart from its page
  };
  return (
    <NextLink {...rest} prefetch={prefetch ?? (sharesShell(rest.href) ? "auto" : false)}
      onNavigate={(e) => {
        onNavigate?.(e);
        if (typeof rest.href !== "string" || new URL(rest.href, location.href).pathname !== location.pathname) return;
        e.preventDefault();
        router.replace(rest.href, { scroll: rest.scroll ?? true, transitionTypes: rest.transitionTypes });
      }}
      onMouseEnter={(e) => { clearTimeout(timer.current); timer.current = setTimeout(intent, REST_MS); onMouseEnter?.(e); }}
      onMouseLeave={(e) => { clearTimeout(timer.current); onMouseLeave?.(e); }}
      onFocus={(e) => { intent(); onFocus?.(e); }}
      onTouchStart={(e) => { intent(); onTouchStart?.(e); }} />
  );
}
