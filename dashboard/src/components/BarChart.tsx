import { useState } from 'react';

export interface Bar {
  label: string;
  value: number;
  /** Tooltip text; defaults to `label: value`. */
  tip?: string;
}

/** Single-series vertical bar chart: thin bars, 4px rounded tops, recessive grid, hover tooltip. */
export function BarChart({ bars, height = 200, unit = '' }: { bars: Bar[]; height?: number; unit?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720;
  const padL = 40;
  const padB = 24;
  const padT = 8;
  const max = Math.max(1, ...bars.map((b) => b.value));
  const niceMax = niceCeil(max);
  const ticks = [0, niceMax / 2, niceMax];
  const plotW = W - padL;
  const plotH = height - padB - padT;
  const slot = plotW / Math.max(1, bars.length);
  const barW = Math.max(4, Math.min(28, slot * 0.6));
  const y = (v: number) => padT + plotH - (v / niceMax) * plotH;
  const labelEvery = Math.ceil(bars.length / 10);

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label="bar chart" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
            <text x={padL - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="var(--text-3)">
              {fmtTick(t)}
            </text>
          </g>
        ))}
        {bars.map((b, i) => {
          const cx = padL + slot * i + slot / 2;
          const top = y(b.value);
          const h = padT + plotH - top;
          return (
            <g key={b.label + i} onMouseEnter={() => setHover(i)}>
              <rect x={padL + slot * i} y={padT} width={slot} height={plotH} fill="transparent" />
              {h > 0 && (
                <path d={roundedTop(cx - barW / 2, top, barW, h, Math.min(4, barW / 2, h))} fill={hover === i ? 'var(--mark-hover)' : 'var(--mark)'} />
              )}
              {i % labelEvery === 0 && (
                <text x={cx} y={height - 6} textAnchor="middle" fontSize="11" fill="var(--text-3)">
                  {b.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && bars[hover] && (
        <div
          className="tip"
          style={{
            left: `${((padL + slot * hover + slot / 2) / W) * 100}%`,
            top: `${(y(bars[hover]!.value) / height) * 100}%`,
          }}
        >
          {bars[hover]!.tip ?? `${bars[hover]!.label}: ${bars[hover]!.value}${unit}`}
        </div>
      )}
    </div>
  );
}

function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

function niceCeil(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function fmtTick(v: number): string {
  return v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(+v.toFixed(1));
}
