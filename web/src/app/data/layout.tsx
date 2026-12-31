import { pageMeta, pageTitle } from "@/lib/meta";

// For /data itself; each tab under v/ sets its own.
export const metadata = pageMeta(pageTitle("Open data"), "Download the full record of who tries to influence U.S. AI policy, and read how it is collected, checked, and corrected.", "/data");

export default function DataLayout({ children }: LayoutProps<"/data">) { return children; }
