"use client";
// Back, named for where it goes. It returns to the page the reader came from on this site and says that page's name
// ("Anthropic", "Policy"); opened from elsewhere (a shared link, a new tab), it goes to the item's list ("All bills").
// Page names come from PageNames (in the layout), which notes each page's title as the reader moves through the site.
import { useSyncExternalStore } from "react";
import { NAV } from "./MainNav";

// The last history entry that is a different page, when that page is on this site: "<steps> <path>". Entries for other tabs or
// sections of this same page are passed over. The Navigation API sees in-app moves too; the referrer only sees full loads.
function previousOnSite(): string | null {
  try {
    const nav = (window as any).navigation;
    if (nav?.entries && nav.currentEntry) {
      const entries = nav.entries(), here = nav.currentEntry.index;
      for (let i = here - 1; i >= 0; i--) {
        if (!entries[i].url) return null;
        const u = new URL(entries[i].url);
        if (u.origin !== location.origin) return null;
        if (u.pathname !== location.pathname) return `${here - i} ${u.pathname}${u.search}`;
      }
      return null;
    }
    if (document.referrer && history.length > 1) {
      const u = new URL(document.referrer);
      return u.origin === location.origin && u.pathname !== location.pathname ? `1 ${u.pathname}${u.search}` : null;
    }
  } catch {}
  return null;
}

export const PAGE_NAMES_KEY = "mb:page-names";
function nameFor(path: string): string | null {
  const section = NAV.find(([href]) => path === href || path.startsWith(`${href}?`) || path.startsWith(`${href}/`));
  if (section && !path.startsWith("/node/")) return section[1];
  if (path === "/" || path.startsWith("/?")) return "Home";
  try {
    const names = JSON.parse(sessionStorage.getItem(PAGE_NAMES_KEY) ?? "{}") as Record<string, string>;
    const key = path.split("#")[0];
    return names[key] ?? names[key.split("?")[0]] ?? null;
  } catch { return null; }
}

// History and the page names don't announce changes; reading them once per render is enough.
const noSubscribe = () => () => {};

export default function BackButton({ fallback, fallbackLabel, icon }: { fallback: string; fallbackLabel: string; icon?: boolean }) {
  // Server render and first paint say where the fallback goes; once the browser knows the history, the name follows it.
  const found = useSyncExternalStore(noSubscribe, previousOnSite, () => null);
  const [steps, path] = found?.split(" ") ?? [];
  const prev = path ? { steps: Number(steps), name: nameFor(path) } : null;
  const label = prev ? prev.name ?? "Back" : fallbackLabel;
  return (
    <a className={`back${icon ? " icon" : ""}`} href={fallback} aria-label={icon ? `Back to ${label === "Back" ? "the previous page" : label}` : undefined}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        if (prev) { e.preventDefault(); history.go(-prev.steps); }
      }}>
      <span className="arr" aria-hidden>←</span>{!icon && <span>{label}</span>}
    </a>
  );
}
