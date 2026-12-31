// Remove independent-expenditure rows that repeat money already inside a later, longer FEC report. A PAC files a 24- or
// 48-hour notice for each purchase, then a periodic report that lists the same purchases again; these seven were entered
// from both (found 2026-12-30, when three PACs' rows added to more than the FEC's totals).
//   Tomorrow Together  notice 2035479 (Oct 20) is inside report 2039187 (Oct 9 to 20): $923,871.29, the whole gap to the FEC
//   Think Big          notice 2031018 (Oct 19) is inside report 2039499 (Oct 2 to 19): $146,828.28, the whole gap
//   Abundant Future    notice 2047566 (Sep 21) is inside report 2047581 (Aug 1 to Sep 23): $198,250 of a $180,237 excess;
//                      it is the only notice dated within a report's period, and removing it leaves the rows $18,013 under the FEC's total
// Rows go to links_removed, each pointing to the row that covers it. --revert puts them back.
//   tsx scripts/fix/pac-repeats.ts [--dry-run] [--revert]
import "../env.ts";
import { pool } from "../../src/lib/db.ts";
import { notifySite } from "../lib/ingest.ts";

const TAG = "pac-repeats-2026";
const PAIRS = [["C00958603", "2035479", "2039187"], ["C00923417", "2031018", "2039499"], ["C00922229", "2047566", "2047581"]];
const dry = process.argv.includes("--dry-run"), revert = process.argv.includes("--revert");
const c = await pool.connect();
try {
  await c.query("BEGIN");
  await c.query("SELECT set_config('mb.actor', $1, true)", [TAG]);
  const cols = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_name='links' ORDER BY ordinal_position`)).rows.map((r) => r.column_name).join(", ");
  if (revert) {
    const r = await c.query(`WITH back AS (DELETE FROM links_removed WHERE reason LIKE $1 RETURNING *) INSERT INTO links (${cols}) SELECT ${cols} FROM back RETURNING id`, [`${TAG}:%`]);
    console.log(`restored ${r.rowCount} rows`);
  } else for (const [com, notice, report] of PAIRS) {
    const { rows } = await c.query(`SELECT a.id, a.from_id, a.to_id, a.amount::float8 AS amount, b.id AS kept, b.amount::float8 AS within FROM links a
      JOIN links b ON b.from_id=a.from_id AND b.to_id=a.to_id AND b.stance=a.stance AND b.subtype=a.subtype AND b.source_url LIKE $2 AND a.date_start BETWEEN b.date_start AND b.date_end AND b.amount >= a.amount
      WHERE a.type='money' AND a.source_url LIKE $1`, [`%/${com}/${notice}/%`, `%/${com}/${report}/%`]);
    for (const r of rows) {
      console.log(`${r.from_id} -> ${r.to_id}: $${r.amount} (row ${r.id}) is inside $${r.within} (row ${r.kept})`);
      await c.query(`INSERT INTO links_removed (${cols}, reason, kept_id) SELECT ${cols}, $2, $3 FROM links WHERE id=$1`, [r.id, `${TAG}: FEC filing ${notice} is repeated in ${report}`, r.kept]);
      await c.query(`DELETE FROM links WHERE id=$1`, [r.id]);
    }
  }
  await c.query(dry ? "ROLLBACK" : "COMMIT");
  if (dry) console.log("dry run: nothing changed");
} catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
if (!dry) await notifySite();
await pool.end();
