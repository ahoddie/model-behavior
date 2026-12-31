// Whether two sources are talking about the same state bill. Bill numbers alone are not enough: states start over at 1 for
// each session, name sessions differently, and hold special sessions with their own HB 1. So the number, the chamber, the
// years, and the kind of session must agree, and then the title or the date it was introduced must agree too.
export type BillFace = { st: string; identifier: string; years: [number, number]; special: boolean; title: string; introduced: string | null };

/** State, chamber, and number, however the state writes it: "HB26-1008", "HB 26-1008", and "HB 1008" are one bill. */
export function billKey(st: string, identifier: string): string {
  const s = identifier.toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const n = (st === "co" || st === "dc" ? s.replace(/^([A-Z]+)-?\d\d[A-Z]?-/, "$1") : s).match(/(\d+)(?!.*\d)/)?.[1] ?? s;
  // Puerto Rico's own prefixes: Proyecto de la Cámara and Proyecto del Senado.
  return `${st}|${/^[HA]/.test(s) || (st === "pr" && /^PC/.test(s)) ? "lower" : /^S/.test(s) || (st === "pr" && /^PS/.test(s)) ? "upper" : "other"}|${Number(n) || n}`;
}
const words = (t: string) => new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !/^(relating|related|provides?|concerning|amend(ing|ment|ments|s)?|code|laws?|state|with|that|from|this|certain|bill)$/.test(w)));

/** How well two bills with the same key agree: 0 when they are not the same bill. */
export function agreement(a: BillFace, b: BillFace): number {
  if (a.special !== b.special || a.years[0] > b.years[1] || b.years[0] > a.years[1]) return 0;
  const x = words(a.title), y = words(b.title), shared = [...x].filter((w) => y.has(w)).length / Math.max(1, Math.min(x.size, y.size));
  const days = a.introduced && b.introduced ? Math.abs(Date.parse(a.introduced) - Date.parse(b.introduced)) / 864e5 : null;
  // Dates in two sources differ by days (filed, then read in); one bill's title often changes along the way.
  if (days !== null && days > 120) return 0;
  return days !== null && days <= 21 ? 1 + shared : shared >= 0.5 ? shared : 0;
}
export function bestMatch<T extends BillFace>(a: BillFace, list: T[]): T | null {
  let best: T | null = null, top = 0;
  for (const b of list) { const s = agreement(a, b); if (s > top) { top = s; best = b; } }
  return best;
}
/** Years a bill on file belongs to: its session, and the years its source has listed it under. */
export const yearsOf = (session: string, listed: (string | number)[] = []): [number, number] => {
  const y = [...(session.match(/20\d\d/g) ?? []), ...listed].map(Number).filter((n) => n > 2000);
  return y.length ? [Math.min(...y), Math.max(...y)] : [0, 9999];
};
