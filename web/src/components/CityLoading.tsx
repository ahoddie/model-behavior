// The loading state: a small city builds itself window by window, left to right, then goes dark and starts again.
// The same windows as the homepage's money city. It waits a moment before appearing, so a quick page never flashes it.
const TOWERS = [3, 5, 4, 8, 6, 3, 2, 4, 7, 5, 3]; // height of each, in windows
const COLS = 3, C = 7, GAP = 6, TOP = Math.max(...TOWERS), W = TOWERS.length * (COLS * C + GAP) - GAP;
const BLUE = new Set(["1-2-1", "3-6-1", "4-1-0", "8-4-2", "9-3-1"]);

export default function CityLoading({ page = false }: { page?: boolean }) {
  return (
    <div className={`cl${page ? " page" : ""}`} role="status">
      <svg viewBox={`0 0 ${W} ${TOP * C + 2}`} width={W} height={TOP * C + 2} aria-hidden>
        {TOWERS.flatMap((h, t) => Array.from({ length: h * COLS }, (_, k) => {
          const row = Math.floor(k / COLS), col = k % COLS;
          return <rect key={`${t}-${k}`} className={BLUE.has(`${t}-${row}-${col}`) ? "b" : undefined} x={t * (COLS * C + GAP) + col * C + 1} y={(TOP - row - 1) * C + 1} width={C - 2.4} height={C - 2.4}
            style={{ animationDelay: `${t * 90 + row * 55 + col * 18}ms` }} />;
        }))}
        <path d={`M0 ${TOP * C + 1}H${W}`} />
      </svg>
      <span className="sr-only">Loading</span>
    </div>
  );
}
