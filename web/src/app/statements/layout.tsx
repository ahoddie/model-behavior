import { pageMeta, pageTitle } from "@/lib/meta";

export const metadata = pageMeta(pageTitle("Statements"), "Open questions in AI policy, and who agrees or disagrees with each, with quotes and links to where they said it.", "/statements");

export default function StatementsLayout({ children }: LayoutProps<"/statements">) { return children; }
