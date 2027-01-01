import type { MetadataRoute } from "next";
import { positionCounts } from "@/lib/bill-positions";
import { listBills } from "@/lib/data";
import { SITE_URL } from "@/lib/brand";
import { getModified, getRecordDates, nodePath } from "@/lib/meta";

// Every public page. Dates are when the record behind the page last changed; a page with no such date (About, Methodology)
// gives none. Left out: /brand, /review, /search, and the API.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [d, nodes, filed, bills] = await Promise.all([getRecordDates(), getModified(), positionCounts(), listBills({ onMap: false })]);
  const page = (path: string, at?: string | null) => ({ url: `${SITE_URL}${path}`, ...(at && { lastModified: at }) });
  return [
    page("/", d.record), page("/map", d.record), page("/money", d.record), page("/statements", d.statements),
    page("/targets", d.record), page("/targets?kind=rules", d.record), page("/targets?kind=elections", d.record), page("/targets?kind=lobbied", d.record), page("/targets/elections", d.record),
    page("/data", d.record), page("/data?view=methodology"), page("/data?view=corrections", d.corrections), page("/about"),
    ...Object.entries(nodes).map(([id, at]) => page(nodePath(id), at)),
    ...bills.filter((b) => filed[b.id]).map((b) => page(`/bill/${b.id}`, d.record)),
  ];
}
