import { unmappedBills, billJurisdictionCounts } from "@/lib/data";

// One place's public bill records that are not on the map, as the rows the Policy page draws (components/BillRecords). The
// page carries each place's first dozen; the rest come from here when a reader opens the list. The documented API is
// /api/v1/bills.
export async function generateStaticParams() {
  return (await billJurisdictionCounts()).map((j) => ({ place: j.jurisdiction }));
}

export async function GET(_req: Request, ctx: RouteContext<"/api/bills/[place]">) {
  const rows = await unmappedBills((await ctx.params).place);
  return rows.length ? Response.json(rows) : Response.json({ error: "not found" }, { status: 404 });
}
