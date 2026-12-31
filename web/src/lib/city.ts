import { cacheLife, cacheTag } from "next/cache";
import { q } from "@/lib/db";

export type CityTower = { id: string; name: string; total: number; n: number };
export type CityData = { givers: CityTower[]; recipients: CityTower[]; pairs: { f: string; t: string; amount: number }[] };

// The homepage's money city: the eight largest givers, the eight largest recipients, and what passed between them.
export async function getCity(): Promise<CityData> {
  "use cache";
  cacheLife("record"); cacheTag("record");
  const pair = `pair AS (SELECT l.from_id AS f, l.to_id AS t, sum(l.amount)::float8 AS amount FROM links_shown l JOIN nodes n ON n.id=l.from_id
    WHERE l.type='money' AND l.amount > 0 AND n.type IN ('lab','person','investor','funder') GROUP BY 1, 2)`;
  const top = (k: "f" | "t") => `(SELECT ${k} AS id, sum(amount) AS total, count(*)::int AS n FROM pair GROUP BY 1 ORDER BY 2 DESC LIMIT 8)`;
  const side = (k: "f" | "t") => q<CityTower>(`WITH ${pair} SELECT n.id, n.name, x.total, x.n FROM ${top(k)} x JOIN nodes n ON n.id=x.id ORDER BY x.total DESC`);
  const [givers, recipients, pairs] = await Promise.all([side("f"), side("t"),
    q<{ f: string; t: string; amount: number }>(`WITH ${pair} SELECT f, t, amount FROM pair WHERE f IN (SELECT id FROM ${top("f")} a) AND t IN (SELECT id FROM ${top("t")} b)`)]);
  return { givers, recipients, pairs };
}
