// Who a news article credits with a quotation (lib/speaker.ts). The people and articles here are made up; each case has the
// shape of one the reader got wrong, or right, in December 2026. Run with: pnpm test:speaker
import { test } from "node:test";
import assert from "node:assert/strict";
import { saidBy } from "./lib/speaker.ts";

const person = (name: string) => ({ name, type: "person" }), lab = (name: string) => ({ name, type: "lab" }), group = (name: string) => ({ name, type: "think_tank" });
const Q = "We need clear rules before the next model ships";
const yes = (text: string, who: { name: string; type: string }, quote = Q) => assert.equal(saidBy(text, quote, who), true, text);
const no = (text: string, who: { name: string; type: string }, quote = Q) => assert.equal(saidBy(text, quote, who), false, text);

test("credits the person the sentence names", () => {
  yes(`“${Q},” CEO Ada Marsh said in a statement.`, person("Ada Marsh"));
  yes(`"${Q}," Marsh told reporters.`, person("Ada Marsh"));
  yes(`“${Q},” Ada Marsh of Northlight said.`, person("Ada Marsh"));
  yes(`“${Q},” added Vice Chair Ada Marsh. “It is late.”`, person("Ada Marsh"));
  yes(`“${Q},” Ada Marsh, director of the Rivers Program, said on Monday.`, person("Ada Marsh"));
  yes(`Marsh wrote in a post on Sunday that “${Q},” referring to the bill.`, person("Ada Marsh"));
  yes(`“It is late,” said Ada Marsh, director of the Rivers Program. “${Q}.”`, person("Ada Marsh"));
  yes(`Ada Marsh said the bill was late. “It is,” she said. “${Q},” she added.`, person("Ada Marsh"));
});
test("not someone who is only nearby", () => {
  no(`The panel will hear from Ada Marsh and Leo Finch. “${Q},” Rep. Kay Dunn said.`, person("Ada Marsh"));
  no(`Sen. Kay Dunn, D-Mass., whose panel has held hearings into Ada Marsh and chip exports, said, “${Q}.” And Ada Marsh left.`, person("Ada Marsh"));
  no(`Ada Marsh runs the lab. Ben Cole resigned. “${Q},” Cole wrote.`, person("Ada Marsh"));
  no(`“${Q},” said Kay Dunn of Northlight, where Ada Marsh works.`, person("Ada Marsh"));
  no(`“${Q},” Tom Marsh said. Ada Marsh did not reply.`, person("Ada Marsh"));
  no(`Kay Dunn said the bill was late. Ada Marsh listened. “${Q},” she said.`, person("Ada Marsh"));
});
test("not the reporter's own words between two quotations", () => {
  no(`“It is late,” Ada Marsh said. ${Q}, “or so they say,” Marsh said.`, person("Ada Marsh"));
  no(`${Q}, Ada Marsh said.`, person("Ada Marsh"));
});
test("a group speaks through its name, its leaders, and its spokespeople", () => {
  yes(`“${Q},” Northlight said in a statement.`, lab("Northlight"));
  yes(`“${Q},” said Ben Cole, a spokesman for Northlight.`, lab("Northlight"));
  yes(`“${Q},” Ben Cole, a senior fellow at the Rivers Institute, told the paper.`, group("Rivers Institute (RI)"));
  yes(`“${Q},” said Ben Cole, co-founder and CEO of Northlight.`, lab("Northlight"));
  yes(`“${Q},” said Ben Cole, founder of the Rivers Institute.`, group("Rivers Institute (RI)"));
  no(`Northlight co-founder Ben Cole recently said: “${Q}.”`, lab("Northlight"));
  no(`“${Q},” said Ben Cole, a founder of Northlight Capital.`, { name: "Northlight Capital", type: "investor" });
  no(`“${Q},” Ben Cole, who works on training at Northlight, wrote in a post.`, lab("Northlight"));
  no(`“${Q},” said Ben Cole, who formerly held a director role at Northlight.`, lab("Northlight"));
  no(`“${Q},” Cole said, noting the Northlight executive who said otherwise.`, lab("Northlight"));
  no(`Northlight is late. “${Q},” wrote Kay Dunn, a cryptographer.`, lab("Northlight"));
});
test("a quotation that is not in the article", () => no(`“It is late,” Ada Marsh said.`, person("Ada Marsh")));
