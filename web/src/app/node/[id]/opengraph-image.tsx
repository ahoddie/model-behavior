import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MARK_BOTTOM, MARK_MID, MARK_TOP } from "@/components/Logo";
import { SITE_NAME } from "@/lib/brand";
import { getNodeMeta } from "@/lib/meta";

// The preview shown when a profile is shared: its type, name, and up to two figures from the record. Light colors from the
// brand page; money is ochre, as on the site. The fonts are the site's own, saved as TTF because the image renderer can't
// read the WOFF2 files next/font serves.
export const alt = `Profile card from ${SITE_NAME}: name, type, and figures on record`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const INK = "#17171C", PAPER = "#F2EEE3", CARBON = "#2A2FB5", OCHRE = "#7A5A12", MUTED = "#55534B", RULE = "#D8D2C2";
const WIDTH = 1056;
const font = (f: string) => readFile(join(process.cwd(), "assets/fonts", f));

// Long names step down in size, and no single word may run past the edge.
function nameSize(name: string) {
  const n = name.length, word = Math.max(...name.split(/[\s-]+/).map((w) => w.length));
  const s = n <= 14 ? 100 : n <= 26 ? 82 : n <= 44 ? 64 : n <= 75 ? 50 : 40;
  return Math.min(s, Math.floor(WIDTH / (word * 0.86)));
}

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [m, caslon, regular, bold] = await Promise.all([getNodeMeta(id), font("LibreCaslonText-Bold.ttf"), font("Brygada1918-Regular.ttf"), font("Brygada1918-Bold.ttf")]);
  if (!m) return new Response("not found", { status: 404 });
  const name = m.bill?.title ?? m.name;
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: PAPER, color: INK, fontFamily: "Brygada", padding: "56px 72px 0", borderBottom: `14px solid ${INK}` }}>
      <div style={{ display: "flex", alignItems: "center" }}>
        <svg width="52" height="52" viewBox="0 0 32 32">
          <g fill="none" stroke={INK} strokeWidth="3.4"><path d={MARK_TOP} /><path d={MARK_MID} /><path d={MARK_BOTTOM} /></g>
          <circle cx="19" cy="16" r="5" fill={CARBON} />
        </svg>
        <div style={{ marginLeft: 14, fontFamily: "Caslon", fontSize: 30 }}>{SITE_NAME}</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center" }}>
        <div style={{ fontSize: 32, color: MUTED, marginBottom: 12 }}>{m.kind}</div>
        <div style={{ display: "block", lineClamp: 4, width: WIDTH, fontFamily: "Caslon", fontSize: nameSize(name), lineHeight: 1.08, textTransform: "uppercase" }}>{name}</div>
      </div>
      {m.figures.length > 0 && (
        <div style={{ display: "flex", borderTop: `2px solid ${RULE}`, padding: "22px 0 30px" }}>
          {m.figures.map((f) => (
            <div key={f.label} style={{ display: "flex", flexDirection: "column", marginRight: 84 }}>
              <div style={{ fontWeight: 700, fontSize: 56, lineHeight: 1.1, color: f.money ? OCHRE : INK }}>{f.value}</div>
              <div style={{ fontSize: 28, color: MUTED }}>{`${f.label}, on record`}</div>
            </div>
          ))}
        </div>
      )}
    </div>,
    { ...size,
      // The figures change as filings arrive, so a copy is kept for a day, not for good.
      headers: { "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800" },
      fonts: [{ name: "Caslon", data: caslon, weight: 700 }, { name: "Brygada", data: regular, weight: 400 }, { name: "Brygada", data: bold, weight: 700 }] });
}
