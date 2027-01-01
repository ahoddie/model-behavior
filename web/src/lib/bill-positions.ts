// Who took a side on a state AI bill, from the state's own record (table bill_positions, db/migrations/240, filled by
// scripts/importers/state-positions.ts).
import { cacheLife, cacheTag } from "next/cache";
import { q } from "./db";
import { standings, type Group, type PositionRow } from "./bill-sides";

// Until the migration has run there is no table to read, and the pages leave the lists out.
async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  try { return await q<T>(sql, params); } catch (e) { if ((e as { code?: string }).code === "42P01") return []; throw e; }
}
const COLS = `p.bill_id, p.org_key, p.org_name, p.node_id, n.name AS node_name, p.position, p.first_date::text AS first, p.last_date::text AS last, p.source, p.source_url AS url`;

export type BillPositionsData = { source: string; groups: Group[] };
/** id: a bill's page id on the map, or its record id. Null when the state records nothing on it. */
export async function getBillPositions(id: string): Promise<BillPositionsData | null> {
  "use cache";
  cacheLife("record");
  cacheTag("record");
  const list = await rows<PositionRow>(`SELECT ${COLS} FROM bill_positions p JOIN bills b ON b.id=p.bill_id LEFT JOIN nodes n ON n.id=p.node_id WHERE b.node_id=$1 OR b.id=$1`, [id]);
  return list.length ? { source: list[0].source, groups: standings(list) } : null;
}

export type PositionCount = [support: number, oppose: number, all: number];
/** For each bill with positions: groups in support, groups opposed, and groups on record in any way. */
export async function positionCounts(): Promise<Record<string, PositionCount>> {
  "use cache";
  cacheLife("record");
  cacheTag("record");
  const by = new Map<string, PositionRow[]>();
  for (const r of await rows<PositionRow & { bill_id: string }>(`SELECT ${COLS} FROM bill_positions p LEFT JOIN nodes n ON n.id=p.node_id`)) by.set(r.bill_id, [...(by.get(r.bill_id) ?? []), r]);
  return Object.fromEntries([...by].map(([id, list]) => { const g = standings(list); return [id, [g.filter((x) => x.standing === "support").length, g.filter((x) => x.standing === "oppose").length, g.length]]; }));
}
