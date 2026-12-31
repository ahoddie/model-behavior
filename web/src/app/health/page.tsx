import { getHealth, getJobs, type Day, type Job, type SourceHealth } from "@/lib/health";
import { pageTitle } from "@/lib/meta";
import { fmtDate } from "@/lib/format";

// Linked from About, for people who want to see how the record is kept up. Kept out of search: noindex here, disallowed in
// robots.ts, and left out of the sitemap and llms.txt.
export const metadata = { title: pageTitle("Health"), robots: { index: false, follow: false, nocache: true } };

const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const n = (x: number) => x.toLocaleString("en-US");
const dayText = (d: Day) => `${fmtDate(d.date)}: ${d.state === "none" ? "no run" : d.state === "failed" ? "failed" : d.added ? `${n(d.added)} added` : "nothing new"}`;
const STATE: Record<SourceHealth["state"], string> = { ok: "Working", late: "Late", failing: "Failing", never: "No runs yet" };
const JOB: Record<Job["state"], string> = { running: "Running since", waiting: "Waiting since", ok: "Finished", failed: "Had a failure", none: "Has not run yet" };

function Row({ s }: { s: SourceHealth }) {
  const bad = s.days.filter((d) => d.state === "failed").length, ran = s.days.filter((d) => d.state !== "none").length;
  return (
    <li>
      <div className="hl-name"><h3><a href={s.url}>{s.name}</a></h3><p>{s.what}</p></div>
      <div className="hl-days" role="img" aria-label={`Last 30 days: ran on ${ran}, failed on ${bad}`}>
        {s.days.map((d) => <i key={d.date} className={`win ${d.state === "ok" ? "s" : d.state === "failed" ? "o" : "none"}`} title={dayText(d)} />)}
      </div>
      <div className="hl-now"><b className={s.state === "ok" ? undefined : "off"}>{STATE[s.state]}</b><span>{s.last ? `Last good run ${when(s.last)}` : "No good run in 30 days"}</span></div>
      <p className="hl-how">{s.how} {s.every}{s.minutes ? `, about ${s.minutes} min` : ""}.{s.last && !s.added && " Nothing new in 30 days."}{s.problem && <> {s.problem}</>}</p>
    </li>
  );
}

export default async function HealthPage() {
  const [h, jobs] = await Promise.all([getHealth(), getJobs()]);
  const ok = h.sources.filter((s) => s.state === "ok").length;
  return (
    <div className="page wide hl-page">
      <h1>{ok === h.sources.length ? "Every source is working" : `${ok} of ${h.sources.length} sources are working`}</h1>
      <p className="lede">Each window is a day in the last 30.</p>
      <p className="hl-key"><span><i className="win s" />Ran</span><span><i className="win o" />Failed</span><span><i className="win none" />No run</span></p>
      <ul className="hl-list">{h.sources.map((s) => <Row key={s.key} s={s} />)}</ul>

      {jobs && <section><h2>The jobs that do it</h2>
        <ul className="hl-jobs">{jobs.map((j) => (
          <li key={j.file}><h3><a href={j.url}>{j.name}</a></h3><p>{j.what}. {j.when}.</p><p><b className={j.state === "failed" ? "off" : j.state === "none" ? "muted" : undefined}>{JOB[j.state]}</b>{j.at && ` ${when(j.at)}`}</p></li>
        ))}</ul>
      </section>}

      <section className="hl-notes"><h2>Before anything is published</h2>
        <p>Official records go straight in, each with a link to its source. Quotes wait for a person to read them, and {n(h.waiting)} {h.waiting === 1 ? "is" : "are"} waiting now.</p>
        <p className="muted">Checked {when(h.at)} Eastern.{h.lastChange && ` The record last changed ${when(h.lastChange)}.`}</p>
      </section>
    </div>
  );
}
