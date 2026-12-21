"use client";

// 前方 ToF 近 30 秒走勢：單一數列，附到邊門檻參考線與游標十字線提示。
import { useState } from "react";
import { farMm, triggerMm } from "./timed-logic";
import type { Sample } from "./use-cleaner-ble";

const width = 640, height = 170, left = 44, right = 12, top = 12, bottom = 26;
const spanMs = 30000, maxMm = 1000;

export default function FrontTrace({ samples, now }: { samples: Sample[]; now: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const px = (t: number) => left + ((t - (now - spanMs)) / spanMs) * (width - left - right);
  const py = (mm: number) => top + (1 - Math.min(mm, maxMm) / maxMm) * (height - top - bottom);
  const value = (mm: number) => (mm === farMm ? maxMm : mm);
  const visible = samples.filter((s) => s.t >= now - spanMs);

  // 0（沒有讀值）處斷線。
  const runs: Sample[][] = [];
  for (const s of visible) {
    if (!s.mm) { runs.push([]); continue; }
    if (!runs.length) runs.push([]);
    runs[runs.length - 1].push(s);
  }
  const d = runs.filter((r) => r.length > 1)
    .map((r) => r.map((s, i) => `${i ? "L" : "M"}${px(s.t).toFixed(1)} ${py(value(s.mm)).toFixed(1)}`).join(" "))
    .join(" ");

  const picked = hover !== null && visible.length ?
    visible.reduce((a, b) => (Math.abs(px(b.t) - hover) < Math.abs(px(a.t) - hover) ? b : a)) : null;
  const latest = visible[visible.length - 1];
  const describe = (s: Sample) => (s.mm === farMm ? "超出量程（淨空）" : s.mm ? `${s.mm} mm` : "沒有讀值");

  function onMove(event: React.PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * width;
    setHover(x >= left && x <= width - right ? x : null);
  }

  return <figure className="zz-trace">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" onPointerMove={onMove} onPointerLeave={() => setHover(null)}
      aria-label={`前方距離近 30 秒走勢，最新 ${latest ? describe(latest) : "沒有資料"}`}>
      {[0, 250, 500, 750, 1000].map((mm) => <g key={mm}>
        <line x1={left} x2={width - right} y1={py(mm)} y2={py(mm)} className="zz-grid" />
        <text x={left - 6} y={py(mm) + 4} className="zz-axis" textAnchor="end">{mm === maxMm ? "≥100" : mm / 10}</text>
      </g>)}
      <text x={6} y={top + 2} className="zz-axis">cm</text>
      {[-30, -20, -10, 0].map((s) => <text key={s} x={px(now + s * 1000)} y={height - 8} className="zz-axis"
        textAnchor={s === 0 ? "end" : "middle"}>{s === 0 ? "現在" : `${s} 秒`}</text>)}
      <line x1={left} x2={width - right} y1={py(triggerMm)} y2={py(triggerMm)} className="zz-threshold" />
      <text x={width - right - 4} y={py(triggerMm) - 5} className="zz-axis" textAnchor="end">到邊 {triggerMm / 10} cm</text>
      {d && <path d={d} className="zz-line" />}
      {latest?.mm ? <circle cx={px(latest.t)} cy={py(value(latest.mm))} r={4} className="zz-dot" /> : null}
      {picked && <g pointerEvents="none">
        <line x1={px(picked.t)} x2={px(picked.t)} y1={top} y2={height - bottom} className="zz-cross" />
        {picked.mm ? <circle cx={px(picked.t)} cy={py(value(picked.mm))} r={5} className="zz-dot ring" /> : null}
      </g>}
      <rect x={left} y={top} width={width - left - right} height={height - top - bottom} fill="transparent" />
    </svg>
    <figcaption className="zz-trace-meta" aria-live="off">
      {picked ? `${((picked.t - now) / 1000).toFixed(1)} 秒：${describe(picked)}` :
        latest ? `最新：${describe(latest)}` : "準備感測器後開始記錄"}
    </figcaption>
  </figure>;
}
