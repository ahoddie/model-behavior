// A state bill that has no page on the map, but does have groups on record for or against it. Its tile on /targets links
// here. A bill on the map goes to its own page, which carries the same list (components/BillView).
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import BillPositions from "@/components/BillPositions";
import { ItemBar, ItemRail, type RailProps } from "@/components/ItemRail";
import { getBillPositions, positionCounts } from "@/lib/bill-positions";
import { listBills } from "@/lib/data";
import { fmtDate, sourceName, STAGE_LABEL } from "@/lib/format";
import { billNumber, pageMeta, pageTitle } from "@/lib/meta";

const find = async (id: string) => (await listBills()).find((b) => b.id === id);

// The build needs at least one address; every other page is built the first time it is asked for.
export async function generateStaticParams() {
  const ids = Object.keys(await positionCounts()).sort().slice(0, 6);
  return (ids.length ? ids : ["none"]).map((id) => ({ id }));
}

export async function generateMetadata({ params }: PageProps<"/bill/[id]">): Promise<Metadata> {
  const { id } = await params;
  const b = await find(id);
  if (!b) return { title: pageTitle("Not found"), robots: { index: false } };
  return pageMeta(pageTitle(billNumber(b)), `Who is on record on ${billNumber(b)}, ${b.title}`.slice(0, 200), `/bill/${id}`);
}

export default async function BillPage({ params }: PageProps<"/bill/[id]">) {
  const { id } = await params;
  const b = await find(id);
  if (!b) notFound();
  if (b.node_id) permanentRedirect(`/node/${b.node_id}`);
  const positions = await getBillPositions(id);
  const lobbiedOnly = positions?.groups.every((g) => g.standing === "lobbied");
  const heading = lobbiedOnly ? "Who lobbied on this" : "Who took a side";
  const facts = [["Bill", `${b.jurisdiction_name} ${b.identifier}`], ["Session", b.session], ["Author", b.sponsor], ["Introduced", b.introduced_date && fmtDate(b.introduced_date)],
    ["Latest action", b.status_text ? `${b.status_text}${b.status_date ? ` (${fmtDate(b.status_date)})` : ""}` : b.status_date && fmtDate(b.status_date)]].filter(([, v]) => v);
  const rail: RailProps = {
    sections: [{ id: "overview", label: "Overview" }, ...(positions ? [{ id: "record", label: lobbiedOnly ? "Lobbying" : "Positions" }] : [])],
    back: { fallback: "/targets?kind=bills", label: "All bills" }, cite: { title: `${billNumber(b)}: ${b.title}`, path: `/bill/${id}` },
  };
  return (
    <div className="item-page">
      <ItemRail {...rail} />
      <article className="item-main">
        <ItemBar {...rail} />
        <section id="overview" className="bill-top" tabIndex={-1}>
          <h1 className="bill-num">{b.identifier}</h1>
          <p className="bill-title">{b.title}</p>
          <p className="stampwrap"><span className={`stamp${b.stage === "vetoed" || b.stage === "failed" ? " veto" : ""}`}>{STAGE_LABEL[b.stage] ?? b.stage}</span></p>
          <dl className="bill-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            <div><dt>Bill record</dt><dd><a className="ext" href={b.source_url} target="_blank" rel="noreferrer">{sourceName(b.source_url)}</a></dd></div></dl>
        </section>
        <section id="record" tabIndex={-1}>
          <h2 className="sec">{heading}</h2>
          {positions ? <BillPositions data={positions} /> : <p className="para">No positions on record for this bill.</p>}
        </section>
      </article>
    </div>
  );
}
