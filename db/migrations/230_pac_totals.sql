-- What each PAC on the map is for, and what it spent. Written by web/scripts/importers/fec-bulk.ts from config/pac-focus.json
-- (the reviewed list) and the FEC's bulk files. AI-focused and crypto PACs also have a link per candidate; for general PACs
-- this total is all that is stored, so the map doesn't fill with candidates who have no tie to AI. Additive; safe to re-run.
CREATE TABLE IF NOT EXISTS pac_totals (
  node_id       text NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  cycle         int  NOT NULL,                -- the two-year election cycle, by its even year
  committee_id  text,                         -- null for state committees, which don't file with the FEC
  focus         text NOT NULL CHECK (focus IN ('ai','crypto','general')),
  focus_reason  text NOT NULL,
  focus_source  source_url NOT NULL,
  ie_support    numeric,                      -- independent expenditures from 24-hour, 48-hour, and regular reports, superseded filings left out
  ie_oppose     numeric,
  ie_total      numeric,                      -- the FEC's own summary total, plus lines dated after the last report it covers
  candidates    int,
  through       date,                         -- end of the last regular report the FEC has summarized
  source_url    source_url NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (node_id, cycle)
);
