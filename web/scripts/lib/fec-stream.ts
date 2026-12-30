// Read an FEC bulk zip line by line as it downloads, storing nothing. FEC puts the full data file first in each archive
// (indiv26.zip repeats the same lines by date after it), so reading stops at the end of the first entry: about half of
// indiv26.zip is never downloaded.
import { createInflateRaw } from "node:zlib";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { politeFetch } from "./ingest.ts";

export const BULK = "https://www.fec.gov/files/bulk-downloads";

/** When FEC last rebuilt a file, or null if it won't say. */
export async function lastModified(url: string): Promise<string | null> {
  const r = await politeFetch(url, { method: "HEAD" });
  return r.ok ? r.headers.get("last-modified") : null;
}

/** Calls onLine for each line of the zip's first entry, and returns how many lines it read. Throws if the entry is cut short. */
export async function eachZipLine(url: string, onLine: (line: string) => void): Promise<number> {
  const res = await politeFetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const src = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
  const inflate = createInflateRaw();
  let head: Buffer | null = Buffer.alloc(0);
  let done = false;
  const pump = (async () => {
    try {
      for await (const chunk of src) {
        if (done) break;
        let b = Buffer.from(chunk);
        if (head) {
          head = Buffer.concat([head, b]);
          if (head.length < 30) continue;
          if (head.readUInt32LE(0) !== 0x04034b50) throw new Error(`${url}: not a zip`);
          if (head.readUInt16LE(8) !== 8) throw new Error(`${url}: zip method ${head.readUInt16LE(8)} not supported`);
          const start = 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
          if (head.length < start) continue;
          b = head.subarray(start); head = null;
        }
        // Wait for room, or for the end of the entry (after which the inflater takes no more input).
        if (!inflate.write(b)) await new Promise<void>((r) => {
          const go = () => { inflate.off("drain", go); inflate.off("end", go); inflate.off("close", go); r(); };
          inflate.once("drain", go); inflate.once("end", go); inflate.once("close", go);
        });
      }
      if (!done) inflate.end();
    } catch (e) { if (!done) inflate.destroy(e as Error); }
  })();
  inflate.once("end", () => { done = true; src.destroy(); });
  let n = 0, failed: Error | null = null;
  inflate.once("error", (e) => { failed = e; });
  inflate.setEncoding("latin1");
  for await (const line of createInterface({ input: inflate, crlfDelay: Infinity })) { n++; onLine(line); }
  await pump;
  if (failed) throw failed;
  if (!n) throw new Error(`${url}: no lines`);
  return n;
}
