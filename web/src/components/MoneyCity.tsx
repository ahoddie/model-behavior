"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "@/components/Link";
import { fmtMoney } from "@/lib/format";
import type { CityData, CityTower } from "@/lib/city";

// The money as a city. Every tower is the same width and every window is $1 million, so height is the amount.
// Givers stand on the San Francisco side, recipients on the Washington side. Pointing at a tower types code into its
// windows, as in the title, and lights the windows its money paid for on the other side.
const COLS = 10;
const CODE = "importtorch;x=self.fc1(x)loss.backward()optim.step()a=q@k.T/d**.5w-=lr*w.gradlogits=model(x)h=h+attn(h)z=W@x+b";
const windows = (n: number) => Math.max(1, Math.round(n / 1e6));
const short = (n: string) => n.replace(/\s*\([^)]*\)\s*$/, "");

// Rooflines in the same pen line as the skyline in the title: San Francisco's on the left, Washington's on the right.
const ROOFS = {
  sf: ["M0 22H60 M30 22V2 M24 22V14H36V22", "M0 22Q30 2 60 22", "M0 22L30 4L60 22", "M0 22H60 M8 22V14H52V22", "M0 22V12H44V22 M0 22H60", "M0 22L60 10V22", "M0 22H60 M14 22V8 M46 22V8", "M0 22H60 M20 22V15H40V22"],
  dc: ["M0 22H60 M12 22Q30 -4 48 22 M30 9V1", "M0 22L30 8L60 22", "M0 22H60 M22 22V10L30 2L38 10V22", "M0 22H60 M6 22V15H54V22", "M0 22L30 11L60 22", "M0 22H60 M18 22Q30 8 42 22", "M0 22H60 M6 22V15H54V22", "M0 22L30 11L60 22"],
};

function Tower({ t, i, side, cell, state, lit, onPick, setRef }: {
  t: CityTower; i: number; side: "sf" | "dc"; cell: number; state: "idle" | "on" | "off"; lit: number;
  onPick: (side: "sf" | "dc", id: string) => void; setRef: (el: HTMLElement | null) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const n = windows(t.total), rows = Math.ceil(n / COLS), w = COLS * cell, h = rows * cell;
  useEffect(() => {
    const c = ref.current!, dpr = Math.min(window.devicePixelRatio || 1, 2), g = c.getContext("2d")!;
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = (tick: number) => {
      const cs = getComputedStyle(c), ink = cs.getPropertyValue("--ink"), blue = cs.getPropertyValue("--carbon"), dim = cs.getPropertyValue("--window-off");
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      g.font = `700 ${cell * 1.35}px ${cs.fontFamily}`; g.textAlign = "center"; g.textBaseline = "middle";
      for (let k = 0; k < n; k++) { // from the ground up, left to right
        const x = (k % COLS) * cell, y = h - (Math.floor(k / COLS) + 1) * cell;
        if (state === "on") {
          g.fillStyle = blue;
          const s = Math.floor(k * 7.3 + i * 13) + (((k * 31) % 5) + tick >> 2);
          g.fillText(CODE[s % CODE.length], x + cell / 2, y + cell / 2);
        } else {
          g.fillStyle = k < lit ? blue : state === "off" ? dim : ink;
          g.fillRect(x + cell * 0.17, y + cell * 0.17, cell * 0.66, cell * 0.66);
        }
      }
    };
    draw(0);
    const mo = new MutationObserver(() => draw(0));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    let tick = 0;
    const id = state === "on" && !still ? setInterval(() => draw(++tick), 110) : undefined;
    return () => { mo.disconnect(); clearInterval(id); };
  }, [n, w, h, cell, state, lit, i]);
  return (
    <li className={`mc-tower ${state}${lit ? " lit" : ""}`} style={{ width: w }}>
      <button type="button" aria-pressed={state === "on"} onPointerEnter={(e) => e.pointerType === "mouse" && onPick(side, t.id)} onFocus={() => onPick(side, t.id)} onClick={() => onPick(side, t.id)}
        aria-label={`${t.name}: ${fmtMoney(t.total)} ${side === "sf" ? "given" : "received"}`}>
        <span className="mc-amt" ref={setRef}>{fmtMoney(t.total)}</span>
        <svg className="mc-roof" viewBox="0 0 60 23" width={w} height={w * 0.383} aria-hidden><path d={ROOFS[side][i]} /></svg>
        <canvas ref={ref} className="mc-win" style={{ width: w, height: h }} aria-hidden />
      </button>
      <span className="mc-name" aria-hidden>{short(t.name)}</span>
    </li>
  );
}

export default function MoneyCity({ data, direct }: { data: CityData; direct: number }) {
  const box = useRef<HTMLDivElement>(null);
  const tops = useRef(new Map<string, HTMLElement>());
  const [width, setWidth] = useState(1192);
  const [pick, setPick] = useState<{ side: "sf" | "dc"; id: string } | null>(null);
  const [arcs, setArcs] = useState<string[]>([]);
  const stacked = width < 820, shown = stacked ? 5 : 8;
  const cell = Math.min(6, Math.max(4, ((stacked ? width : (width - 56) / 2) / shown - 10) / COLS));
  const givers = data.givers.slice(0, shown), recipients = data.recipients.slice(0, shown);

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);

  const mine = pick ? data.pairs.filter((p) => (pick.side === "sf" ? p.f : p.t) === pick.id && (pick.side === "sf" ? recipients : givers).some((x) => x.id === (pick.side === "sf" ? p.t : p.f))).sort((a, b) => b.amount - a.amount) : [];
  const litOf = (side: "sf" | "dc", id: string) => { const p = pick && side !== pick.side && mine.find((x) => (side === "sf" ? x.f : x.t) === id); return p ? windows(p.amount) : 0; };
  const onPick = useCallback((side: "sf" | "dc", id: string) => setPick((p) => (p?.id === id && p.side === side ? p : { side, id })), []);

  // One line over the rooftops for each payment between the picked tower and a tower on the other side.
  useEffect(() => {
    if (!pick || stacked) return;
    const frame = requestAnimationFrame(() => {
      const b = box.current!.getBoundingClientRect();
      const at = (k: string) => { const r = tops.current.get(k)?.getBoundingClientRect(); return r ? [r.left + r.width / 2 - b.left, r.top - b.top - 4] : null; };
      setArcs(mine.flatMap((p) => {
        const a = at(`sf:${p.f}`), z = at(`dc:${p.t}`);
        if (!a || !z) return [];
        const top = Math.max(4, Math.min(a[1], z[1]) - 40);
        return [`M${a[0]} ${a[1]}C${a[0] + (z[0] - a[0]) * 0.25} ${top} ${a[0] + (z[0] - a[0]) * 0.75} ${top} ${z[0]} ${z[1]}`];
      }));
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick, width, stacked]);

  const who = pick && (pick.side === "sf" ? givers : recipients).find((x) => x.id === pick.id);
  const nameOf = (id: string) => short([...givers, ...recipients].find((x) => x.id === id)?.name ?? "");
  const city = (side: "sf" | "dc", rows: CityTower[]) => (
    <div className="mc-side">
      <ol className="mc-row">{(side === "sf" && !stacked ? [...rows].reverse() : rows).map((t) => {
        const i = rows.indexOf(t), on = pick?.side === side && pick.id === t.id, lit = litOf(side, t.id);
        return <Tower key={t.id} t={t} i={i} side={side} cell={cell} state={on ? "on" : pick ? "off" : "idle"} lit={lit} onPick={onPick}
          setRef={(el) => { if (el) tops.current.set(`${side}:${t.id}`, el); else tops.current.delete(`${side}:${t.id}`); }} />;
      })}</ol>
    </div>
  );
  return (
    <figure className="mc">
      <figcaption className="mc-cap" aria-live="polite">
        {who && pick ? (
          <p><Link href={`/node/${who.id}`}>{short(who.name)}</Link> {pick.side === "sf" ? "gave" : "received"} {fmtMoney(who.total)} {pick.side === "sf" ? "to" : "from"} {who.n} {pick.side === "sf" ? (who.n === 1 ? "recipient" : "recipients") : (who.n === 1 ? "giver" : "givers")}
            {mine.length > 0 && <>, including {mine.slice(0, 3).map((p, i, all) => <span key={p.f + p.t}>{i > 0 && (all.length > 2 ? ", " : " ")}{i > 0 && i === all.length - 1 && "and "}{fmtMoney(p.amount)} {pick.side === "sf" ? "to" : "from"} {nameOf(pick.side === "sf" ? p.t : p.f)}</span>)}</>}.</p>
        ) : <p>{fmtMoney(direct)} in direct giving. Every window is $1 million.</p>}
      </figcaption>
      <div className="mc-city" ref={box}>
        <svg className="mc-arcs" aria-hidden>{(pick && !stacked ? arcs : []).map((d) => <path key={d} d={d} pathLength={1} />)}</svg>
        {city("sf", givers)}
        {city("dc", recipients)}
      </div>
      <div className="mc-ends" aria-hidden><span>The largest givers</span><span>The largest recipients</span></div>
    </figure>
  );
}
