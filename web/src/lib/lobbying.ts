// Federal bills named in LDA lobbying reports (tables lobbied_bills and lobbying_bill_mentions, db/migrations/221, filled by
// scripts/lobbied-bills.ts). Only bills about AI, or broad ones that can carry AI provisions, are read here, and only
// mentions matched to a bill: rows marked uncertain or unresolved stay in the table.
import { cacheLife, cacheTag } from "next/cache";
import { q } from "./db";

export type LobbyReport = { id: number; period: string; url: string; by: string; amended: boolean };
export type BillLobbyist = { id: string; name: string; byNumber: boolean; reports: LobbyReport[] };
export type LobbiedBill = { id: string; node_id: string | null; identifier: string; title: string; congress: number; stage: string; url: string;
  relevance: "ai" | "vehicle"; byNumber: boolean; reports: LobbyReport[] };

type Raw = { filing_id: number; period: string; filing_url: string; opening: string | null; by_number: boolean };
const SHOWN = `m.match IN ('title','number') AND b.relevance IN ('ai','vehicle')`;
// The importer opens each description with "3rd Quarter - Report. Via FIRM." or "... In-house."
const REPORT = `f.id::int AS filing_id, f.period, f.url AS filing_url, left(f.description, 200) AS opening, (m.match='number') AS by_number`;

// Until the migration has run there is no table to read, and the pages simply leave the lists out.
async function rows<T extends Raw>(sql: string, params: unknown[]): Promise<T[]> {
  try { return await q<T>(sql, params); } catch (e) { if ((e as { code?: string }).code === "42P01") return []; throw e; }
}
// by: the firm that filed it, "In-house", or just "Report" when the stored text doesn't say.
const report = (r: Raw): LobbyReport => ({ id: r.filing_id, period: r.period, url: r.filing_url, amended: / - Amendment\b/i.test(r.opening ?? ""),
  by: r.opening?.match(/\.\sVia ([^|]{2,90}?)\.+\s/)?.[1] ?? (/\.\sIn-house\./.test(r.opening ?? "") ? "In-house" : "Report") });

/** Grouped by key, in the order the rows came. byNumber: no report in the group gave the bill's title. */
function group<T extends Raw>(list: T[], key: (r: T) => string) {
  const out = new Map<string, { first: T; byNumber: boolean; reports: LobbyReport[] }>();
  for (const r of list) {
    const g = out.get(key(r));
    if (g) { g.reports.push(report(r)); g.byNumber &&= r.by_number; } else out.set(key(r), { first: r, byNumber: r.by_number, reports: [report(r)] });
  }
  return [...out.values()];
}

/** Organizations whose reports name the bill on this page, by name. id is the bill's page id; its record id can differ. */
export async function getBillLobbyists(id: string): Promise<BillLobbyist[]> {
  "use cache";
  cacheLife("record");
  cacheTag("record");
  const list = await rows<Raw & { id: string; name: string }>(`SELECT n.id, n.name, ${REPORT}
    FROM lobbying_bill_mentions m JOIN lobbied_bills b ON b.id=m.bill_id JOIN filings f ON f.id=m.filing_id JOIN nodes n ON n.id=m.node_id
    WHERE m.bill_id = coalesce((SELECT x.id FROM bills x WHERE x.node_id=$1), $1) AND ${SHOWN}
    ORDER BY lower(n.name), n.id, f.period DESC, f.id`, [id]);
  return group(list, (r) => r.id).map(({ first, ...g }) => ({ id: first.id, name: first.name, ...g }));
}

/** Bills an organization's reports name: AI bills first, then the most often named. */
export async function getLobbiedBills(nodeId: string): Promise<LobbiedBill[]> {
  "use cache";
  cacheLife("record");
  cacheTag("record");
  const list = await rows<Raw & Omit<LobbiedBill, "byNumber" | "reports">>(`SELECT b.id, x.node_id, b.identifier, b.title, b.congress, b.stage, b.source_url AS url, b.relevance, ${REPORT}
    FROM lobbying_bill_mentions m JOIN lobbied_bills b ON b.id=m.bill_id JOIN filings f ON f.id=m.filing_id LEFT JOIN bills x ON x.id=b.id
    WHERE m.node_id=$1 AND ${SHOWN} ORDER BY b.relevance, b.congress DESC, b.id, f.period DESC, f.id`, [nodeId]);
  return group(list, (r) => r.id).map(({ first: b, ...g }) => ({ id: b.id, node_id: b.node_id, identifier: b.identifier, title: b.title, congress: b.congress,
    stage: b.stage, url: b.url, relevance: b.relevance, ...g })).sort((x, y) => x.relevance.localeCompare(y.relevance) || y.reports.length - x.reports.length);
}
