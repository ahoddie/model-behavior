// Reads single tables out of a large PostgreSQL dump on the web, without downloading the rest. A dump made with
// pg_dump's custom format opens with a table of contents that says where each table's rows start, so a request for a
// range of bytes fetches one table. Rows arrive as COPY text, one at a time, so memory stays small.
import { createInflate } from "node:zlib";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
import { politeFetch, sleep } from "./ingest.ts";

type Entry = { tag: string; offset: number; columns: string[] };
export type Dump = { url: string; size: number; modified: string; tables: Map<string, Entry & { bytes: number }> };
export type Row = Record<string, string | null>;

/** The table of contents, or null when there is no such file. */
export async function openDump(url: string): Promise<Dump | null> {
  const head = await politeFetch(url, { method: "HEAD" });
  if (head.status === 403 || head.status === 404) return null;
  if (!head.ok) throw new Error(`${url}: HTTP ${head.status}`);
  const size = Number(head.headers.get("content-length")), modified = new Date(head.headers.get("last-modified") ?? 0).toISOString();
  const res = await politeFetch(url, { headers: { Range: "bytes=0-1999999" } });
  if (res.status !== 206) throw new Error(`${url}: HTTP ${res.status} for part of the file`);
  const b = Buffer.from(await res.arrayBuffer());
  if (b.toString("latin1", 0, 5) !== "PGDMP") throw new Error(`${url}: not a PostgreSQL dump`);
  let p = 5;
  const version = b[p++] * 100 + b[p++]; p++;
  const intSize = b[p++], offSize = b[p++], format = b[p++];
  if (format !== 1 || version < 112 || version > 114) throw new Error(`${url}: dump format ${version}/${format} is not one this reads`);
  const int = () => { const neg = b[p++]; let v = 0; for (let i = 0; i < intSize; i++) v += b[p++] * 2 ** (8 * i); return neg ? -v : v; };
  const str = () => { const n = int(); if (n < 0) return null; const s = b.toString("utf8", p, p + n); p += n; return s; };
  for (let i = 0; i < 8; i++) int(); // compression, then the date
  for (let i = 0; i < 3; i++) str(); // database name and versions
  const entries: Entry[] = [];
  for (let n = int(); n > 0; n--) {
    int(); int(); str(); str();
    const tag = str() ?? "", kind = str(); int(); str(); str();
    const copy = str() ?? ""; str(); str(); if (version >= 114) str(); str(); str();
    while (str() !== null);
    const has = b[p++]; let offset = 0; for (let k = 0; k < offSize; k++) offset += b[p++] * 2 ** (8 * k);
    if (kind === "TABLE DATA" && has === 2) entries.push({ tag, offset, columns: (copy.match(/\(([^)]*)\)/)?.[1] ?? "").split(",").map((c) => c.trim().replace(/"/g, "")) });
  }
  if (p > b.length) throw new Error(`${url}: the table of contents is longer than expected`);
  entries.sort((x, y) => x.offset - y.offset);
  return { url, size, modified, tables: new Map(entries.map((e, i) => [e.tag, { ...e, bytes: (entries[i + 1]?.offset ?? size) - e.offset }])) };
}

/** Bytes from..to of the file. A dropped connection picks up where it stopped. */
async function* range(url: string, from: number, to: number): AsyncGenerator<Buffer> {
  let at = from;
  for (let tries = 0; at < to;) {
    const start = at;
    try {
      const res = await politeFetch(url, { headers: { Range: `bytes=${at}-${to - 1}` } });
      if (res.status !== 206) throw new Error(`HTTP ${res.status}`);
      for await (const chunk of res.body as any) { at += chunk.length; yield Buffer.from(chunk); }
    } catch (e) {
      if (at > start) tries = 0;
      if (++tries > 4) throw new Error(`${url}: ${(e as Error).message} at byte ${at}`);
      await sleep(5000 * tries);
    }
  }
}

/** The compressed rows, with the dump's own block lengths taken out. */
async function* blocks(url: string, from: number, to: number): AsyncGenerator<Buffer> {
  let buf: Buffer = Buffer.alloc(0), header = true;
  for await (const chunk of range(url, from, to)) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (header) { if (buf.length < 6) continue; if (buf[0] !== 1) throw new Error(`${url}: no rows at byte ${from}`); buf = buf.subarray(6); header = false; }
    while (buf.length >= 5) {
      const n = buf.readUInt32LE(1);
      if (n === 0) return;
      if (buf.length < 5 + n) break;
      yield buf.subarray(5, 5 + n); buf = buf.subarray(5 + n);
    }
  }
  throw new Error(`${url}: the table at byte ${from} was cut short`);
}

const ESC: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" };
const cell = (s: string) => (s === "\\N" ? null : s.includes("\\") ? s.replace(/\\(.)/g, (_, c) => ESC[c] ?? c) : s);

/** Each row of a table. `keep` sees the raw line first, so rows nobody wants are never taken apart. */
export async function* rows(dump: Dump, table: string, keep?: (line: string) => boolean): AsyncGenerator<Row> {
  const t = dump.tables.get(table);
  if (!t) throw new Error(`${dump.url}: no table ${table}`);
  const src = Readable.from(blocks(dump.url, t.offset, t.offset + t.bytes)), text = src.pipe(createInflate());
  src.on("error", (e) => text.destroy(e));
  for await (const line of createInterface({ input: text, crlfDelay: 0 })) {
    if (line === "\\." || !line || (keep && !keep(line))) continue;
    const c = line.split("\t");
    yield Object.fromEntries(t.columns.map((k, i) => [k, cell(c[i] ?? "\\N")]));
  }
}

/** A PostgreSQL text array, {a,"b c"}. */
export const list = (s: string | null): string[] =>
  !s || s === "{}" ? [] : [...s.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map((m) => m[1]?.replace(/\\(.)/g, "$1") ?? m[2]);
