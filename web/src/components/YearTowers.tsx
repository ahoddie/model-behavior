import type { TrendYear } from "@/components/TrendChart";

// Positions by year in the same windows as the money city: one window is one position on a bill or rule.
const COLS = 8, C = 11;
export default function YearTowers({ years, current }: { years: TrendYear[]; current: number }) {
  return (
    <ol className="yt">{years.map((y) => {
      const n = y.support + y.mixed + y.oppose, rows = Math.max(1, Math.ceil(n / COLS)), h = rows * C;
      return (
        <li key={y.y} title={`${y.y}: ${y.support} supported, ${y.mixed} mixed or conditional, and ${y.oppose} opposed`}>
          <span className="yt-n">{n}</span>
          <svg viewBox={`0 0 ${COLS * C} ${h}`} role="img" aria-label={`${y.support} supported, ${y.mixed} mixed or conditional, and ${y.oppose} opposed`}>
            {Array.from({ length: n }, (_, k) => {
              const cls = k < y.support ? "s" : k < y.support + y.mixed ? "m" : "o";
              return <rect key={k} className={`w-${cls}`} x={(k % COLS) * C + 2} y={h - (Math.floor(k / COLS) + 1) * C + 2} width={C - 4} height={C - 4} />;
            })}
          </svg>
          <b>{y.y}</b>{y.y === current && <small>so far</small>}
        </li>
      );
    })}</ol>
  );
}
