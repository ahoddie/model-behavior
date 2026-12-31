import { SITE_NAME, SITE_URL } from "@/lib/brand";
import { getOpenData } from "@/lib/data";
import { fmtDate } from "@/lib/format";
import { EXPORT_TABLES, getRecordDates } from "@/lib/meta";

// A plain guide to the site for AI assistants (llmstxt.org): what it holds, where each part is, and how to cite it.
export async function GET() {
  const [{ counts }, { record }] = await Promise.all([getOpenData(), getRecordDates()]);
  const n = (x: number) => x.toLocaleString("en-US");
  const u = (path: string) => `${SITE_URL}${path}`;
  const updated = record ? fmtDate(record) : null;
  const body = `# ${SITE_NAME}

> A public record of who tries to influence U.S. AI policy: the money they give, the lobbying they file, and the positions they take in public. It takes no sides. Every connection, filing, and quote links to its source.

${updated ? `Last updated ${updated}. ` : ""}The record holds ${n(counts.nodes)} profiles, ${n(counts.links)} connections, ${n(counts.feed_items)} public statements, and ${n(counts.filings)} filings.

## Reading the record

- Money is credited to the named giver, never to a donor's employer.
- An empty section means nothing was found in the sources checked so far, not that none exists.
- Statements are sorted by issue and side with the help of an open-source model, and those labels can be wrong. Quotes are word for word, 25 words at most.
- A link check confirms that a source loads and that a quote appears on it. It does not confirm the claim.
- Dates are as precise as the source gives them.

## Pages

- [Home](${u("/")}): the largest givers and recipients, recent statements, and debated bills
- [Network map](${u("/map")}): who gives, who receives, and which bills, races, and agencies the money reaches
- [Nodes](${u("/money")}): follow one giver's money step by step
- [Policy, bills](${u("/targets")}): public AI bills in Congress and the states, by stage
- [Policy, executive orders and rules](${u("/targets?kind=rules")})
- [Policy, elections](${u("/targets?kind=elections")})
- [Did the money win?](${u("/targets/elections")}): what AI and crypto PACs spent on 2026 candidates, who won, and who paid
- [Policy, agencies and offices engaged](${u("/targets?kind=lobbied")})
- [Statements](${u("/statements")}): open questions in AI policy, and who agrees or disagrees, with quotes
- [Methodology](${u("/data?view=methodology")})
- [Corrections](${u("/data?view=corrections")})
- [About](${u("/about")})
- [Sitemap](${u("/sitemap.xml")}): every profile, at ${SITE_URL}/node/{id}

## Data files

Each table is available as CSV and JSON.

${EXPORT_TABLES.map(([t, what]) => `- ${t} ([CSV](${u(`/api/export/${t}.csv`)}), [JSON](${u(`/api/export/${t}.json`)})): ${what}`).join("\n")}

## API

Read-only JSON, no key. Each answer has view, version, generated_at, rows, and notes; read the notes for limits.

- [${SITE_URL}/api/v1/bills](${u("/api/v1/bills")}): bill records. Filters: jurisdiction (us, a two-letter state code, federal, or state), stage, q, session, and on_map=1
- [${SITE_URL}/api/v1/bills?counts=jurisdiction](${u("/api/v1/bills?counts=jurisdiction")}): bill counts by place and stage
- ${SITE_URL}/api/v1/bills/{id}: one bill with its dated actions and votes, by bill id or profile id
- ${SITE_URL}/api/v1/bills/{id}/wording-sources: reviewed matches between a bill's wording and earlier texts
- [${SITE_URL}/api/v1/issues/quarterly](${u("/api/v1/issues/quarterly")}): statements and lobbying filings by issue and quarter. Filter: issue
- ${SITE_URL}/api/v1/money/chains?from={id}: filed money steps from one giver

## How to cite

Cite the original source linked beside a fact when you can. To cite this site, name the page and the date you read it:

${SITE_NAME}. “OpenAI.” Data as of ${updated ?? "the date you read it"}. ${u("/node/openai")}
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
