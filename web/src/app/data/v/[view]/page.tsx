import type { Metadata } from "next";
import { Suspense } from "react";
import OpenData from "../../page";
import Loading from "../../loading";
import { pageMeta, pageTitle } from "@/lib/meta";

// /data?view=…, one prebuilt page per tab (src/proxy.ts moves ?view into the path; the address does not change).
export function generateStaticParams() {
  return ["download", "methodology", "corrections"].map((view) => ({ view }));
}

// Methodology and Corrections are their own pages to a search engine; Download keeps the layout's address, /data.
const TABS: Record<string, [string, string]> = {
  methodology: ["Methodology", "Where the record comes from, what each section counts, how statements are read, and what the checks do and do not confirm."],
  corrections: ["Corrections", "Every logged correction to a published fact, with its date and source."],
};
export async function generateMetadata({ params }: PageProps<"/data/v/[view]">): Promise<Metadata> {
  const { view } = await params;
  const tab = TABS[view];
  return tab ? pageMeta(pageTitle(tab[0]), tab[1], `/data?view=${view}`) : {};
}

// The params are read inside the boundary, so the shell every /data?view= link shares holds only the loading line (Partial
// Prefetching requires it). A prebuilt tab still arrives whole.
export default function DataView({ params }: PageProps<"/data/v/[view]">) {
  return <Suspense fallback={<Loading />}><View params={params} /></Suspense>;
}

async function View({ params }: { params: PageProps<"/data/v/[view]">["params"] }) {
  const { view } = await params;
  return <OpenData params={Promise.resolve({})} searchParams={Promise.resolve(view === "_" ? {} : { view })} />;
}
