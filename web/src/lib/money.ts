import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { q } from "./db";

// Where the first-hop money on the homepage goes, by what the recipient is for. The PAC sorting comes from
// config/pac-focus.json through the pac_totals table (db/migrations/230), which scripts/importers/fec-bulk.ts fills.
export type Kind = "ai" | "crypto" | "general" | "think_tank" | "other";
export type Recipient = { id: string; name: string; kind: Kind; total: number; givers: number; top_givers: string };
export type MoneySplit = { total: number; by: { kind: Kind; total: number; n: number }[]; recipients: Recipient[]; aiGivers: { id: string; name: string; total: number; recipients: number }[] };

// The same givers as getHome in data.ts: the first hop only, credited to whoever gave it.
const GIVERS = `('lab','person','investor','funder')`;

/** Null until the PACs are sorted, so the page can fall back to the plain charts. */
export async function moneySplit(): Promise<MoneySplit | null> {
  "use cache";
  cacheLife("record"); cacheTag("record");
  const [t] = await q<{ ok: boolean }>(`SELECT to_regclass('pac_totals') IS NOT NULL AS ok`);
  if (!t?.ok) return null;
  const [any] = await q<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM pac_totals) AS ok`);
  if (!any?.ok) return null;
  // A sorted group keeps its focus whatever its type: two AI-focused groups on the PAC list are nonprofits.
  const rows = await q<{ from_id: string; from_name: string; to_id: string; to_name: string; kind: Kind; total: number }>(`
    WITH focus AS (SELECT DISTINCT ON (node_id) node_id, focus FROM pac_totals ORDER BY node_id, cycle DESC)
    SELECT f.id AS from_id, f.name AS from_name, t.id AS to_id, t.name AS to_name,
      CASE WHEN p.focus IS NOT NULL THEN p.focus WHEN t.type IN ('pac','lawmaker') THEN 'general' WHEN t.type='think_tank' THEN 'think_tank' ELSE 'other' END AS kind,
      sum(l.amount)::float8 AS total
    FROM links_shown l JOIN nodes f ON f.id=l.from_id JOIN nodes t ON t.id=l.to_id LEFT JOIN focus p ON p.node_id=t.id
    WHERE l.type='money' AND l.amount > 0 AND f.type IN ${GIVERS} GROUP BY f.id, t.id, p.focus ORDER BY total DESC`);
  const kinds = new Map<Kind, { total: number; ids: Set<string> }>();
  const to = new Map<string, Recipient & { names: string[] }>(), ai = new Map<string, { id: string; name: string; total: number; recipients: number }>();
  for (const r of rows) {
    const k = kinds.get(r.kind) ?? { total: 0, ids: new Set<string>() };
    k.total += r.total; k.ids.add(r.to_id); kinds.set(r.kind, k);
    const x = to.get(r.to_id) ?? { id: r.to_id, name: r.to_name, kind: r.kind, total: 0, givers: 0, top_givers: "", names: [] };
    x.total += r.total; x.givers++; x.names.push(r.from_name); to.set(r.to_id, x);
    if (r.kind === "ai") { const g = ai.get(r.from_id) ?? { id: r.from_id, name: r.from_name, total: 0, recipients: 0 }; g.total += r.total; g.recipients++; ai.set(r.from_id, g); }
  }
  return {
    total: rows.reduce((n, r) => n + r.total, 0),
    by: [...kinds].map(([kind, v]) => ({ kind, total: v.total, n: v.ids.size })),
    recipients: [...to.values()].sort((a, b) => b.total - a.total).map(({ names, ...r }) => ({ ...r, top_givers: names.slice(0, 3).join(", ") })),
    aiGivers: [...ai.values()].sort((a, b) => b.total - a.total),
  };
}
