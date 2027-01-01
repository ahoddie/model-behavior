import "server-only";
import { cacheLife } from "next/cache";
import { q } from "./db";

// How collection is going, for /health: each source's runs from import_runs, and the state of the GitHub Actions jobs.
// An importer's own error text can hold hostnames and queries, so a failed run is described here, never quoted.
type Source = { key: string; name: string; url: string; what: string; how: string; every: string; hours: number };
// hours: how long a source can go without a good run before it counts as late.
export const SOURCES: Source[] = [
  { key: "bills-federal", name: "Congress", url: "https://www.govinfo.gov/bulkdata/BILLSTATUS", what: "AI bills in the House and Senate", how: "Reads the list of bill files and opens only those changed since the last look.", every: "8 times a day", hours: 30 },
  { key: "bills-ca", name: "California Legislature", url: "https://downloads.leginfo.legislature.ca.gov", what: "AI bills in California", how: "Reads 3 MB of a 1 GB file.", every: "8 times a day", hours: 30 },
  { key: "bills-ncsl", name: "NCSL", url: "https://www.ncsl.org/financial-services/artificial-intelligence-legislation-database", what: "AI bills in the other states", how: "Asks once a night, and stops if NCSL turns the visit away.", every: "Every night", hours: 54 },
  { key: "bills-openstates", name: "Open States", url: "https://open.pluralpolicy.com/data/", what: "AI bills in the other states", how: "Reads three tables of an 11 GB public file when a new one comes out, on the first of each month.", every: "Checked every night", hours: 54 },
  { key: "lda", name: "Senate lobbying reports", url: "https://lda.gov", what: "Federal lobbying by the groups on the map", how: "Asks once for everything filed since the last run, then looks for the groups on the map.", every: "Every night", hours: 54 },
  { key: "fec-bulk-2026", name: "Federal Election Commission", url: "https://www.fec.gov/data/browse-data/?tab=bulk-data", what: "PAC spending, transfers, and gifts", how: "Reads a bulk file only when the FEC has replaced it.", every: "Every night", hours: 54 },
  { key: "regulations", name: "Regulations.gov", url: "https://www.regulations.gov", what: "Comments on federal rules", how: "Asks for every new comment on AI, then checks who sent each in a public copy.", every: "Every night", hours: 54 },
  { key: "state-lobbying", name: "State lobbying reports", url: "https://data.ny.gov/d/qym9-xzj6", what: "Lobbying in California and New York", how: "Reads California's file once a week, and New York's when it has been updated.", every: "Every night", hours: 54 },
  { key: "state-disclosures", name: "More state and city lobbying", url: "https://github.com/ahoddie/model-behavior/blob/master/config/sources.json", what: "Lobbying in Washington, Colorado, Illinois, Chicago, Los Angeles, and New York City", how: "Looks for the groups on the map in each government's open data.", every: "Every night", hours: 54 },
  { key: "state-positions", name: "Positions on state bills", url: "https://github.com/ahoddie/model-behavior/blob/master/config/sources.json", what: "Who is for or against AI bills in Colorado, Iowa, Nebraska, and Texas, and who lobbied on them in New York", how: "Looks up every AI bill in each state's own record.", every: "Every night", hours: 54 },
  { key: "propublica", name: "ProPublica Nonprofit Explorer", url: "https://projects.propublica.org/nonprofits/", what: "Nonprofits' 990 tax forms", how: "Looks once a week, since these come out a few times a year.", every: "Weekly", hours: 24 * 9 },
  { key: "news", name: "News", url: "https://www.gdeltproject.org", what: "Quotes on AI policy", how: "Reads publishers' feeds, then looks for everyone on the map in the quotations GDELT collects worldwide.", every: "4 times a day", hours: 30 },
  { key: "blogs", name: "Company and group blogs", url: "https://github.com/ahoddie/model-behavior/blob/master/config/feeds.json", what: "What labs, investors, and advocacy groups publish", how: "Skips pages that have not changed, and reads each post once.", every: "4 times a day", hours: 30 },
  { key: "social", name: "Bluesky", url: "https://bsky.app", what: "Posts on AI policy", how: "Reads the accounts that groups link to from their own websites.", every: "4 times a day", hours: 30 },
];

export type Day = { date: string; state: "ok" | "failed" | "none"; runs: number; added: number };
export type SourceHealth = Omit<Source, "hours"> & {
  state: "ok" | "late" | "failing" | "never"; last: string | null; minutes: number | null; added: number; note: string | null; problem: string | null; days: Day[];
};
export type Health = { at: string; sources: SourceHealth[]; waiting: number; lastChange: string | null };

// A site can turn a visit away (403), as NCSL does some nights. What it gave last time still stands, so the source counts
// as late only once it has gone too long without a good run.
const turnedAway = (m: string | null) => /HTTP 403/.test(m ?? "");
const problem = (m: string | null, cut: boolean) => {
  const code = m?.match(/\b(?:HTTP |[a-z]+ )([45]\d\d)\b/)?.[1];
  return cut ? "The last run was cut off." : code === "403" ? "It turned the last visit away, and will be asked again next time." : code === "429" ? "The source asked for fewer requests." : code ? `The source answered with error ${code}.`
    : /^Error: LLM|model '/.test(m ?? "") ? "The model that reads articles was not available." : /no state box/.test(m ?? "") ? "The source's search form was missing."
    : /: read \d+ of \d+ bills/.test(m ?? "") ? "Some bills could not be read, so the source may have changed its pages."
    : /time.?out|no response|stalled|aborted/i.test(m ?? "") ? "The source took too long to answer." : /fetch failed|ENOTFOUND|ECONN/i.test(m ?? "") ? "The source could not be reached."
    : "The last run stopped with an error.";
};
const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });

export async function getHealth(): Promise<Health> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 86400 });
  const now = Date.now();
  const [runs, [c]] = await Promise.all([
    q<{ importer: string; started_at: Date; finished_at: Date | null; ok: boolean | null; added: number | null; message: string | null }>(
      `SELECT importer, started_at, finished_at, ok, added, message FROM import_runs WHERE started_at > now() - interval '31 days' AND importer = ANY($1) ORDER BY started_at DESC`, [SOURCES.map((s) => s.key)]),
    q<{ waiting: number; last: Date | null }>(`SELECT (SELECT count(*)::int FROM feed_items WHERE status='pending') AS waiting, (SELECT max(at) FROM changelog) AS last`),
  ]);
  const dates = Array.from({ length: 30 }, (_, i) => day(new Date(now - (29 - i) * 864e5)));
  const sources = SOURCES.map(({ hours, ...s }): SourceHealth => {
    const mine = runs.filter((r) => r.importer === s.key);
    // A run still going is not a failure until it has had six hours, GitHub's limit for one job.
    const ended = mine.filter((r) => r.finished_at || now - +new Date(r.started_at) > 6 * 36e5);
    const good = ended.find((r) => r.ok), latest = ended[0];
    const days = dates.map((date): Day => {
      const d = ended.filter((r) => day(new Date(r.started_at)) === date);
      return { date, runs: d.length, added: d.reduce((n, r) => n + (r.added ?? 0), 0), state: !d.length ? "none" : d.some((r) => r.ok) ? "ok" : "failed" };
    });
    return {
      ...s, days, last: good?.finished_at ? new Date(good.finished_at).toISOString() : null,
      state: !latest ? "never" : !latest.ok && !(good && turnedAway(latest.message)) ? "failing" : now - +new Date(good!.finished_at!) > hours * 36e5 ? "late" : "ok",
      minutes: good?.finished_at ? Math.max(1, Math.round((+new Date(good.finished_at) - +new Date(good.started_at)) / 6e4)) : null,
      added: days.reduce((n, d) => n + d.added, 0), note: good?.message?.trim().slice(0, 160) || null, problem: latest && !latest.ok ? problem(latest.message, !latest.finished_at) : null,
    };
  });
  return { at: new Date(now).toISOString(), sources, waiting: c.waiting, lastChange: c.last ? new Date(c.last).toISOString() : null };
}

export type Job = { file: string; name: string; what: string; when: string; state: "running" | "waiting" | "ok" | "failed" | "none"; at: string | null; url: string };
const JOBS = [
  { file: "watch.yml", name: "Watch", what: "New bills in Congress and California", when: "Every 3 hours" },
  { file: "reader.yml", name: "Reader", what: "News, blogs, and posts", when: "Every 6 hours" },
  { file: "nightly.yml", name: "Nightly", what: "Everything else", when: "11:15 UTC" },
];
const REPO = "ahoddie/model-behavior";
/** The latest run of each GitHub Actions job, from GitHub's public API; null when GitHub does not answer. */
export async function getJobs(): Promise<Job[] | null> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 86400 });
  try {
    return await Promise.all(JOBS.map(async (j): Promise<Job> => {
      const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${j.file}/runs?per_page=1`, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(5000) });
      const url = `https://github.com/${REPO}/actions/workflows/${j.file}`;
      if (res.status === 404) return { ...j, state: "none", at: null, url }; // the workflow has not reached master yet
      if (!res.ok) throw new Error(String(res.status));
      const r = (await res.json()).workflow_runs?.[0];
      if (!r) return { ...j, state: "none", at: null, url };
      return { ...j, url: r.html_url, at: r.status === "completed" ? r.updated_at : r.run_started_at,
        state: r.status === "in_progress" ? "running" : r.status !== "completed" ? "waiting" : r.conclusion === "success" ? "ok" : "failed" };
    }));
  } catch { return null; }
}
