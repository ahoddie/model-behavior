import { pageMeta, pageTitle } from "@/lib/meta";

export const metadata = pageMeta(pageTitle("About"), "What this public record of U.S. AI policy influence covers, where it comes from, and how to report an error.", "/about");

export default function AboutLayout({ children }: LayoutProps<"/about">) { return children; }
