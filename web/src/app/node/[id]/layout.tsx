import type { Metadata } from "next";
import { Suspense } from "react";
import JsonLd from "@/components/JsonLd";
import { getNodeMeta, nodeJsonLd, nodePath, pageMeta, pageTitle } from "@/lib/meta";

// Title, description, and canonical address for every profile, from its record. It covers the prebuilt copies under v/ too
// (src/proxy.ts), so a profile's tabs and filters all point search engines at the one address.
export async function generateMetadata({ params }: LayoutProps<"/node/[id]">): Promise<Metadata> {
  const { id } = await params;
  const m = await getNodeMeta(id);
  // The page itself answers an unknown id: a redirect if the profile was merged, else not found.
  if (!m) return { title: pageTitle("Not found"), robots: { index: false } };
  return pageMeta(m.title, m.description, nodePath(id), true);
}

// The id is read inside the boundary, so the shell shared by every profile link stays free of it (see v/).
export default function NodeLayout({ children, params }: LayoutProps<"/node/[id]">) {
  return <>{children}<Suspense fallback={null}><NodeData params={params} /></Suspense></>;
}

async function NodeData({ params }: { params: LayoutProps<"/node/[id]">["params"] }) {
  const m = await getNodeMeta((await params).id);
  return m && <JsonLd data={nodeJsonLd(m)} />;
}
