import { pageMeta, pageTitle } from "@/lib/meta";

// Covers the prebuilt copies under v/ (src/proxy.ts), one per starting point: all share this address.
export const metadata = pageMeta(pageTitle("Nodes"), "Pick a lab, investor, donor, or PAC and follow its spending and contributions on record, step by step, each with its source.", "/money");

export default function MoneyLayout({ children }: LayoutProps<"/money">) { return children; }
