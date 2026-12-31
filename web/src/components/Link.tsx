"use client";
// The site's link. A link in view prefetches its destination's prebuilt shell (the Next default). Once the reader points at,
// focuses or touches it, the router also fetches that exact page, so the click swaps it in with no loading state and no
// request. Doing that for every visible link would cost a server render per link; doing it on intent costs one.
// A link to the page the reader is already on (a tab, a filter, a section) takes the place of the current history entry, so
// the browser's Back always leaves for the page before and never steps through panels.
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import type { ComponentProps } from "react";

export default function Link({ onMouseEnter, onFocus, onTouchStart, onNavigate, ...rest }: ComponentProps<typeof NextLink>) {
  const router = useRouter();
  const intent = () => { if (typeof rest.href === "string" && rest.href.startsWith("/")) router.prefetch(rest.href, { kind: PrefetchKind.FULL }); };
  return (
    <NextLink {...rest}
      onNavigate={(e) => {
        onNavigate?.(e);
        if (typeof rest.href !== "string" || new URL(rest.href, location.href).pathname !== location.pathname) return;
        e.preventDefault();
        router.replace(rest.href, { scroll: rest.scroll ?? true, transitionTypes: rest.transitionTypes });
      }}
      onMouseEnter={(e) => { intent(); onMouseEnter?.(e); }}
      onFocus={(e) => { intent(); onFocus?.(e); }}
      onTouchStart={(e) => { intent(); onTouchStart?.(e); }} />
  );
}
