-- Who took a side on a state AI bill, from the state's own lobbying and hearing records (filled by
-- web/scripts/importers/state-positions.ts). Additive only; safe to re-run.
-- Organizations are kept under the name on the record, whether or not they are on the map: node_id is set only when the
-- name matches a group on the site. Private citizens who testify for themselves are never stored.

CREATE TABLE IF NOT EXISTS bill_positions (
  id           bigserial PRIMARY KEY,
  bill_id      text NOT NULL REFERENCES bills(id) ON UPDATE CASCADE ON DELETE CASCADE,
  org_key      text NOT NULL,                    -- the name reduced to its words, so "Meta, Inc." and "META INC" are one
  org_name     text NOT NULL,                    -- as the record writes it
  node_id      text REFERENCES nodes(id) ON UPDATE CASCADE ON DELETE SET NULL,
  -- support, oppose: the record says so. amend: wants changes. neutral: declared neutral, undecided, or testified "on" the
  -- bill. monitor: watching it. lobbied: the state records that they lobbied on it, not which side they took.
  position     text NOT NULL CHECK (position IN ('support','oppose','amend','neutral','monitor','lobbied')),
  as_filed     text NOT NULL,                    -- the record's own word: 'Against', 'Opposing', 'On'
  first_date   date,                             -- null when the record gives no date
  last_date    date,
  source       text NOT NULL,                    -- the id in config/sources.json
  source_url   source_url NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bill_id, org_key, position)
);
CREATE INDEX IF NOT EXISTS bill_positions_node ON bill_positions (node_id) WHERE node_id IS NOT NULL;
