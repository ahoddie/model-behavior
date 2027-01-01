# What counts as a source

Every source is judged the same way before anything is read from it. The verdicts are in [`config/sources.json`](../config/sources.json), including the sources that were turned down and why. To see the scores:

```bash
cd web && pnpm exec tsx scripts/source-rubric.ts
```

## 1. Five gates

A source must pass all five. Failing one rules it out, whatever else it offers.

| Gate | The question |
|---|---|
| `link` | Can each record be linked, so a reader can check it? |
| `access` | May it be read automatically? No login, CAPTCHA, or key we don't have, and its robots.txt and terms allow it. |
| `private` | Does it name organizations and officials acting in public? Records mostly about private citizens are out. |
| `subject` | Is it about who influences AI policy in the United States? |
| `record` | Is it dated, signed, and written by people? Anonymous, paid, and machine-written pages are out. |

## 2. A score out of 100

| | Most points | Fewer |
|---|---|---|
| **How close it is to the event** (25) | Primary record, 25 | Their own words, 20; reporting, 12; a repeat of someone else's reporting, 5 |
| **What it adds** (25) | Money, or the side someone took, 25 | Who hired or met whom, 20; a quote, 15; context, 8 |
| **The gap it fills** (20) | A state or subject with nothing yet, 20 | Thin coverage, 12; already covered, 4 |
| **Who stands behind it** (10) | A government, 10 | An edited newsroom or a named organization, 8 |
| **How fresh it is** (10) | Daily or weekly, 10 | Monthly or quarterly, 7; yearly, 4; stopped, out |
| **How well it will keep working** (10) | An open-data file or API, 10 | A feed, 9; a web page that has to be picked apart, 6 |

## 3. The verdict

- **65 or more: include.**
- **50 to 64: trial.** It is read, and judged on what it brings in.
- **Under 50: out.**

A trial ends once 20 of its quotes have been reviewed. If fewer than 1 in 5 were kept, it goes. `--record` prints the count for each outlet. The same test applies to a source that was included outright.

## Rules that hold for every source

- **Positions are copied, not read into.** "Against" in Texas and "Opposing" in Colorado are stored as opposed. Neutral, undecided, amending, monitoring, and lobbying on a bill are never shown as support or opposition.
- **Only the latest position makes a link on the map.** A group that is listed two ways at once gets none.
- **One payment is counted once.** New York City's amounts are left out, because New York State's reports can include the same payments.
- **Trade groups stay off the map.** They appear only as names on a bill's record, as the state wrote them.
- **People who testify for themselves are never stored.**
- **New York budget bills are skipped** when reading who lobbied on a bill, since they cover every subject.
