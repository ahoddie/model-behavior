import Link from "@/components/Link";
import { getHome, getAnalysis, getIssueActors, type IssueActor } from "@/lib/data";
import { fmtMoney, fmtDate } from "@/lib/format";
import QuoteReel from "@/components/QuoteReel";
import Skyline from "@/components/Skyline";
import TitleCode from "@/components/TitleCode";
import CiteButton from "@/components/CiteButton";
import HomeNav from "@/components/HomeNav";
import MoneyCity from "@/components/MoneyCity";
import Aisle, { type AisleBill } from "@/components/Aisle";
import YearTowers from "@/components/YearTowers";
import BetWindows from "@/components/BetWindows";
import { getBets, betMarks } from "@/lib/bets";
import { getCity } from "@/lib/city";
import { moneySplit, type Kind } from "@/lib/money";

// The positions section: the two California bills and the two federal moves to override state AI laws.
const BILLS = [
  { id: "ca-sb53-2025", name: "SB 53", sub: "California, 2025. Signed" },
  { id: "ca-sb1047-2024", name: "SB 1047", sub: "California, 2024. Vetoed" },
  { id: "us-ai-moratorium-2025", name: "The moratorium", sub: "Federal, 2025. Struck 99–1" },
  { id: "eo-14365", name: "EO 14365", sub: "Federal, 2025. Issued" },
];
const bare = (n: string) => n.replace(/\s*\([^)]*\)\s*$/, "");
function aisle(stances: any[]): AisleBill[] {
  return BILLS.map((b) => {
    const actors = (stances.find((t) => t.id === b.id)?.actors ?? []).map((a: any) => ({ id: a.id, name: bare(a.name), stance: a.stance }));
    return { ...b, for: actors.filter((a: any) => a.stance === "support"), against: actors.filter((a: any) => a.stance === "oppose"),
      mixed: actors.filter((a: any) => a.stance !== "support" && a.stance !== "oppose") };
  });
}
function Head({ id, title, lede, href, page, asOf }: { id: string; title: string; lede?: string; href?: string; page?: string; asOf: string }) {
  return (
    <div className="qs-head">
      <h2>{title}</h2>{lede && <p>{lede}</p>}
      <div className="qs-links">{href && <Link href={href}>{page}</Link>}<CiteButton kind="page" title={title} path={`/#${id}`} asOf={asOf} /></div>
    </div>
  );
}

// Built ahead of time from the cached record: a visit reads no request data and runs no query.
// Old links to the map (/?focus=…, /?view=time) are redirected in next.config.ts.
// The homepage shows only the most contested issues: both sides have someone on record, ranked by the smaller side,
// then by how many took a side. The full list is on Statements.
const CONTESTED = 4;
const PREVIEW = 3;
function TallySide({ side, actors }: { side: "agree" | "disagree"; actors: IssueActor[] }) {
  const n = actors.length, verb = side === "agree" ? (n === 1 ? "agrees" : "agree") : (n === 1 ? "disagrees" : "disagree");
  const li = (a: IssueActor) => <li key={a.id}><Link href={`/node/${a.id}`}>{a.name}</Link></li>;
  return (
    <div className={`tally-side ${side}`}>
      <div className="tally-n">{side === "agree" ? <>{n}<small>{verb}</small></> : <><small>{verb}</small>{n}</>}</div>
      <ul className="tally-who">{actors.slice(0, PREVIEW).map(li)}</ul>
      {n > PREVIEW && <details className="tally-more">
        <summary><span className="open">Show {n - PREVIEW} more ↓</span><span className="close">Show fewer ↑</span></summary>
        <ul className="tally-who">{actors.slice(PREVIEW).map(li)}</ul>
      </details>}
    </div>
  );
}

// The kinds of recipient, in the order the homepage lists them. AI-focused money comes first and is never added to the rest.
const KINDS: [Kind, string][] = [
  ["ai", "AI-focused PACs and their affiliates"],
  ["crypto", "Crypto-focused PACs"],
  ["general", "General political PACs, parties, and campaigns"],
  ["think_tank", "Think tanks"],
  ["other", "Other nonprofits, foundations, and companies"],
];

export default async function Home() {
  const [{ counts, stances, byYear, quotes, today }, analysis, who, city, money, bets] = await Promise.all([getHome(), getAnalysis(), getIssueActors(), getCity(), moneySplit(), getBets()]);
  // The latest statement from each of the eight most recent speakers.
  const reel = (quotes as any[]).filter((f, i, all) => all.findIndex((x) => x.node_id === f.node_id) === i).slice(0, 8)
    .map((f) => ({ id: f.id, text: f.excerpt, who: bare(f.name), href: `/node/${f.node_id}`, date: fmtDate(f.date), url: f.url }));
  const asOf = fmtDate(today);
  const contested = (analysis?.issues ?? []).map((i) => ({ ...i, agree: who[i.id]?.agree ?? [], disagree: who[i.id]?.disagree ?? [] }))
    .filter((i) => i.agree.length && i.disagree.length)
    .sort((x, y) => Math.min(y.agree.length, y.disagree.length) - Math.min(x.agree.length, x.disagree.length)
      || (y.agree.length + y.disagree.length) - (x.agree.length + x.disagree.length))
    .slice(0, CONTESTED);

  return (
    <div className="qhome">
      <header className="home-intro">
        <h1 className="home-title">How Silicon Valley shapes AI <span className="title-last">policy<Skyline className="skyline" /></span><TitleCode /></h1>
        <HomeNav />
      </header>

      <section id="money" className="qs">
        <Head id="money" title="Where is money going?" href="/money" page="Follow any giver" asOf={asOf} />
        <MoneyCity data={city} direct={money?.total ?? counts.direct} />
        {money && <ul className="kinds" aria-label="Direct giving by kind of recipient">
          {KINDS.map(([kind, label]) => { const k = money.by.find((b) => b.kind === kind);
            return k && <li key={kind} className={kind === "ai" ? "ai" : undefined}><b>{fmtMoney(k.total)}</b><span>{label}</span></li>; })}
        </ul>}
      </section>

      {bets.total > 0 && <section id="elections" className="qs">
        <Head id="elections" title="Did the money win?" href="/targets/elections" page="See every candidate and who paid" asOf={asOf} />
        <BetWindows {...betMarks(bets)} />
      </section>}

      <section id="stances" className="qs">
        <Head id="stances" title="Where do they stand?" href="/targets" page="Browse bills and rules" asOf={asOf} />
        <Aisle bills={aisle(stances)} />
      </section>

      <section id="words" className="qs">
        <Head id="words" title="What are they saying?" href="/statements" page="Read all statements" asOf={asOf} />
        <QuoteReel quotes={reel} />
      </section>

      {analysis && <section id="issues" className="qs">
        <Head id="issues" title="What do they care about?" lede="One window is one person or group." href="/statements" page="See every issue" asOf={asOf} />
        <div className="tally-key" aria-hidden><span className="disagree">← Disagree</span><span className="agree">Agree →</span></div>
        <ol className="tallies">{contested.map((i) => (
          <li key={i.id}>
            <h3>{i.label}</h3>
            <p className="tally-q">{i.positive}</p>
            <div className="crowd">
              {([["disagree", "o", i.disagree], ["agree", "s", i.agree]] as const).map(([k, c, list]) => (
                <div key={k} className={`crowd-side ${k}`}>{list.map((a) => <Link key={a.id} href={`/node/${a.id}`} className={`win ${c}`} title={a.name} aria-label={a.name} />)}</div>
              ))}
            </div>
            <div className="tally-sides"><TallySide side="disagree" actors={i.disagree} /><TallySide side="agree" actors={i.agree} /></div>
          </li>
        ))}</ol>
      </section>}

      <section id="trend" className="qs">
        <Head id="trend" title="How has that changed?" lede="One window is one position. Coverage is fuller in later years." asOf={asOf} />
        <YearTowers years={byYear} current={Number(today.slice(0, 4))} />
        <div className="yt-key"><span><i className="win s" />Supported</span><span><i className="win m" />Mixed or conditional</span><span><i className="win o" />Opposed</span></div>
      </section>
    </div>
  );
}
