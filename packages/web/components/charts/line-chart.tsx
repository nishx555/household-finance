"use client";

import { useRef, useState } from "react";

import { ChartTooltipBox } from "./chart-tooltip";

export interface LinePoint {
  label: string;
  value: number;
}

/**
 * Minimal responsive line chart drawn with SVG. Uses a viewBox and width:100%
 * so it scales to any width without horizontal overflow. Hover (mouse) or tap
 * (touch) to highlight a point and show its tooltip via renderTooltip. Readable
 * month labels run along the x-axis (rendered as HTML so they stay crisp).
 */
export function LineChart({
  points,
  formatValue,
  renderTooltip,
  height = 180,
}: {
  points: LinePoint[];
  formatValue: (value: number) => string;
  renderTooltip?: (index: number) => React.ReactNode;
  height?: number;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [active, setActive] = useState<number | null>(null);

  if (points.length === 0) {
    return <p className="text-muted-foreground text-sm">No data yet.</p>;
  }

  const width = 320;
  const padX = 8;
  const padTop = 10;
  const padBottom = 10;
  const values = points.map((p) => p.value);
  const max = Math.max(...values);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const plotHeight = height - padTop - padBottom;
  const stepX = points.length > 1 ? (width - padX * 2) / (points.length - 1) : 0;

  const x = (i: number) => padX + i * stepX;
  const y = (v: number) => padTop + plotHeight - ((v - min) / range) * plotHeight;

  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(p.value)}`).join(" ");
  const areaPath = `${linePath} L${x(points.length - 1)},${y(min)} L${x(0)},${y(min)} Z`;
  const zeroY = y(0);

  const nearest = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    const ratio = (clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1))));
  };

  // Up to ~6 evenly spaced x-axis labels.
  const tickEvery = Math.max(1, Math.ceil(points.length / 6));
  const ticks = points
    .map((p, i) => ({ label: p.label, i }))
    .filter((t) => t.i % tickEvery === 0 || t.i === points.length - 1);

  return (
    <div className="flex flex-col gap-1">
      {renderTooltip && (
        <ChartTooltipBox>{active != null ? renderTooltip(active) : null}</ChartTooltipBox>
      )}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full touch-none"
        preserveAspectRatio="none"
        role="img"
        aria-label="Trend"
        onPointerMove={(e) => {
          if (e.pointerType === "mouse") setActive(nearest(e.clientX));
        }}
        onPointerDown={(e) => setActive(nearest(e.clientX))}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setActive(null);
        }}
      >
        {min < 0 && max > 0 && (
          <line
            x1={padX}
            x2={width - padX}
            y1={zeroY}
            y2={zeroY}
            stroke="hsl(var(--border))"
            strokeDasharray="3 3"
          />
        )}
        <path d={areaPath} fill="hsl(var(--primary))" opacity="0.08" />
        <path d={linePath} fill="none" stroke="hsl(var(--primary))" strokeWidth="2" />
        {active != null && (
          <line
            x1={x(active)}
            x2={x(active)}
            y1={padTop}
            y2={padTop + plotHeight}
            stroke="hsl(var(--primary))"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        )}
        {points.map((p, i) => (
          <circle
            key={`${p.label}-${i}`}
            cx={x(i)}
            cy={y(p.value)}
            r={active === i ? 3.5 : 2}
            fill="hsl(var(--primary))"
          />
        ))}
      </svg>
      <div className="text-muted-foreground flex justify-between text-[10px]">
        {ticks.map((t) => (
          <span key={t.i} className="truncate">
            {t.label}
          </span>
        ))}
      </div>
      <span className="sr-only">{formatValue(max)}</span>
    </div>
  );
}
