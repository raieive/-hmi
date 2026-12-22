"use client";
import Link from "next/link";

import { useEffect, useReducer, useState } from "react";
import { atStart, board, bottom, initial, lanes, simulate, top } from "../simulation";
import type { Event } from "../simulation";

const status = {
  idle: "待命", homing: "定位中", cleaning: "清潔中", done: "清潔完成",
  estop: "急停已鎖定", offline: "連線中斷",
};
const route = lanes.flatMap((x, index) => index % 2 === 0
  ? [`${x},${top}`, `${x},${bottom}`]
  : [`${x},${bottom}`, `${x},${top}`]).join(" ");
const manualActions: { type: Event["type"]; label: string }[] = [
  { type: "forward", label: "前進" }, { type: "backward", label: "後退" },
  { type: "left", label: "左轉" }, { type: "right", label: "右轉" },
];

export default function Home() {
  const [robot, dispatch] = useReducer(simulate, initial);
  const [manual, setManual] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const { phase, connected, position, rows, water, spraying } = robot;
  const busy = phase === "homing" || phase === "cleaning";
  const locked = phase === "estop";
  const canOperate = connected && !busy && !locked;

  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => dispatch({ type: "tick" }),
      phase === "homing" ? 900 : 500);
    return () => window.clearInterval(timer);
  }, [busy, phase]);

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <p className="product">水洗黑板清潔機器人</p>
          <h1>清潔操作台</h1>
        </div>
        <div className="top-actions">
          <Link className="view-link" href="/">實機控制台</Link>
          <span className="mode-label">模擬模式</span>
          <button className="emergency" disabled={!connected || locked}
            onClick={() => { setResetOpen(false); dispatch({ type: "estop" }); }}>
            <span aria-hidden="true" className="stop-square" />緊急停止
          </button>
        </div>
      </header>

      <section className="metrics" aria-label="機器人摘要">
        <div><h2>連線狀態</h2><p className="metric"><span className={connected ? "dot" : "dot off"} />
          {connected ? "模擬已連線" : "模擬已斷線"}</p></div>
        <div><h2>機器人狀態</h2><p className="metric" aria-live="polite">{status[phase]}</p></div>
        <div><h2>估計剩餘水量</h2><p className="metric">{connected ? `${water}%` : "—"}</p>
          <progress className="water" aria-label="估計剩餘水量" max={100} value={connected ? water : 0} /></div>
        <div><h2>電池電壓</h2><p className="metric">{connected ? "15.2 V" : "—"}</p></div>
      </section>

      {(locked || !connected) && (
        <section className={locked ? "notice danger" : "notice"} role="status">
          <p>{!connected ? "模擬連線中斷，移動控制已鎖定。" :
            "模擬急停已鎖定，移動和噴水均已停止。"}</p>
          {locked && connected && <button onClick={() => setResetOpen(true)}>解除急停</button>}
        </section>
      )}
      {resetOpen && locked && connected && (
        <section className="notice" aria-label="解除急停確認">
          <p>確認機器人周圍安全後，可解除急停並重新定位。</p>
          <button onClick={() => { dispatch({ type: "reset" }); setResetOpen(false); }}>確認解除</button>
          <button onClick={() => setResetOpen(false)}>取消</button>
        </section>
      )}

      <div className="workspace">
        <section className="card map">
          <div className="section-head"><h2>黑板位置</h2><span>440 × 116 cm</span></div>
          <div className="board">
            <svg viewBox={`0 0 ${board.width} ${board.height}`} role="img"
              aria-label="黑板模擬位置、機器人朝向和預定清潔路徑">
              <polyline points={route} fill="none" stroke="#86aaa0" strokeWidth="1.4"
                strokeDasharray="4 4" />
              <circle cx={lanes[0]} cy={top} r="3.5" fill="#a7cabe" />
              {position && connected && (
                <g transform={`translate(${position.x} ${position.y}) rotate(${position.angle})`}>
                  <rect x="-7" y="-6" width="14" height="12" rx="3" fill="#aaf0c6" />
                  <path d="M2 -3 L6 0 L2 3 Z" fill="#16332c" />
                </g>
              )}
            </svg>
          </div>
          <div className="map-meta">
            <span><i className="route-key" />預定路徑</span>
            <span>{position && connected ? `X ${position.x.toFixed(0)} · Y ${position.y.toFixed(0)} cm` :
              connected ? "尚未定位" : "位置暫無資料"}</span>
          </div>
          <div className="progress-label"><span>清潔進度</span><strong>{rows} ／ {lanes.length} 排</strong></div>
          <progress aria-label="清潔進度" max={lanes.length} value={rows} />
        </section>

        <section className="card controls">
          <div className="section-head"><h2>清潔控制</h2></div>
          <div className="mode-controls" aria-label="操作模式">
            <button aria-pressed={!manual} disabled={busy}
              onClick={() => setManual(false)}>自動清潔</button>
            <button aria-pressed={manual} disabled={busy}
              onClick={() => setManual(true)}>手動操作</button>
          </div>
          <button disabled={!canOperate} onClick={() => dispatch({ type: "home" })}>定位</button>
          {manual ? (
            <div className="manual-grid">
              {manualActions.map(({ type, label }) => (
                <button key={type} disabled={!canOperate || !position}
                  onClick={() => dispatch({ type })}>{label}</button>
              ))}
            </div>
          ) : (
            <button className="primary" disabled={!canOperate || !atStart(position)}
              onClick={() => dispatch({ type: "start" })}>開始全板清潔</button>
          )}
          <button disabled={!connected || locked || (!manual && !busy)}
            onClick={() => dispatch({ type: "stop" })}>{manual ? "停止移動" : "停止清潔"}</button>
          <p className="control-note">{canOperate && (!position || (!manual && !atStart(position)))
            ? "請先定位，再開始操作。" : `噴水 ${spraying ? "短噴中" : "關閉"}`}</p>
        </section>
      </div>

      <details className="card diagnostics">
        <summary>感測器與模擬連線</summary>
        <div className="diagnostics-body">
          <dl className="sensor-grid">
            {([["前", 166], ["後", 284], ["左", 291], ["右", 172]] as const).map(([side, mm]) =>
              <div key={side}><dt>{side}方 ToF</dt><dd>{connected ? `${mm} mm` : "—"}</dd></div>)}
            <div><dt>IMU</dt><dd>{connected ? "模擬正常" : "—"}</dd></div>
          </dl>
          <button onClick={() => { setResetOpen(false); dispatch({ type: "connection" }); }}>
            {connected ? "模擬斷線" : "恢復模擬連線"}
          </button>
        </div>
      </details>
    </main>
  );
}
