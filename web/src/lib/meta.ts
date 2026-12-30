import "server-only";
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { q } from "./db";
import { RECORD_TAG, listBills, targetSides, type BillRecord } from "./data";
import { getProfileText } from "./profile-text";
import { SITE_NAME, SITE_URL } from "./brand";
import { fmtDate, fmtMoney, STAGE_LABEL, STATE_NAMES, TYPE_LABEL } from "./format";

// What search engines, link previews, and AI assistants read about each page: titles, descriptions, share-image figures,
// structured data, and last-modified dates. Everything comes from the record; a fact that is missing is left out.
function cached() { cacheLife("record"); cacheTag(RECORD_TAG); }

export const pageTitle = (...parts: string[]) => [...parts, SITE_NAME].join(" · ");

/** Metadata for one page: its title, description, and canonical address, repeated for link previews. A segment with its own
 *  opengraph-image route passes ownImage, so the route's image is used instead of the site's. */
export function pageMeta(title: string, description: string, path: string, ownImage = false): Metadata {
  const images = ownImage ? {} : { images: [{ url: "/opengraph-image.png", width: 1200, height: 630, alt: SITE_NAME }] };
  return {
    title, description, alternates: { canonical: path },
    openGraph: { type: "website", siteName: SITE_NAME, locale: "en_US", url: path, title, description, ...images },
    twitter: { card: "summary_large_image", title, description, ...images },
  };
}

// "a, b, and c"
const list = (xs: string[]) => (xs.length < 3 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")}, and ${xs.at(-1)}`);
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, "").replace(/[\s,;:.]+$/, "")}…`);

// ── Bills ──
const BILL_NO = /\b(?:H\.?\s?R\.?|S\.?B?|A\.?B?|H\.?B?|LB)\s?\d+[A-Z]?(?:-\d+)?\b/g;
/** "H.R. 5885", "CA AB 1018". A draft or a provision has no number, so its own label stands as the source gives it. */
export const billNumber = (b: Pick<BillRecord, "identifier" | "jurisdiction">) =>
  b.jurisdiction !== "us" && /\d/.test(b.identifier) ? `${b.jurisdiction.toUpperCase()} ${b.identifier}` : b.identifier;
/** The bill's name without its number, state, and year, which the number beside it already says. */
export function billTitle(name: string, b: Pick<BillRecord, "jurisdiction" | "title">) {
  let s = name.replace(BILL_NO, "").replace(/\(\s*\d{4}(?:-\d{2})?\s*\)/g, "").replace(/\(\s*(?:,\s*\d+th\s*)?\)/g, "");
  if (b.jurisdiction !== "us") s = s.replace(new RegExp(`^\\s*(?:${b.jurisdiction.toUpperCase()}|${STATE_NAMES[b.jurisdiction]})\\b`), "");
  s = s.replace(/^[\s:/,]+/, "").replace(/\s+/g, " ").trim();
  if (/^\([^()]*\)$/.test(s)) s = s.slice(1, -1);
  if (s.length < 4) s = b.title;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ── One profile ──
export type Figure = { value: string; label: string; money: boolean };
export type NodeMeta = {
  id: string; type: string; name: string; kind: string; title: string; description: string; figures: Figure[]; modified: string;
  headline: string | null; facts: Record<string, string>;
  bill: { number: string; title: string; stage: string; place: string; source_url: string } | null;
};

// When something shown on each profile last changed. nodes.updated_at and bills.updated_at are left out: importers touch
// them on every run, whether or not anything changed. A change to the profile itself is in the changelog. Read once for
// all profiles, for the sitemap and each page's structured data.
export async function getModified(): Promise<Record<string, string>> {
  "use cache";
  cached();
  const rows = await q<{ id: string; at: Date }>(`SELECT n.id, max(x.at) AS at FROM nodes n JOIN (
      SELECT id, created_at AS at FROM nodes
      UNION ALL SELECT row_ref, max(at) FROM changelog WHERE table_name='nodes' GROUP BY 1
      UNION ALL SELECT node_id, updated_at FROM profile_text
      UNION ALL SELECT from_id, max(created_at) FROM links GROUP BY 1
      UNION ALL SELECT to_id, max(created_at) FROM links GROUP BY 1
      UNION ALL SELECT node_id, max(created_at) FROM feed_items WHERE status='approved' GROUP BY 1
      UNION ALL SELECT node_id, max(created_at) FROM filings GROUP BY 1
      UNION ALL SELECT node_id, max(created_at) FROM facts GROUP BY 1
      UNION ALL SELECT node_id, max(status_date)::timestamptz FROM bills WHERE node_id IS NOT NULL AND status_date <= now() GROUP BY 1
    ) x ON x.id=n.id GROUP BY n.id ORDER BY n.id`);
  return Object.fromEntries(rows.map((r) => [r.id, new Date(r.at).toISOString()]));
}

export async function getNodeMeta(id: string): Promise<NodeMeta | null> {
  "use cache";
  cached();
  const [[n], facts, text, bills, modified] = await Promise.all([
    q<any>(`SELECT n.id, n.type, n.name, n.descriptor,
        (SELECT coalesce(sum(amount),0)::float8 FROM links_shown WHERE from_id=n.id AND type='money' AND subtype <> 'lobbying') AS money_out,
        (SELECT coalesce(sum(amount),0)::float8 FROM links_shown WHERE to_id=n.id AND type='money' AND subtype NOT IN ('lobbying','independent expenditure')) AS money_in,
        (SELECT count(DISTINCT from_id)::int FROM links_shown WHERE to_id=n.id AND type='money' AND from_id IN ('open-philanthropy','good-ventures')) AS paired,
        (SELECT count(*)::int FROM filings WHERE node_id=n.id AND filing_type='LDA') AS lda,
        (SELECT coalesce(sum(l.amount),0)::float8 FROM links_shown l JOIN nodes c ON c.id=l.to_id WHERE l.type='money' AND l.subtype='independent expenditure'
          AND c.type='lawmaker' AND (c.id=n.id OR c.external_ids->>'race'=n.id)) AS outside,
        (SELECT count(*)::int FROM links WHERE to_id=n.id AND subtype='lobbying') AS lobbied,
        (SELECT count(DISTINCT from_id)::int FROM links WHERE to_id=n.id) AS actors,
        (SELECT count(*)::int FROM links WHERE from_id=n.id OR to_id=n.id) AS links
      FROM nodes n WHERE n.id=$1`, [id]),
    q<{ label: string; text: string }>(`SELECT DISTINCT ON (label) label, text FROM facts WHERE node_id=$1 AND label IS NOT NULL ORDER BY label, id DESC`, [id]),
    getProfileText(id),
    listBills({ onMap: true }),
    getModified(),
  ]);
  if (!n) return null;
  const fact = Object.fromEntries(facts.map((f) => [f.label, f.text]));
  // The same pick as billStages: when two records belong to one bill, the one that moved last.
  const b = n.type === "bill" ? bills.filter((x) => x.node_id === id).sort((x, y) => (y.stage_date ?? y.status_date ?? "").localeCompare(x.stage_date ?? x.status_date ?? ""))[0] : undefined;
  const bill = b ? { number: billNumber(b), title: billTitle(n.name, b), stage: STAGE_LABEL[b.stage] ?? b.stage, place: b.jurisdiction === "us" ? "U.S. Congress" : b.jurisdiction_name, source_url: b.source_url } : null;

  const money = (v: number, label: string): Figure[] => (v > 0 ? [{ value: fmtMoney(v), label, money: true }] : []);
  const count = (v: number, one: string, many: string): Figure[] => (v > 0 ? [{ value: v.toLocaleString("en-US"), label: v === 1 ? one : many, money: false }] : []);
  let figures: Figure[];
  if (n.type === "bill" || n.type === "rule") {
    const sides = (await targetSides())[id] ?? {};
    figures = [...count(sides.support?.n ?? 0, "in support", "in support"), ...count(sides.oppose?.n ?? 0, "opposed", "opposed")];
  } else if (n.type === "race" || n.type === "lawmaker") figures = [...money(n.outside, "in outside spending"), ...money(n.money_in, "in direct contributions")];
  else if (n.type === "agency") figures = [...count(n.lobbied, "lobbying filing", "lobbying filings"), ...(n.lobbied ? count(n.actors, "organization", "organizations") : [])];
  // Two totals are left out because the record can't back them. Good Ventures pays grants Coefficient Giving recommends, so a
  // sum of both may count a grant twice (docs/data-issues.md, cset). And a group's own lobbying report can include what it
  // paid outside firms, which file too, so lobbying is given as a count of filings, not dollars.
  else figures = [...money(n.money_out, "spent or given"), ...(n.paired > 1 ? [] : money(n.money_in, "received")), ...count(n.lda, "federal lobbying filing", "federal lobbying filings")];
  if (figures.length < 2) figures.push(...count(n.links, "sourced connection", "sourced connections"));
  figures = figures.slice(0, 2);

  // A lawmaker's office says more than the type does ("U.S. Senate, CT"); a race already says it is one in its name.
  const office = fact.Office?.replace(/\s*\([^)]*\)\s*$/, "");
  const order = id.startsWith("eo-");
  const kind = bill ? `${bill.number} · ${bill.stage}` : n.type === "lawmaker" && office ? office : order ? "Executive order" : n.type === "rule" ? "Federal action" : TYPE_LABEL[n.type] ?? n.type;
  const title = bill ? pageTitle(clip(`${bill.number} (${bill.stage}): ${bill.title}`, 100))
    : n.type === "race" || order ? pageTitle(n.name) : pageTitle(n.name, kind);
  // Some written headlines carry a filing count from the day they were written; the current count follows, so theirs is cut.
  const headline: string | null = text?.headline.replace(/, (?:named|listed as contacted) in (?:more than )?[\d,]+ lobbying filings.*$/, ".") ?? n.descriptor ?? null;
  const lead = text ? headline! : n.descriptor ? `${n.name}: ${n.descriptor.replace(/\.$/, "")}.` : `${n.name} on the AI policy record.`;
  const stage = b ? `${bill!.number}, ${bill!.place}. Stage: ${bill!.stage}${b.status_date ? `, last action ${fmtDate(b.status_date)}` : ""}. ` : "";
  // A race's headline already gives the outside spending.
  const onRecord = figures.length && !(n.type === "race" && lead.includes("$")) ? ` On record: ${list(figures.map((f) => `${f.value} ${f.label}`))}.` : "";
  return { id, type: n.type, name: n.name, kind, title, description: stage + clip(lead, 240) + onRecord, figures, modified: modified[id],
    headline, facts: fact, bill };
}

/** When the record, its statements, and its corrections last changed. */
export async function getRecordDates(): Promise<{ record: string | null; statements: string | null; corrections: string | null }> {
  "use cache";
  cached();
  const [r] = await q<{ record: Date | null; statements: Date | null; corrections: Date | null }>(`SELECT (SELECT max(at) FROM changelog) AS record,
    (SELECT max(at) FROM changelog WHERE table_name='feed_items') AS statements, (SELECT max(at) FROM corrections) AS corrections`);
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return { record: iso(r.record), statements: iso(r.statements), corrections: iso(r.corrections) };
}

// ── Structured data (schema.org) ──
const abs = (path: string) => `${SITE_URL}${path}`;
export const nodePath = (id: string) => `/node/${encodeURIComponent(id)}`;
export const WEBSITE = { "@type": "WebSite", "@id": abs("/#website"), name: SITE_NAME, url: abs("/") };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

// Only a bare date counts: "April 2026 (FEC registration)" is when a committee registered, which is not the same as founded.
function foundingDate(t?: string) {
  const m = t?.trim().match(/^(?:([A-Za-z]+) )?(\d{4})$/);
  if (!m) return undefined;
  if (!m[1]) return m[2];
  const i = MONTHS.indexOf(m[1].toLowerCase());
  return i < 0 ? undefined : `${m[2]}-${String(i + 1).padStart(2, "0")}`;
}

function entity(m: NodeMeta): Record<string, unknown> | null {
  const f = m.facts;
  const base = { "@id": abs(`${nodePath(m.id)}#entity`), name: m.name, description: m.headline ?? undefined };
  const x = f.Social?.match(/^@(\w+) on X$/)?.[1];
  const web = f.Website && /^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(f.Website) ? `https://${f.Website}` : undefined;
  const common = { ...base, url: web, sameAs: x ? [`https://x.com/${x}`] : undefined };
  const fec = f["FEC ID"] ? { "@type": "PropertyValue", propertyID: "FEC ID", value: f["FEC ID"] } : undefined;
  switch (m.type) {
    case "person": return { "@type": "Person", ...common, jobTitle: f.Role };
    case "lawmaker": return { "@type": "Person", ...common, identifier: fec, affiliation: /^(Democratic|Republican)$/.test(f.Party ?? "") ? { "@type": "Organization", name: `${f.Party} Party` } : undefined };
    case "bill": return { "@type": "Legislation", ...base, legislationType: "Bill", ...(m.bill && { legislationIdentifier: m.bill.number, legislationJurisdiction: m.bill.place === "U.S. Congress" ? "United States" : m.bill.place,
      creativeWorkStatus: m.bill.stage, sameAs: m.bill.source_url }) };
    case "rule": return m.id.startsWith("eo-") ? { "@type": "Legislation", ...base, legislationType: "Executive order", legislationIdentifier: `Executive Order ${m.id.slice(3)}`, legislationJurisdiction: "United States" }
      : { "@type": "CreativeWork", ...base };
    case "race": return null;
    default: return { "@type": m.type === "agency" ? "GovernmentOrganization" : "Organization", ...common, foundingDate: foundingDate(f.Founded), identifier: fec,
      taxID: /^\d{2}-\d{7}$/.test(f.EIN ?? "") ? f.EIN : undefined };
  }
}

export function nodeJsonLd(m: NodeMeta) {
  const e = entity(m);
  return { "@context": "https://schema.org", "@type": m.type === "person" || m.type === "lawmaker" ? "ProfilePage" : "WebPage", "@id": abs(nodePath(m.id)), url: abs(nodePath(m.id)), name: m.title,
    description: m.description, dateModified: m.modified, isPartOf: WEBSITE, mainEntity: e ?? undefined };
}

export const EXPORT_TABLES: [string, string][] = [
  ["nodes", "People, organizations, bills, rules, races, and federal bodies"],
  ["links", "Sourced connections between them: money, people, ideas, and positions"],
  ["feed_items", "Approved public statements, with quotes of 25 words at most"],
  ["filings", "Lobbying, tax, and campaign filings, and rule comments"],
  ["facts", "Short sourced facts shown on profiles"],
  ["corrections", "Corrections to published facts"],
];

export function datasetJsonLd(modified: string | null) {
  return { "@context": "https://schema.org", "@type": "Dataset", "@id": abs("/data#dataset"), name: `${SITE_NAME} open data`, url: abs("/data"),
    description: "Who tries to influence U.S. AI policy: people, organizations, bills, rules, and races, with the money, lobbying, statements, and positions that connect them. Each row carries the URL of its source.",
    keywords: ["AI policy", "lobbying", "campaign finance", "legislation", "United States"], isAccessibleForFree: true, dateModified: modified ?? undefined,
    creator: { "@type": "Organization", name: SITE_NAME, url: abs("/") }, includedInDataCatalog: { "@type": "DataCatalog", name: SITE_NAME, url: abs("/data") },
    distribution: EXPORT_TABLES.flatMap(([t, what]) => [["csv", "text/csv"], ["json", "application/json"]].map(([ext, mime]) => ({
      "@type": "DataDownload", name: `${t}.${ext}`, description: what, encodingFormat: mime, contentUrl: abs(`/api/export/${t}.${ext}`) }))) };
}
