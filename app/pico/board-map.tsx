"use client";

// 黑板地圖：依輸入的黑板尺寸繪製，顯示四向 ToF 估算的機身位置、走過的路徑與已清洗區域。
import { useState } from "react";
import { farMm, headingLabels, type Geometry, type TrackSnapshot } from "./timed-logic";

const sensorNames = ["前", "後", "左", "右"] as const;
const sensorOffset = [0, 180, 270, 90] as const;

type Props = {
  geometry: Geometry; track?: TrackSnapshot; tofMm: readonly number[]; tofMask: number; live: boolean;
};

export default function BoardMap({ geometry: g, track, tofMm, tofMask, live }: Props) {
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const k = g.boardW / 720;            // 每個畫面像素約幾 mm，用於線寬與字級。
  const pad = 28 * k;
  const font = 12 * k;
  const view = `${-pad} ${-pad} ${g.boardW + 2 * pad} ${g.boardH + 2 * pad}`;
  const x = track?.x ?? null, y = track?.y ?? null, heading = track?.heading ?? 0;
  const pos = x !== null && y !== null ? { x, y } : null;

  // 路徑依「清洗／移動」切段；新段從上一段最後一點接續，線才不會斷開。
  const segments: { points: { x: number; y: number }[]; cleaning: boolean }[] = [];
  for (const point of track?.path ?? []) {
    const last = segments[segments.length - 1];
    if (!last || last.cleaning !== point.cleaning) {
      const start = last ? [last.points[last.points.length - 1]] : [];
      segments.push({ points: [...start, point], cleaning: point.cleaning });
    } else {
      last.points.push(point);
    }
  }
  const pathD = (points: { x: number; y: number }[]) =>
    points.map((p, i) => `${i ? "L" : "M"}${Math.round(p.x)} ${Math.round(p.y)}`).join(" ");

  function onMove(event: React.PointerEvent<SVGSVGElement>) {
    const svg = event.currentTarget;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const p = point.matrixTransform(ctm.inverse());
    setHover(p.x >= 0 && p.y >= 0 && p.x <= g.boardW && p.y <= g.boardH ? { x: p.x, y: p.y } : null);
  }

  const rays = pos ? tofMm.map((mm, i) => {
    if (!(tofMask & (1 << i)) || !mm || !live) return null;
    const half = i < 2 ? g.robotL / 2 : g.robotW / 2;
    const rad = ((heading + sensorOffset[i]) * Math.PI) / 180;
    const far = mm === farMm;
    const sx = pos.x + Math.cos(rad) * half, sy = pos.y + Math.sin(rad) * half;
    // 超出量程只畫虛線至圖面邊緣，避免把 2000 mm 當成實際距離。
    const edge = [g.boardW - sx, g.boardH - sy, sx, sy][((heading + sensorOffset[i]) % 360) / 90];
    const len = Math.max(0, far ? edge : Math.min(mm, edge));
    return { i, sx, sy, ex: sx + Math.cos(rad) * len, ey: sy + Math.sin(rad) * len, far, mm };
  }) : [];

  return <figure className="zz-map">
    <svg viewBox={view} role="img" onPointerMove={onMove} onPointerLeave={() => setHover(null)}
      aria-label={pos ? `黑板 ${g.boardW / 10} × ${g.boardH / 10} cm，機身約在 (${Math.round(pos.x / 10)}, ${Math.round(pos.y / 10)}) cm，${headingLabels[heading]}` :
        `黑板 ${g.boardW / 10} × ${g.boardH / 10} cm，尚無位置`}>
      <defs>
        <clipPath id="zz-board-clip"><rect width={g.boardW} height={g.boardH} /></clipPath>
      </defs>
      <rect className="zz-board" width={g.boardW} height={g.boardH} rx={10 * k} />
      <g clipPath="url(#zz-board-clip)">
        {(track?.runs ?? []).map((r, i) => <rect key={i} className="zz-covered" x={r.x} y={r.y} width={r.w} height={r.h + 0.5} />)}
        {segments.map((s, i) => s.points.length > 1 && <path key={i} d={pathD(s.points)} className={s.cleaning ? "zz-path" : "zz-path transit"}
          strokeWidth={2 * k} strokeDasharray={s.cleaning ? undefined : `${6 * k} ${5 * k}`} />)}
        {rays.map((r) => r && <g key={r.i}>
          <line x1={r.sx} y1={r.sy} x2={r.ex} y2={r.ey} className={r.far ? "zz-ray far" : "zz-ray"}
            strokeWidth={1.5 * k} strokeDasharray={r.far ? `${4 * k} ${4 * k}` : undefined} />
        </g>)}
      </g>
      {/* 刻度：每 50 cm。 */}
      {Array.from({ length: Math.floor(g.boardW / 500) + 1 }, (_, i) => i * 500).map((v) =>
        <text key={`x${v}`} x={v} y={-8 * k} className="zz-tick" fontSize={font * 0.85} textAnchor="middle">{v / 10}</text>)}
      {Array.from({ length: Math.floor(g.boardH / 500) + 1 }, (_, i) => i * 500).map((v) =>
        <text key={`y${v}`} x={-8 * k} y={v + font * 0.3} className="zz-tick" fontSize={font * 0.85} textAnchor="end">{v / 10}</text>)}
      {pos && <g transform={`translate(${pos.x} ${pos.y}) rotate(${heading})`} className={track?.fresh && live ? "zz-robot" : "zz-robot stale"}>
        <rect x={-g.robotL / 2} y={-g.robotW / 2} width={g.robotL} height={g.robotW} rx={14 * k} strokeWidth={2 * k} />
        <path d={`M${g.robotL / 2 - 4 * k} 0 L${g.robotL / 2 - 26 * k} ${-14 * k} L${g.robotL / 2 - 26 * k} ${14 * k} Z`} className="zz-nose" />
      </g>}
      {rays.map((r) => r && Math.hypot(r.ex-r.sx,r.ey-r.sy) > 80*k && <text key={`t${r.i}`} className="zz-ray-label" fontSize={font}
        x={(r.sx + r.ex) / 2} y={(r.sy + r.ey) / 2 - 6 * k} textAnchor="middle">
        {sensorNames[r.i]} {r.far ? "FAR" : `${Math.round(r.mm / 10)} cm`}</text>)}
      {!pos && <text x={g.boardW / 2} y={g.boardH / 2} className="zz-map-empty" fontSize={font * 1.2} textAnchor="middle">
        {live ? "準備感測器後，用四向 ToF 估算位置" : "尚未連線"}</text>}
      {hover && <g pointerEvents="none">
        <line x1={hover.x} y1={0} x2={hover.x} y2={g.boardH} className="zz-cross" strokeWidth={k} />
        <line x1={0} y1={hover.y} x2={g.boardW} y2={hover.y} className="zz-cross" strokeWidth={k} />
      </g>}
    </svg>
    <figcaption className="zz-map-meta">
      <span>{hover ? `游標 (${Math.round(hover.x / 10)}, ${Math.round(hover.y / 10)}) cm` :
        pos ? `機身中心 (${Math.round(pos.x / 10)}, ${Math.round(pos.y / 10)}) cm・${headingLabels[heading]}${track?.fresh && live ? "" : "（上一筆）"}` :
        "位置：未知"}</span>
      <span><i className="zz-key covered" />已清洗區域</span>
      <span><i className="zz-key path" />清洗路徑</span>
      <span><i className="zz-key transit" />移動（不噴水）</span>
    </figcaption>
  </figure>;
}
