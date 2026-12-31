import type { Metadata } from "next";
import { Suspense } from "react";
import Targets from "../../../page";
import Loading from "../../../loading";
import { pageMeta, pageTitle } from "@/lib/meta";

// /targets?kind=…&cycle=…&stage=…, one prebuilt page per combination (src/proxy.ts moves the query into the path; the
// address does not change). The segments after the tab follow FILTERS in order; "_" is a parameter that is not set.
// Each tab with no filter is built ahead of time; filtered views are built on their first visit and kept on disk.
const FILTERS = ["cycle", "stage", "show", "state", "office", "money"];

export function generateStaticParams() {
  return ["bills", "rules", "elections", "lobbied"].map((kind) => ({ kind, rest: FILTERS.map(() => "_") }));
}

// Each tab is its own page to a search engine; its filtered views point back to it. Bills keeps the layout's address, /targets.
const TABS: Record<string, [string, string]> = {
  rules: ["AI executive orders and rules", "Executive orders and federal rules on AI, with the groups and people on record for and against them."],
  elections: ["Elections", "Federal races where AI-focused groups spent money, by seat, with the amounts for and against each candidate."],
  lobbied: ["Agencies and offices engaged", "The federal agencies and offices named in lobbying filings on this site, with the number of organizations and filings for each."],
};
export async function generateMetadata({ params }: PageProps<"/targets/v/[kind]/[...rest]">): Promise<Metadata> {
  const { kind } = await params;
  const tab = TABS[kind];
  return tab ? pageMeta(pageTitle("Policy", tab[0]), tab[1], `/targets?kind=${kind}`) : {};
}

// The params are read inside the boundary, so the shell every filtered /targets link shares holds only the loading line
// (Partial Prefetching requires it). A prebuilt view still arrives whole.
export default function TargetsView({ params }: PageProps<"/targets/v/[kind]/[...rest]">) {
  return <Suspense fallback={<Loading />}><View params={params} /></Suspense>;
}

async function View({ params }: { params: PageProps<"/targets/v/[kind]/[...rest]">["params"] }) {
  const { kind, rest } = await params;
  const sp: Record<string, string> = {};
  if (kind !== "_") sp.kind = kind;
  FILTERS.forEach((k, i) => { const v = rest[i]; if (v && v !== "_") sp[k] = decodeURIComponent(v); });
  return <Targets params={Promise.resolve({})} searchParams={Promise.resolve(sp)} />;
}
