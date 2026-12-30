import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/brand";

// Crawlers may read the public record, its exports, and the read-only API. The brand page and its asset files are for
// people who are sent the link; review and the refresh endpoint are for running the site.
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: ["/brand", "/review", "/api/revalidate", "/api/search"] }, sitemap: `${SITE_URL}/sitemap.xml` };
}
