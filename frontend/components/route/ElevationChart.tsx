"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { buildProfileChart, nearestIndex, tableRows } from "@/lib/routeProfile";
import { distanceUnit, elevationUnit, formatDistance, formatElevation, type UnitSystem } from "@/lib/units";
import styles from "./TrailRoute.module.css";

const HEIGHT = 200;
const MARGIN = { top: 22, right: 14, bottom: 30, left: 50 };

/**
 * Distance along the route against elevation, from the stored profile (one
 * way for an out-and-back). One series, so no legend: the section title names
 * it. Hover, touch or arrow keys move a crosshair that reads out the distance
 * and elevation in the reader's units; the trailhead and the high point are
 * marked; a table view sits under the chart.
 */
export default function ElevationChart({
  profile,
  units,
  caption,
}: {
  profile: [number, number][];
  units: UnitSystem;
  caption: string;
}) {
  const chart = useMemo(() => buildProfileChart(profile, units), [profile, units]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.round(entry.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (!chart) return null;
  const { points, xMax, yMin, yMax, xTicks, yTicks, highIndex } = chart;
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const sx = (x: number) => MARGIN.left + (xMax > 0 ? (x / xMax) * plotW : 0);
  const sy = (y: number) => MARGIN.top + (1 - (y - yMin) / (yMax - yMin)) * plotH;
  const line = points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join("");
  const area = `${line}L${sx(xMax).toFixed(1)},${sy(yMin).toFixed(1)}L${sx(0).toFixed(1)},${sy(yMin).toFixed(1)}Z`;
  const high = points[highIndex];
  const start = points[0];
  const hovered = active == null ? null : points[active];

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left - MARGIN.left) / plotW) * xMax;
    setActive(nearestIndex(points, Math.min(xMax, Math.max(0, x))));
  };
  const onKey = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = Math.max(1, Math.round(points.length / 40));
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const from = active ?? (event.key === "ArrowRight" ? -step : points.length - 1 + step);
      setActive(Math.min(points.length - 1, Math.max(0, from + (event.key === "ArrowRight" ? step : -step))));
    } else if (event.key === "Home") setActive(0);
    else if (event.key === "End") setActive(points.length - 1);
    else if (event.key === "Escape") setActive(null);
  };
  const tipLeft = hovered ? Math.min(Math.max(sx(hovered.x), 70), width - 70) : 0;

  return (
    <figure className={styles.chartFigure}>
      <figcaption className={styles.chartCaption}>{caption}</figcaption>
      <div ref={wrapRef} className={styles.chartWrap}>
        <svg
          className={styles.chart}
          width={width}
          height={HEIGHT}
          viewBox={`0 0 ${width} ${HEIGHT}`}
          role="group"
          tabIndex={0}
          aria-label={`Elevation profile: ${formatElevation(start.m, units)} at the trailhead, high point ${formatElevation(high.m, units)} at ${formatDistance(high.km, units)}. Use the arrow keys to read along the route.`}
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={() => setActive(null)}
          onKeyDown={onKey}
          onBlur={() => setActive(null)}
        >
          {yTicks.map((t) => (
            <g key={`y${t}`}>
              <line className={styles.grid} x1={MARGIN.left} x2={width - MARGIN.right} y1={sy(t)} y2={sy(t)} />
              <text className={styles.tick} x={MARGIN.left - 8} y={sy(t)} textAnchor="end" dominantBaseline="middle">
                {Math.round(t).toLocaleString("en-US")}
              </text>
            </g>
          ))}
          <text className={styles.unit} x={MARGIN.left - 8} y={MARGIN.top - 10} textAnchor="end">
            {elevationUnit(units)}
          </text>
          {xTicks.map((t) => (
            <text key={`x${t}`} className={styles.tick} x={sx(t)} y={HEIGHT - MARGIN.bottom + 18} textAnchor="middle">
              {t.toLocaleString("en-US")}
            </text>
          ))}
          <text className={styles.unit} x={width - MARGIN.right} y={HEIGHT - 2} textAnchor="end">
            {distanceUnit(units)}
          </text>
          <path className={styles.area} d={area} />
          <path className={styles.line} d={line} />

          {highIndex > 0 && (
            <g>
              <path
                className={styles.highMark}
                d={`M${sx(high.x)},${sy(high.y) - 13}l6,10h-12z`}
              />
              <text
                className={styles.markLabel}
                x={sx(high.x)}
                y={sy(high.y) - 16}
                textAnchor={sx(high.x) > width - 60 ? "end" : sx(high.x) < MARGIN.left + 40 ? "start" : "middle"}
              >
                High point
              </text>
            </g>
          )}
          <circle className={styles.startMark} cx={sx(start.x)} cy={sy(start.y)} r={5} />
          <text className={styles.markLabel} x={sx(start.x) + 8} y={sy(start.y) - 8}>
            Trailhead
          </text>

          {hovered && (
            <g pointerEvents="none">
              <line className={styles.crosshair} x1={sx(hovered.x)} x2={sx(hovered.x)} y1={MARGIN.top} y2={HEIGHT - MARGIN.bottom} />
              <circle className={styles.hoverDot} cx={sx(hovered.x)} cy={sy(hovered.y)} r={5} />
            </g>
          )}
        </svg>
        {hovered && (
          <div className={styles.tooltip} style={{ left: tipLeft }} role="status">
            <span>{formatDistance(hovered.km, units)}</span>
            <strong>{formatElevation(hovered.m, units)}</strong>
          </div>
        )}
      </div>
      <details className={styles.table}>
        <summary>Elevation table</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Distance</th>
              <th scope="col">Elevation</th>
            </tr>
          </thead>
          <tbody>
            {tableRows(points, 11).map((p) => (
              <tr key={p.km}>
                <td>{formatDistance(p.km, units)}</td>
                <td>{formatElevation(p.m, units)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
