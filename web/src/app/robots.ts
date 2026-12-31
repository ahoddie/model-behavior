import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/brand";

// Crawlers may read the public record, its exports, and the read-only API. The brand page, its asset files, and
// the health page are for people who follow a link to them; review and the refresh endpoint are for running the site.
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: ["/brand", "/health", "/review", "/api/revalidate", "/api/search"] }, sitemap: `${SITE_URL}/sitemap.xml` };
}
