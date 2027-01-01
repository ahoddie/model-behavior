// Tests for the source rubric and the state importers' parsers: pnpm test:sources. No network and no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { REPO } from "./env.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { problems, score, verdict, type Source } from "./source-rubric.ts";
import { coKey, coPositions, fold, namesFor, nebraskaName, nyBudget, parseIowa, parseNebraska, parseTexas, positionOf, side } from "./importers/state-positions.ts";
import { standings, type PositionRow } from "../src/lib/bill-sides.ts";
import { mentionsAI } from "./importers/news.ts";

test("every source in use passes the rubric, and every feed was scored", () => {
  const { sources } = JSON.parse(readFileSync(join(REPO, "config/sources.json"), "utf8"));
  const cfg = JSON.parse(readFileSync(join(REPO, "config/feeds.json"), "utf8"));
  assert.deepEqual(problems(sources, [...cfg.news, ...cfg.news_general, ...[...cfg.rss, ...cfg.index].map((r: any) => r.url)]), []);
});
test("a failed gate or a stopped source is out whatever it scores", () => {
  const s: Source = { id: "x", name: "x", url: "https://x.test", kind: "record", status: "use", record: "primary", adds: "money", gap: "none", standing: "official", fresh: "daily", upkeep: "api" };
  assert.equal(score(s), 100);
  assert.equal(verdict(s), "include");
  assert.equal(verdict({ ...s, failed: "access" }), "out");
  assert.equal(verdict({ ...s, fresh: "stopped" }), "out");
  assert.throws(() => score({ ...s, adds: "vibes" }));
});
test("Colorado bill numbers and dated positions", () => {
  assert.equal(coKey("SB25-0318"), "SB25-318");
  assert.equal(coKey("SB25B-004"), "SB25B-004");
  assert.equal(coKey("HB25-1212"), "HB25-1212");
  assert.deepEqual(coPositions("Opposing 04/12/2024 to 05/01/2024, Amending 05/01/2024 to 06/30/2024"),
    [{ filed: "Opposing", first: "2024-04-12", last: "2024-05-01" }, { filed: "Amending", first: "2024-05-01", last: "2024-06-30" }]);
});
test("only for and against count as sides", () => {
  assert.equal(positionOf("Against"), "oppose");
  assert.equal(positionOf("Undecided"), "neutral");
  assert.equal(positionOf("On"), "neutral");
  assert.equal(positionOf("Description"), null);
});
test("Iowa and Nebraska tables", () => {
  assert.deepEqual(parseIowa(`<table id="declarationsTable"><tr><td>HF 2</td><td>x</td></tr><tr><td>HF 1</td><td>A. Person</td><td>Against</td><td>Example &amp; Co</td><td>1/5/2026 9:00 AM</td></tr></table>`, "HF1"),
    [{ filed: "Against", org: "Example & Co", date: "2026-01-05" }]);
  assert.deepEqual(parseNebraska(`<tr><td>A Firm</td><td>Anthropic, PBC</td><td>Support</td><td>View</td></tr><tr><td>a</td><td>b</td></tr>`), [{ org: "Anthropic, PBC", filed: "Support" }]);
  assert.deepEqual(parseNebraska(`<tr><td>A Firm</td><td><a href="view.php?link=view_principal&id=25">Example Operating, L...</a></td><td>Oppose</td><td>View</td></tr>`), [{ org: "Example Operating, L...", filed: "Oppose", cut: "25" }]);
  assert.equal(nebraskaName(`<span id="PrincipalName">Example Operating, LLC </span><br>`), "Example Operating, LLC");
});
test("Texas keeps organizations and drops people speaking for themselves", () => {
  const rows = parseTexas("<p>For :</p><p>Doe, Jane (Self; Example Action)</p><p>Roe, Rick (Self)</p><p>Against :</p><p>Poe, Pat (Example Tech)</p><p>On :</p><p>Loe, Lee (Self)</p>");
  assert.deepEqual(rows, [{ org: "Example Action", filed: "For" }, { org: "Example Tech", filed: "Against" }]);
});
test("a group is found under its name with or without its initials", () => {
  const names = namesFor({ id: "ccia", name: "Computer & Communications Industry Association (CCIA)" }).map((t) => t.join(" "));
  assert.deepEqual(names, ["COMPUTER COMMUNICATIONS INDUSTRY ASSOCIATION", "COMPUTER COMMUNICATIONS INDUSTRY ASSOCIATION CCIA"]);
});
test("New York budget bills are recognized, and other bills are not", () => {
  for (const b of ["S 3008", "A 3000", "S 9005", "A 10008"]) assert.ok(nyBudget(b), b);
  for (const b of ["S 6953", "A 9005", "S 10008", "S 30081"]) assert.ok(!nyBudget(b), b);
});
test("a group's side is its latest position, and a split record has none", () => {
  assert.equal(side([{ position: "monitor", last: "2025-02-01" }, { position: "oppose", last: "2025-05-01" }]), "oppose");
  assert.equal(side([{ position: "oppose", last: "2025-02-01" }, { position: "amend", last: "2025-05-01" }]), null);
  assert.equal(side([{ position: "oppose", last: null }, { position: "neutral", last: null }]), null);
  assert.equal(side([{ position: "support", last: null }]), "support");
  assert.equal(side([{ position: "lobbied", last: "2025-06-30" }]), null);
});
test("repeat rows fold into one, spanning the dates", () => {
  const bill = { id: "b", identifier: "HF 1", session: "2025", node_id: null }, r = { bill, position: "support" as const, filed: "For", source: "s" };
  const [a, ...rest] = fold([{ ...r, org: "Example\nInc.", first: "2025-02-01", last: "2025-02-01", url: "u1" }, { ...r, org: "EXAMPLE INC", first: "2025-01-01", last: "2025-03-01", url: "u2" }]);
  assert.equal(rest.length, 0);
  assert.deepEqual([a.first, a.last, a.url], ["2025-01-01", "2025-03-01", "u2"]);
});
test("a general outlet's item is opened only if its feed text mentions AI", () => {
  assert.ok(mentionsAI({ title: "Senate passes bill", "content:encoded": "<p>The bill covers <b>artificial intelligence</b>.</p>" }));
  assert.ok(!mentionsAI({ title: "Governor said it again", summary: "Rain in the plains", categories: ["Weather"] }));
});
test("a bill page lists a group once, under its latest position", () => {
  const r = { node_name: null, first: "2025-01-01", source: "s", url: "u" };
  const g = standings([
    { ...r, org_key: "GOOGLE", org_name: "Google LLC", node_id: "google", node_name: "Google", position: "monitor", last: "2025-02-01" },
    { ...r, org_key: "GOOGLE ITS AFFILIATES", org_name: "Google LLC and its Affiliates", node_id: "google", node_name: "Google", position: "oppose", last: "2025-05-01" },
    { ...r, org_key: "B", org_name: "B Group", node_id: null, position: "support", last: null },
    { ...r, org_key: "B", org_name: "B Group", node_id: null, position: "neutral", last: null },
  ] as PositionRow[]);
  assert.deepEqual(g.map((x) => [x.name, x.standing, x.before]), [["Google", "oppose", ["monitor"]], ["B Group", "split", []]]);
});
