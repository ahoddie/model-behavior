// Whether an article says these words were spoken or written by this person or group. The model that reads the news often
// gives a quotation to whoever is famous nearby: a senator's line about chips to Jensen Huang, a researcher's resignation
// post to Sam Altman. So the sentence that credits the quotation has to name them as the one speaking. When it can't be
// told, the answer is no: a quote left out costs less than words put in someone's mouth.
type Who = { name: string; type: string };

const VERB = String.raw`(?:said|says|told|tells|wrote|writes|added|adds|posted|posts|tweeted|warned|warns|argued|argues|stated|states|explained|explains|noted|notes|continued|testified|announced|declared|commented|responded|replied|asked|urged|insisted|concluded|acknowledged|according to|makes? [\w ]{0,30}point)`;
const LEADS = "spokes\\w+|CEO|C\\.E\\.O\\.|chief|president|chair\\w*|head|VP|director|counsel|executive|policy";
const STAFF = `${LEADS}|co-?founder|founder|researcher|fellow|analyst|attorney|lawyer|manager|organizer|advocate|scholar|economist|professor|senior|member|leader`;
const TITLE_WORD = /^(CEO|Chair\w*|President|Senator|Secretary|Governor|Representative|Congress\w+|Pope|Professor|Director|Minister|Judge|Justice|Mayor|Founder|Chief|Officer|Leader|Commissioner|Attorney|General|Speaker|Sir|Dame|Chancellor)$/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a quotation is in the text, whatever its spacing and quote marks. */
function locate(text: string, quote: string): [number, number] | null {
  const words = quote.match(/[\p{L}\p{N}]+/gu);
  if (!words?.length) return null;
  const m = new RegExp(words.map(esc).join(String.raw`[^\p{L}\p{N}]{1,6}`), "iu").exec(text);
  return m && [m.index, m.index + m[0].length];
}
const opens = (t: string, i: number) => t[i] === "“" || (t[i] === '"' && /\S/.test(t[i + 1] ?? " ") && (i === 0 || /[\s([—–:-]/.test(t[i - 1])));
const isMark = (c: string) => c === "“" || c === "”" || c === '"';
/** Sentences, not split after a title, an initial, or a state such as D-Mass. */
const sentences = (t: string) => t.split(/(?<!\b(?:Sen|Rep|Gov|Mr|Ms|Mrs|Dr|Prof|St|Jr|Sr|Inc|Corp|Co|No|Oct|Nov|Dec|Jan|Feb|Aug|Sept|[A-Z]|[RDI]-[A-Z][\w.]*))(?<=[.!?][’”"]?)\s+(?=[“"A-Z])|\n+/).filter((s) => s.trim());

function namesPerson(part: string, who: Who, side: "before" | "after"): boolean {
  const names = who.name.replace(/\s*\(.*?\)/g, "").replace(/,? (Jr|Sr)\.?$/, "").trim().split(/\s+/), last = esc(names.at(-1)!);
  // "Rachel Franz, director of a program, said" or "said Vice Chair Mike Kuiken": nothing else may come between.
  const m = side === "before"
    ? part.match(new RegExp(String.raw`(?:(\S+)\s+)?\b${last}\b(?:\s*\([^)]*\)|\s+(?:of|from|at) [\p{Lu}][\p{L}\p{N}.&’' -]{0,40}?)?(?:,.{0,220},)?\s*(?:(?:also|has|had|have|later|then|who|recently|\w+ly)\s+){0,3}$`, "su"))
    : part.split(",")[0].match(new RegExp(String.raw`^\s*(?:[\w.’'&-]+\s+){0,8}?(?:(\S+)\s+)?\b${last}\b`));
  if (!m) return false;
  // Another first name means someone else with the same last name.
  const prior = m[1] ?? "";
  return names.length < 2 || !/^\p{Lu}\p{Ll}+$/u.test(prior) || names.includes(prior) || TITLE_WORD.test(prior);
}
function namesGroup(part: string, who: Who, side: "before" | "after"): boolean {
  const short = who.name.match(/\(([A-Z][\w&.-]{1,9})\)/)?.[1], full = who.name.replace(/\s*\(.*?\)/g, "").replace(/^The /, "").trim();
  const name = `\\b(?:${[full, short].filter(Boolean).map((x) => esc(x!)).join("|")})(?!\\w)`;
  const p = side === "before" ? part.slice(-240) : part.slice(0, 200);
  if (!new RegExp(name).test(p)) return false;
  if (new RegExp(side === "before" ? String.raw`${name}\s*(?:(?:also|has|had|later|then)\s+)?$` : String.raw`^\s*(?:the\s+)?${name}(?!\s*(?:’s|'s))`).test(p)) return true;
  // Someone may speak for a group if they hold a post there. At a company that means one of its leaders or spokespeople:
  // what an engineer posts, or someone who has left, is their own view. A founder may have left long ago (Bill Gates and
  // Microsoft), so at a company founding it is not enough without a post held now.
  return !/\b(former|formerly|ex-|previously|resigned|quit|left|critic)/i.test(p) && new RegExp(`\\b(?:${who.type === "lab" || who.type === "investor" ? LEADS : STAFF})\\b`, "i").test(p);
}

export function saidBy(text: string, quote: string, who: Who): boolean {
  const at = locate(text, quote);
  if (!at) return false;
  // Inside quotation marks at all? The last mark before it has to be an opening one.
  let open = at[0] - 1;
  while (open >= 0 && at[0] - open < 1500 && !isMark(text[open])) open--;
  if (open < 0 || !isMark(text[open]) || !opens(text, open)) return false;
  let close = at[1];
  while (close < text.length && close - at[1] < 1500 && !isMark(text[close])) close++;

  const names = who.type === "person" ? namesPerson : namesGroup;
  /** The speaker in one clause: null when it credits nobody. */
  const credited = (clause: string): boolean | null => {
    const v = new RegExp(String.raw`\b${VERB}\b`).exec(clause);
    if (!v) return null;
    const subject = clause.slice(0, v.index).replace(/^[\s,.”"’—–-]+/, ""), rest = clause.slice(v.index + v[0].length);
    if (!subject.trim() || v[0] === "according to") return names(rest, who, "after");
    if (/\b(he|she|they)\s+(?:\w+ly\s+|also\s+|has\s+|later\s+)?$/i.test(subject)) return who.type === "person" && pronoun();
    return names(subject, who, "before");
  };
  // "He said" is the last person credited before it, in the text outside quotation marks.
  const pronoun = () => {
    const prose = text.slice(Math.max(0, open - 900), open).replace(/“[^”]*”|"[^"\n]*"/g, " ");
    const m = [...prose.matchAll(new RegExp(String.raw`(\b\p{Lu}[\p{L}’'-]+)(?:,[^.]{0,160},)?\s+(?:also\s+)?${VERB}\b|\b(?:said|says|added|wrote)\s+(?:[\w.’'-]+\s+){0,6}?(\p{Lu}[\p{L}’'-]+)(?=[,.])`, "gu"))].at(-1);
    return (m?.[1] ?? m?.[2]) === who.name.replace(/\s*\(.*?\)/g, "").trim().split(/\s+/).at(-1);
  };

  // After it: “…,” she said. A quotation that ends its own sentence is credited before it instead.
  const ended = /\.\s*$/.test(text.slice(at[1], close));
  if (!ended) {
    const tail = text.slice(close + 1, close + 400), next = [...tail].findIndex((c, i) => isMark(c) && i > 0);
    const after = credited(sentences(next < 0 ? tail : tail.slice(0, next))[0] ?? "");
    if (after !== null) return after;
  }
  // Before it: Sacks wrote that “…, or Leahy told the interviewer. “…
  let prev = open - 1;
  while (prev >= 0 && open - prev < 500 && !isMark(text[prev])) prev--;
  return credited(sentences(text.slice(prev + 1, open)).at(-1) ?? "") === true;
}
