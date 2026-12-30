import { pageMeta, pageTitle } from "@/lib/meta";

// The Policy page as it opens, on its Bills tab. The other tabs set their own in v/[kind].
export const metadata = pageMeta(pageTitle("Policy", "AI bills"), "Public AI bills in Congress and the states, by stage, with the groups and people on record for and against them.", "/targets");

export default function TargetsLayout({ children }: LayoutProps<"/targets">) { return children; }
