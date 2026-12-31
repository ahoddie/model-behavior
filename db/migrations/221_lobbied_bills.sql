-- Federal bills named in LDA lobbying reports (filled by web/scripts/lobbied-bills.ts). Additive only; safe to re-run.
-- These bills are kept out of the bills table on purpose: the Policy page lists that table as AI bills, and most bills a
-- lobbying report names are about something else.

CREATE TABLE IF NOT EXISTS lobbied_bills (
  id               text PRIMARY KEY,             -- us-119-hr3838, the same form as bills.id
  congress         int  NOT NULL,
  bill_type        text NOT NULL CHECK (bill_type IN ('hr','s','hjres','sjres')),
  number           int  NOT NULL,
  identifier       text NOT NULL,                -- 'H.R. 3838'
  title            text NOT NULL,
  introduced_date  date,
  stage            text NOT NULL CHECK (stage IN ('proposed','introduced','in_committee','passed_one_chamber','passed_legislature','enacted','vetoed','failed')),
  stage_date       date,
  status_text      text,                         -- the latest action, verbatim from the source
  status_date      date,
  source_url       source_url NOT NULL,          -- the official bill page
  data_url         source_url NOT NULL,          -- the GovInfo record it was read from
  -- ai: about AI. vehicle: a broad bill that can carry AI provisions (the defense bill, say). other: kept here, not shown.
  relevance        text NOT NULL CHECK (relevance IN ('ai','vehicle','other')),
  relevance_reason text NOT NULL,                -- the rule that decided it
  checked_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (congress, bill_type, number)
);

-- One row per bill number per report.
CREATE TABLE IF NOT EXISTS lobbying_bill_mentions (
  filing_id   bigint NOT NULL REFERENCES filings(id) ON DELETE CASCADE,
  node_id     text   NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, -- the organization the report was filed for
  named       text   NOT NULL,                   -- normalized number, 'hr3838'
  as_written  text   NOT NULL,                   -- as the report writes it, 'H.R.3838'
  bill_id     text   REFERENCES lobbied_bills(id),
  -- A report gives a number but rarely the Congress, and numbers restart every two years.
  --   title: the report's own words match a title of this bill.
  --   number: no title in the report; the Congress is the one sitting that quarter, and the bill existed by then.
  --   uncertain: the words near the number match no title of the bill, or only an earlier Congress has the number.
  --   unresolved: no bill found with that number (bill_id is null).
  match       text   NOT NULL CHECK (match IN ('title','number','uncertain','unresolved')),
  note        text,                              -- why, for uncertain and unresolved rows
  PRIMARY KEY (filing_id, named),
  CHECK ((bill_id IS NULL) = (match = 'unresolved'))
);
CREATE INDEX IF NOT EXISTS lobbying_bill_mentions_bill ON lobbying_bill_mentions (bill_id);
CREATE INDEX IF NOT EXISTS lobbying_bill_mentions_node ON lobbying_bill_mentions (node_id);
