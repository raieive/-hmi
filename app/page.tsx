"use client";

import { useEffect, useMemo, useState } from "react";

type Mode = "auto" | "manual";
type AlertItem = {
  id: number;
  level: "warning" | "danger";
  title: string;
  detail: string;
  time: string;
};

const initialAlerts: AlertItem[] = [
  {
    id: 1,
    level: "warning",
    title: "行進偏移",
    detail: "X 軸偏移 2.4 cm，系統已自動修正。",
    time: "14:32:18",
  },
  {
    id: 2,
    level: "danger",
    title: "水量偏低",
    detail: "水箱剩餘 18%，建議完成本區後補水。",
    time: "14:31:42",
  },
];

const routePoints = [
  { x: 12, y: 18 },
  { x: 88, y: 18 },
  { x: 88, y: 42 },
  { x: 12, y: 42 },
  { x: 12, y: 68 },
  { x: 88, y: 68 },
  { x: 88, y: 84 },
];

export default function Home() {
  const [connected, setConnected] = useState(true);
  const [mode, setMode] = useState<Mode>("auto");
  const [running, setRunning] = useState(false);
  const [emergency, setEmergency] = useState(false);
  const [position, setPosition] = useState({ x: 42, y: 36 });
  const [battery, setBattery] = useState(76);
  const [water, setWater] = useState(18);
  const [progress, setProgress] = useState(38);
  const [routeIndex, setRouteIndex] = useState(2);
  const [alerts, setAlerts] = useState<AlertItem[]>(initialAlerts);
  const [toast, setToast] = useState("水量偏低：剩餘 18%，請準備補水。");
  const [speed, setSpeed] = useState(45);
  const [brushOn, setBrushOn] = useState(true);
  const [sprayOn, setSprayOn] = useState(false);

  useEffect(() => {
    if (!running || !connected || emergency || mode !== "auto") return;
    const timer = window.setInterval(() => {
      setRouteIndex((current) => {
        const next = (current + 1) % routePoints.length;
        setPosition(routePoints[next]);
        setProgress(Math.round((next / (routePoints.length - 1)) * 100));
        return next;
      });
      setBattery((value) => Math.max(0, value - 1));
      if (sprayOn) setWater((value) => Math.max(0, value - 1));
    }, 1200);
    return () => window.clearInterval(timer);
  }, [connected, emergency, mode, running, sprayOn]);

  const statusText = useMemo(() => {
    if (emergency) return "緊急停止";
    if (!connected) return "等待連線";
    if (running) return mode === "auto" ? "自動清潔中" : "手動操作中";
    return "待命中";
  }, [connected, emergency, mode, running]);

  function selectMode(nextMode: Mode) {
    setMode(nextMode);
    setRunning(false);
  }

  function move(dx: number, dy: number) {
    if (!connected || emergency || mode !== "manual") return;
    setRunning(true);
    setPosition((current) => ({
      x: Math.min(94, Math.max(6, current.x + dx)),
      y: Math.min(90, Math.max(10, current.y + dy)),
    }));
  }

  function triggerEmergency() {
    setEmergency((value) => !value);
    setRunning(false);
    setToast(emergency ? "緊急停止已解除，機器人目前保持待命。" : "已送出緊急停止指令，所有驅動已停止。 ");
  }

  function toggleConnection() {
    setConnected((value) => !value);
    setRunning(false);
  }

  return (
    <main className="dashboard-shell">
      {toast && (
        <div className="toast" role="alert">
          <span className="toast-mark">!</span>
          <div><strong>系統通知</strong><p>{toast}</p></div>
          <button onClick={() => setToast("")} aria-label="關閉通知">×</button>
        </div>
      )}

      <header className="topbar">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true"><span></span><span></span><span></span></div>
          <div>
            <p className="eyebrow">ROBOT CONTROL SYSTEM</p>
            <h1>水洗黑板清潔機器人</h1>
          </div>
        </div>

        <div className="topbar-actions">
          <button className={`connection-pill ${connected ? "is-online" : "is-offline"}`} onClick={toggleConnection}>
            <span className="live-dot"></span>
            {connected ? "ROS 2 已連線" : "ROS 2 未連線"}
          </button>
          <div className="clock-block"><span>最後更新</span><strong>14:32:24</strong></div>
          <button className={`emergency-button ${emergency ? "is-active" : ""}`} onClick={triggerEmergency}>
            <span className="stop-icon">■</span>{emergency ? "解除停止" : "緊急停止"}
          </button>
        </div>
      </header>

      <section className="system-strip" aria-label="系統摘要">
        <div><span className="status-orb"></span><p>系統狀態<strong>{statusText}</strong></p></div>
        <div><span className="metric-icon">↗</span><p>即時座標<strong>X {position.x.toFixed(1)} ・ Y {position.y.toFixed(1)}</strong></p></div>
        <div><span className="metric-icon battery-icon">▰</span><p>電池電量<strong>{battery}%</strong></p><div className="mini-bar"><i style={{ width: `${battery}%` }}></i></div></div>
        <div className="water-summary"><span className="metric-icon">●</span><p>水箱餘量<strong>{water}%</strong></p><div className="mini-bar water"><i style={{ width: `${water}%` }}></i></div><span className="low-tag">偏低</span></div>
      </section>

      <div className="dashboard-grid">
        <section className="panel board-panel">
          <div className="panel-heading">
            <div><p className="section-kicker">LIVE POSITION</p><h2>黑板即時位置</h2></div>
            <div className="legend"><span><i className="legend-robot"></i>機器人</span><span><i className="legend-path"></i>預設路徑</span><span><i className="legend-dirt"></i>髒污位置</span></div>
          </div>

          <div className="board-stage">
            <div className="axis-y"><span>120</span><span>80</span><span>40</span><span>0</span></div>
            <div className="blackboard" aria-label={`機器人目前位於 X ${position.x}、Y ${position.y}`}>
              <div className="board-grid-lines"></div>
              <div className="route-line route-1"></div><div className="route-line route-2"></div><div className="route-line route-3"></div>
              <span className="dirt dirt-a">×</span><span className="dirt dirt-b">×</span><span className="dirt dirt-c">×</span>
              <div className="robot-marker" style={{ left: `${position.x}%`, top: `${position.y}%` }}>
                <span className="robot-pulse"></span>
                <div className="robot-body"><i></i><b>R1</b></div>
                <div className="position-label">X {position.x.toFixed(0)}・Y {position.y.toFixed(0)}</div>
              </div>
              <div className="board-corner top-left">A</div><div className="board-corner bottom-right">B</div>
            </div>
            <div className="axis-x"><span>0</span><span>80</span><span>160</span><span>240</span><span>320 cm</span></div>
          </div>

          <div className="route-progress">
            <div className="progress-copy"><span>路徑完成度</span><strong>{progress}%</strong></div>
            <div className="progress-track"><i style={{ width: `${progress}%` }}></i></div>
            <div className="progress-meta"><span>目前區段：第 {Math.max(1, routeIndex)}／6 段</span><span>預估剩餘：04:26</span></div>
          </div>
        </section>

        <aside className="control-column">
          <section className="panel mode-panel">
            <div className="panel-heading compact"><div><p className="section-kicker">OPERATION MODE</p><h2>操作模式</h2></div></div>
            <div className="mode-tabs">
              <button className={mode === "auto" ? "active" : ""} onClick={() => selectMode("auto")}><span>⟳</span>自動模式</button>
              <button className={mode === "manual" ? "active" : ""} onClick={() => selectMode("manual")}><span>＋</span>手動模式</button>
            </div>

            {mode === "auto" ? (
              <div className="mode-content">
                <label className="field-label">清潔路徑</label>
                <button className="select-button">標準全板路徑 <span>⌄</span></button>
                <div className="route-stats"><div><span>預估時間</span><strong>07:10</strong></div><div><span>覆蓋面積</span><strong>9.6 m²</strong></div></div>
                <button className={`primary-action ${running ? "pause" : ""}`} disabled={!connected || emergency} onClick={() => setRunning((value) => !value)}>
                  {running ? "Ⅱ　暫停清潔" : "▶　開始執行路徑"}
                </button>
              </div>
            ) : (
              <div className="mode-content manual-content">
                <p className="manual-help">使用方向鍵移動機器人，鬆開後自動停止。</p>
                <div className="dpad" aria-label="機器人方向控制">
                  <button className="up" onClick={() => move(0, -5)} aria-label="向上">▲</button>
                  <button className="left" onClick={() => move(-5, 0)} aria-label="向左">◀</button>
                  <button className="center" onClick={() => setRunning(false)} aria-label="停止">■</button>
                  <button className="right" onClick={() => move(5, 0)} aria-label="向右">▶</button>
                  <button className="down" onClick={() => move(0, 5)} aria-label="向下">▼</button>
                </div>
                <label className="speed-label"><span>移動速度</span><strong>{speed}%</strong></label>
                <input className="speed-range" type="range" min="10" max="100" value={speed} onChange={(event) => setSpeed(Number(event.target.value))} />
              </div>
            )}
          </section>

          <section className="panel quick-panel">
            <div className="panel-heading compact"><div><p className="section-kicker">QUICK CONTROL</p><h2>清潔控制</h2></div></div>
            <div className="toggle-row"><div><span className="control-symbol brush">✣</span><p>清潔毛刷<small>{brushOn ? "運轉中" : "已停止"}</small></p></div><button className={`switch ${brushOn ? "on" : ""}`} onClick={() => setBrushOn((value) => !value)} aria-label="切換清潔毛刷"><i></i></button></div>
            <div className="toggle-row"><div><span className="control-symbol spray">≋</span><p>噴水系統<small>{sprayOn ? "噴水中" : "待命"}</small></p></div><button className={`switch ${sprayOn ? "on" : ""}`} onClick={() => setSprayOn((value) => !value)} aria-label="切換噴水系統"><i></i></button></div>
          </section>
        </aside>

        <section className="panel alerts-panel">
          <div className="panel-heading alerts-heading">
            <div><p className="section-kicker">SAFETY CENTER</p><h2>安全警報</h2></div>
            <button className="text-button" onClick={() => setAlerts([])}>全部確認</button>
          </div>
          <div className="alerts-list">
            {alerts.length === 0 ? <div className="all-clear"><span>✓</span><p>目前沒有未確認警報</p></div> : alerts.map((alert) => (
              <article className={`alert-card ${alert.level}`} key={alert.id}>
                <span className="alert-icon">!</span>
                <div><div className="alert-title"><strong>{alert.title}</strong><time>{alert.time}</time></div><p>{alert.detail}</p></div>
                <button onClick={() => setAlerts((items) => items.filter((item) => item.id !== alert.id))} aria-label={`確認${alert.title}警報`}>確認</button>
              </article>
            ))}
          </div>
        </section>

        <section className="panel diagnostics-panel">
          <div className="panel-heading alerts-heading"><div><p className="section-kicker">SYSTEM HEALTH</p><h2>裝置狀態</h2></div><span className="health-score">5／5 正常</span></div>
          <div className="health-grid">
            {["IMU 姿態感測器", "紅外線邊界感測器", "水位感測器", "馬達驅動器", "限位開關"].map((item) => <div key={item}><span className="check-dot">✓</span><p>{item}<small>運作正常</small></p></div>)}
          </div>
        </section>
      </div>

      <footer><p>NYUST 智慧機器人學士學位學程・專題展示系統</p><span>Robot ID：BBR-01　｜　micro-ROS Agent：在線</span></footer>
    </main>
  );
}
