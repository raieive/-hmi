"use client";

// 實機控制台（ToF＋時間 Z 字模式）。
import { useEffect, useRef, useState } from "react";
import { Icon } from "./icon";
import { profile, importPairingFile } from "./pairing";
import { rememberedCleaner, openSession, operations, requestCleaner, stopReasons, tofDirections } from "./auto-ble-client";
import BoardMap from "./board-map";
import { createDemoPico, type DemoPico } from "./demo-link";
import { DriveSettingsPanel, GeometryPanel } from "./drive-settings";
import FrontTrace from "./front-trace";
import KeyboardDrive from "./keyboard-drive";
import { useSettingsStore } from "./settings-store";
import {
  batteryState, flowSteps, formatDuration, formatMm, frontClear, lanesArg, missionSteps, phaseInfo,
  picoValues, resumeBlockers, settingsDiff, startBlockers, startHints, triggerMm,
} from "./timed-logic";
import { openRosLink, rosUrl } from "./ros-link";
import { useCleanerBle, type LinkInfo } from "./use-cleaner-ble";

const linkLabels: Record<LinkInfo["state"], string> = {
  idle: "未連線", connecting: "連線中…", connected: "已連線", reconnecting: "自動重連中",
  paused: "暫停（分頁在背景）", lost: "連線中斷",
};
const addressLabels: Record<string, string> = {
  defaultActive: "四條 XSHUT 拉低後，預設位址 0x29 仍有回應（匯流排可能被壓住）。",
  assignedActive: "開啟前方 ToF 之前，目標位址 0x30 已有回應。",
  noIdReply: "已開啟 GP13，但 0x29 未回覆識別碼。請確認前方 ToF 的供電與 SDA／SCL。",
  unexpectedId: "0x29 有回覆，但晶片識別碼不符。",
  addressWrite: "寫入新位址 0x30 失敗。", addressReadback: "新位址驗證未通過。", finalReadback: "新位址最後複查未通過。",
};

export default function ZigzagConsole() {
  const [store, save] = useSettingsStore();
  const ble = useCleanerBle(store.geometry, store.startHeading);
  const { status, calibration, link, track, clock } = ble;
  const [key, setKey] = useState<CryptoKey>();
  const [pairNote, setPairNote] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const [confirmId, confirm] = useState<number | null>(null);
  const [originId, lock] = useState<number | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [demoSpeed, setDemoSpeed] = useState(4);
  const demo = useRef<DemoPico | null>(null);

  const settings = store.profiles[store.surface];
  const zigzag = !!calibration?.zigzag;
  const pico = calibration?.zigzag ? { dutyPercent: calibration.dutyPercent, turn90Ms: calibration.turn90Ms,
    shiftMs: calibration.shiftMs, segmentMs: calibration.segmentMs } : null;
  const written = !!pico && settingsDiff(settings, pico).length === 0;
  const online = status !== undefined && link.state === "connected";
  const rangingOnly = false;  // 2026-12-28 解除 ROS 實機只測距鎖定（使用者已驗證網頁急停）。
  const sure = !rangingOnly && online && !status.estop && confirmId === link.connectedAt;
  const locked = sure && originId === link.connectedAt && status.origin;
  const idle = online && !ble.busy && !status.busy && !status.active && !calibration?.driving;
  const mission = {
    zigzagFirmware: zigzag, estop: !!status?.estop, active: !!status?.active, busy: ble.busy || !!status?.busy,
    driving: !!calibration?.driving, calibrated: !!status?.calibrated, written, confirmed: sure,
    prepared: !!status?.prepared, origin: locked, stopAck: !!status?.stopAck, frontMm: status?.frontMm ?? 0,
  };
  const blockers = rangingOnly ? ["實機行駛已鎖定，請使用「只測距」"] : startBlockers(mission);
  const steps = missionSteps(mission);
  const resumeWhy = status ? resumeBlockers(status) : [];
  const phase = status?.phase ?? "idle";
  const info = status?.estop ? { label: "急停鎖定", tone: "danger" as const } : phaseInfo[phase];
  // 水泵（2026-12-30）：Pico 回報總開關與 GP17 實際輸出；確定在移動才噴，開 2 秒、關 2 秒。
  const sprayOn = !!calibration?.sprayEnabled;
  const spraying = !!calibration?.pumpOn;
  const toggleSpray = () => void ble.issue(operations.setSpray, sprayOn ? 0 : 1, sprayOn ? "關閉噴水總開關" : "開啟噴水總開關");
  const battery = calibration ? batteryState(calibration.batteryValid, calibration.batteryMv) : null;
  const elapsed = clock.activeSince !== null ? formatDuration(clock.now - clock.activeSince) : null;
  const front = status?.frontMm ?? 0;
  const clear = frontClear(front);

  const { connect } = ble;
  useEffect(() => {
    if (loaded) return;
    let valid = true;
    async function restore() {
      try {
        const record = await profile();
        if (!valid || !record) return;
        setKey(record.key);
        if (record.paused) { setPairNote("自動連線已暫停，請手動選取裝置。"); return; }
        const device = await rememberedCleaner(record.id);
        if (!valid) return;
        if (device && !document.hidden) {
          void connect((lost, signal) => openSession(device, record.key, lost, signal), false, true);
        } else setPairNote("請按「連線到 Pico」重選裝置，無須再次選檔。");
      } catch { if (valid) setPairNote("請使用本機 Chrome，並允許藍牙存取。"); }
      finally { if (valid) setLoaded(true); }
    }
    void restore();
    return () => { valid = false; };
  }, [connect, loaded]);

  async function selectFile(input: HTMLInputElement) {
    const f = input.files?.[0];
    input.value = "";
    if (!f) return;
    setKey(undefined);
    try {
      setKey(await importPairingFile(f));
      setPairNote("配對檔已載入，請按「連線到 Pico」選取裝置。");
    } catch { setPairNote("請選取 32 位元組的 ble-auto-key.bin。"); }
  }

  async function connectReal() {
    if (!key) return;
    setSelecting(true);
    try {
      const device = await requestCleaner();
      if (await connect((lost, signal) => openSession(device, key, lost, signal), false)) {
        try { await profile({ id: device.id, key, paused: false }); }
        catch { ble.note("瀏覽器無法儲存配對，本次分頁仍可重連。", "warn"); }
      }
    } catch { setPairNote("未選取裝置，請確認 Pico 已上電並使用本機 Chrome。"); }
    finally { setSelecting(false); }
  }

  async function closeLink() {
    ble.disconnect();
    if (!link.demo && !link.ros) {
      setPairNote("已中斷連線，暫停自動連線。");
      try {
        const record = await profile();
        if (record) await profile({ ...record, paused: true });
      } catch { setPairNote("無法更新配對紀錄，請清除此網站的資料。"); }
    }
  }

  function place(position: "middle" | "edge" | "corner" | "random") {
    const g = store.geometry;
    const h = store.startHeading;
    const horizontal = h % 180 === 0;
    const nearX = (horizontal ? g.robotL : g.robotW) / 2 + 50;
    const nearY = (horizontal ? g.robotW : g.robotL) / 2 + 50;
    let x = g.boardW / 2, y = g.boardH / 2;
    if (position === "random") {
      x = nearX + Math.random() * (g.boardW - 2 * nearX);
      y = nearY + Math.random() * (g.boardH - 2 * nearY);
    } else if (position !== "middle") {
      if (horizontal) x = h === 0 ? g.boardW - nearX : nearX;
      else y = h === 90 ? g.boardH - nearY : nearY;
      if (position === "corner") {
        if (horizontal) y = nearY;
        else x = nearX;
      }
    }
    demo.current?.setGeometry(g);
    if (demo.current?.place(x, y, h)) {
      lock(null);
      ble.clearTrack();
    }
  }

  function connectDemo() {
    if (!demo.current) demo.current = createDemoPico({ geometry: store.geometry, startHeading: store.startHeading });
    demo.current.setSpeed(demoSpeed);
    demo.current.setGeometry(store.geometry);
    const sim = demo.current;
    void ble.connect((lost) => sim.open(lost), true);
  }

  const stop = () => void ble.issue(operations.stop, 1, "停止清洗");
  const estop = () => void ble.issue(operations.estop, 1, "緊急停止");
  const showConsole = link.state !== "idle" && link.state !== "connecting";

  return <main className="shell zz">
    <header className="topbar">
      <div>
        <p className="product">水洗黑板清潔機器人・ToF＋時間 Z 字模式</p>
        <h1>{(link.demo || link.rosSimulated) && link.state !== "idle" ? "Z 字清洗模擬" : "實機控制台"}</h1>
      </div>
      <div className="zz-top-right">
        <span className={`zz-link-pill ${link.state}`} role="status" aria-live="polite">
          <span className="dot" />{linkLabels[link.state]}{(link.demo || link.rosSimulated) && link.state !== "idle" ? "（模擬）" : ""}
        </span>
        <nav className="pico-links" aria-label="其他工具">
          <a className="view-link" href="/pico/ble">硬體診斷</a>
          <a className="view-link" href="/pico">USB 台架</a>
        </nav>
      </div>
    </header>

    {!showConsole && <section className="card zz-connect" aria-labelledby="zz-connect-title">
      <h2 id="zz-connect-title">連線到 Pico</h2>
      <div className="zz-row">
        <button type="button" className="primary" disabled={!loaded || selecting || ble.busy}
          onClick={() => void connect(openRosLink, "ros")}><Icon name="link"/>透過 ROS 2 連線（{rosUrl}）</button>
      </div>
      <p>請先啟動橋接節點與 Windows 閘道。透過 ROS 2 連線時，網頁不用選配對檔。</p>
      <p>若要改用藍牙直連，請先關閉閘道，首次選取 ble-auto-key.bin 並授權 Pico W。</p>
      <div className="zz-row">
        <input ref={file} type="file" accept=".bin" hidden aria-label="配對檔" onChange={e=>void selectFile(e.currentTarget)}/>
        <button disabled={!loaded || selecting || ble.busy} onClick={()=>file.current?.click()}>
          <Icon name="file"/>{key ? "更換配對檔" : "選取配對檔"}</button>
        <button type="button" className="primary" disabled={!loaded || !key || selecting || ble.busy}
          onClick={()=>void connectReal()}><Icon name="bluetooth"/>連線到 Pico</button>
        {key && <button disabled={selecting || ble.busy} onClick={async ()=>{
          setKey(undefined);
          try { await profile(null); setPairNote("已清除配對紀錄。"); }
          catch { setPairNote("清除失敗，請清除此網站的資料。"); }
        }}>忘記配對</button>}
      </div>
      {pairNote && <p className="zz-note" role="status">{pairNote}</p>}
      <div className="zz-row zz-demo-row">
        <button type="button" disabled={!loaded || selecting || ble.busy} onClick={connectDemo}><Icon name="route"/>模擬模式（不接 Pico）</button>
        <span className="zz-note">用虛擬黑板跑完整流程，可先看介面與 Z 字路徑。</span>
      </div>
      {ble.message && <p role="status">{ble.message}</p>}
    </section>}

    {showConsole && <>
      {link.ros && !link.rosSimulated && <p className="card zz-card" role="alert">
        ROS 2 實機模式：機身沒有實體急停，請隨時準備按「緊急停止」或切斷電源。
      </p>}
      <section className={`zz-safety ${info.tone}`} aria-label="安全操作">
        <div className="zz-safety-state">
          <span className="zz-phase-label">{online ? info.label : linkLabels[link.state]}</span>
          <span className="zz-safety-sub">{online ? (elapsed ? `任務 ${elapsed}` : status.prepared ? "感測器已準備" : "感測器未準備")
            : "連線已中斷，請確認機身已停止"}</span>
        </div>
        <div className="zz-safety-actions">
          {status?.phase === "blocked" && status.active &&
            <button type="button" className="primary" disabled={rangingOnly || ble.busy || resumeWhy.length > 0}
              title={resumeWhy.join("；")} onClick={() => void ble.issue(operations.resume, 1, "繼續")}>繼續</button>}
          {status?.estop && <button type="button" disabled={rangingOnly || !online || ble.busy || status.active}
            onClick={() => void ble.issue(operations.reset, 1, "解除急停")}>解除急停</button>}
          <button type="button" disabled={!online} onClick={stop}><Icon name="stop"/>停止清洗</button>
          <button type="button" className="emergency" disabled={!online} onClick={estop}><Icon name="alert"/>緊急停止</button>
        </div>
      </section>

      {calibration !== undefined && !zigzag && online && <p className="notice danger" role="alert">
        這台 Pico 不是 ToF＋時間 Z 字模式韌體（{calibration?.timed ? "舊版右轉／左轉 180° 時間模式" : "沒有時間模式"}）。
        仍可停止與急停；請重新建置並燒錄含 Z 字任務的韌體後再操作。</p>}

      <div className="zz-layout">
        <div className="zz-main">
          <section className="zz-stats" aria-label="即時狀態">
            <div><h2>前方距離</h2>
              <p className={`zz-stat ${clear === false ? "danger" : ""}`}>{online && status.prepared ? formatMm(front) : "—"}</p>
              <p className="zz-stat-sub">{clear === false ? `≤ ${triggerMm / 10} cm，到邊` : `到邊門檻 ${triggerMm / 10} cm`}</p></div>
            <div><h2>完成行數</h2>
              <p className="zz-stat">{online ? status.segments : "—"}<small>{online && status.plannedSegments ? ` / 上限 ${status.plannedSegments}` : ""}</small></p>
              <p className="zz-stat-sub">第 {track?.sweep ?? 1} 趟{track?.sweep === 2 ? "（另一側）" : ""}</p></div>
            <div><h2>已清洗面積</h2>
              <p className="zz-stat">{track ? `${Math.round(track.coverage * 100)}%` : "—"}</p>
              <p className="zz-stat-sub">依 ToF 位置估算</p></div>
            <div><h2>水泵</h2>
              <p className="zz-stat">{!online || !zigzag ? "—" : spraying ? "噴水中" : sprayOn ? "待命" : "關"}</p>
              <button type="button" role="switch" aria-checked={sprayOn} className={`zz-spray${sprayOn ? " on" : ""}`}
                disabled={!online || !zigzag || ble.busy} onClick={toggleSpray}
                title="開啟後，馬達確定在移動時才噴：開 2 秒、關 2 秒。Pico 重新開機會回到關閉。">
                噴水總開關：{sprayOn ? "開" : "關"}</button></div>
            <div><h2>電池</h2>
              <p className={`zz-stat ${battery?.tone === "warn" ? "warn" : ""}`}>{battery?.label ?? "—"}</p>
              <p className="zz-stat-sub">{status?.active ? "行駛中不更新" : "8.0～17.5 V"}</p></div>
          </section>

          <section className="card zz-card" aria-labelledby="zz-map-title">
            <div className="zz-card-head">
              <h2 id="zz-map-title"><Icon name="route"/>黑板位置與清洗紀錄</h2>
              <div className="zz-row">
                <button type="button" disabled={!idle || !zigzag || status.estop}
                  onClick={()=>{ lock(null); void ble.issue(operations.prepare, 1, "測試四向測距"); }}>
                  <Icon name="scan"/>只測距</button>
                <button type="button" disabled={!idle} onClick={ble.clearTrack}>清除紀錄</button>
              </div>
            </div>
            <div className="zz-range">{["前方","後方","左側","右側"].map((label,i)=>{
              const mm = status?.tofMm[i] ?? 0;
              const enabled = online && !!(status.tofMask & (1 << i));
              return <div key={label} className={enabled && mm > 0 && mm <= triggerMm ? "near":""}>
                <span><Icon name="arrow"/>{label}</span>
                <b>{!enabled ? "未啟用" : mm === 65535 ? "超出量程" : formatMm(mm)}</b>
              </div>;
            })}</div>
            <BoardMap geometry={store.geometry} track={track} tofMm={status?.tofMm ?? []} tofMask={status?.tofMask ?? 0} live={online} />
            {online && status.prepared && <p className="zz-note">
              啟用的 ToF：{tofDirections.filter((_, i) => status.tofMask & (1 << i)).join("、") || "無"}
              {status.tofMask !== 15 && "。未啟用的方向不參與定位（前方以外的 ToF 失敗不影響行駛）。"}</p>}
          </section>

          <section className="card zz-card" aria-labelledby="zz-flow-title">
            <h2 id="zz-flow-title">Z 字流程</h2>
            <ol className="zz-flow">
              {flowSteps.map((step) => <li key={step.key}
                className={(step.phases as readonly string[]).includes(phase) && status?.active ? "on" : ""}>{step.key === "shift" ? `換行 ${store.geometry.shiftMm / 10} cm` : step.label}</li>)}
            </ol>
            <p className="zz-note">到邊（前方 ≤ {triggerMm / 10} cm）→ 轉 90° → 換行 {store.geometry.shiftMm / 10} cm → 同方向再轉 90° → 往回清；
              下一次到邊改向另一側轉。每個動作之間停車 1 秒，方便觀察。一側清到底後掉頭沿邊回程，再清出發點另一側，兩趟的清洗區域可能重疊。</p>
          </section>

          <section className="card zz-card" aria-labelledby="zz-mission-title">
            <h2 id="zz-mission-title">開始清洗</h2>
            <ol className="zz-steps">
              {steps.map((s, i) => <li key={s.key} className={s.state}><span className="zz-step-no">{s.state === "done" ? "✓" : i + 1}</span>{s.label}</li>)}
            </ol>
            <label className="zz-check"><input type="checkbox" checked={sure} disabled={rangingOnly || !idle || !!status?.estop}
              onChange={(e) => { confirm(e.currentTarget.checked ? link.connectedAt : null); lock(null); }} />
              {link.demo || link.rosSimulated ? "模擬安全確認（不會連接實機）" : rangingOnly ? "實機行駛已鎖定" : "安全繩已固定、下方淨空、機身已放在黑板上且水已補滿"}</label>
            <div className="zz-row">
              <button type="button" disabled={!idle || !sure || status.estop || !zigzag}
                onClick={() => { lock(null); void ble.issue(operations.prepare, 1, "準備感測器"); }}><Icon name="scan"/>準備</button>
              <button type="button" disabled={!idle || !sure || !zigzag || status.estop || !status.prepared}
                onClick={async () => { if (await ble.issue(operations.lockOrigin, 1, "鎖定起點")) lock(link.connectedAt); }}><Icon name="aim"/>鎖定起點</button>
              <button type="button" className="primary" disabled={blockers.length > 0}
                onClick={() => { lock(null); void ble.issue(operations.startSegments, lanesArg(settings), "開始清洗"); }}><Icon name="play"/>開始清洗</button>
            </div>
            {online && !status.active && blockers.length > 0 && <p className="zz-note">還不能開始：{blockers[0]}</p>}
            {online && !status.active && status.prepared && startHints(status.tofMm, status.tofMask).map((hint) =>
              <p key={hint} className="zz-note warn">{hint}</p>)}
            {online && status.tofErrorIndex > 0 && <p className="notice danger" role="alert">
              前方 ToF 準備失敗：{status.diagnostic === "address" ? addressLabels[status.addressDetail] ?? "位址檢查未通過。" : "初始化失敗。"}
              請檢查 GP13 ToF 的供電、SDA／SCL 與 XSHUT 後再按「準備」。</p>}
            {calibration?.stopReason ? <p className="zz-note">上次停止原因：<b>{stopReasons[calibration.stopReason] ?? `代碼 ${calibration.stopReason}`}</b></p> : null}
          </section>

          <section className="card zz-card" aria-labelledby="zz-trace-title">
            <h2 id="zz-trace-title">前方 ToF 走勢</h2>
            <FrontTrace samples={ble.history} now={clock.now} />
          </section>

          <KeyboardDrive issue={ble.issue} dutyPercent={calibration?.zigzag ? calibration.dutyPercent : null}
            allowed={online && zigzag && !status.estop && !status.active} />
        </div>

        <aside className="zz-side">
          <section className="card zz-card" aria-labelledby="zz-link-title">
            <div className="zz-card-head">
              <h2 id="zz-link-title"><Icon name={link.ros ? "link" : "bluetooth"}/>{link.ros ? "ROS 2 連線" : link.demo ? "模擬連線" : "藍牙連線"}</h2>
              <span className={`zz-chip ${link.state === "connected" ? "ok" : link.state === "lost" ? "danger" : "warn"}`}>{linkLabels[link.state]}</span>
            </div>
            <dl className="zz-kv">
              <div><dt>裝置</dt><dd>{link.deviceName || "—"}</dd></div>
              {link.ros ? <div><dt>橋接</dt><dd>{rosUrl}</dd></div> : <div><dt>回應時間</dt><dd>{link.rttMs !== null && online ? `${link.rttMs} ms` : "—"}</dd></div>}
              <div><dt>上次更新</dt><dd>{link.lastOkAt !== null ? `${((clock.now - link.lastOkAt) / 1000).toFixed(1)} 秒前` : "—"}</dd></div>
              <div><dt>已連線</dt><dd>{link.connectedAt !== null ? formatDuration(clock.now - link.connectedAt) : "—"}</dd></div>
              <div><dt>斷線次數</dt><dd>{link.drops}</dd></div>
              <div><dt>自動重連成功</dt><dd>{link.reconnects}</dd></div>
            </dl>
            {link.state === "reconnecting" && <p role="status">第 {link.attempt} 次重連
              {link.nextRetryAt !== null && link.nextRetryAt > clock.now ? `，${Math.ceil((link.nextRetryAt - clock.now) / 1000)} 秒後嘗試` : "中…"}</p>}
            <label className="zz-check"><input type="checkbox" checked={ble.autoReconnect}
              onChange={(e) => ble.setAutoReconnect(e.currentTarget.checked)} /> 斷線後自動重連（只恢復監看，不會自動行駛）</label>
            <div className="zz-row">
              {(link.state === "lost" || link.state === "reconnecting" || link.state === "paused") &&
                <button type="button" className="primary" onClick={ble.retryNow}>立即重連</button>}
              <button type="button" onClick={() => void closeLink()}><Icon name="power"/>中斷連線</button>
            </div>
            {link.demo && <div className="zz-demo">
              <h3>模擬控制</h3>
              <div className="zz-row">
                <label className="zz-field"><span>模擬速度</span>
                  <select value={demoSpeed} onChange={(e) => { const v = Number(e.target.value); setDemoSpeed(v); demo.current?.setSpeed(v); }}>
                    <option value={1}>1×（實際）</option><option value={4}>4×</option><option value={10}>10×</option>
                  </select>
                </label>
                <button type="button" disabled={!online} onClick={() => demo.current?.drop()}>模擬藍牙斷線</button>
                <button disabled={!idle} onClick={()=>place("middle")}>板面中央</button>
                <button disabled={!idle} onClick={()=>place("edge")}>車頭貼邊</button>
                <button disabled={!idle} onClick={()=>place("corner")}>角落出發</button>
                <button disabled={!idle} onClick={()=>place("random")}>隨機放置機身</button>
              </div>
            </div>}
          </section>

          <DriveSettingsPanel store={store} save={save} calibration={calibration} issue={ble.issue}
            canAct={!rangingOnly && idle && !status.estop && zigzag} />
          <GeometryPanel store={store} save={save} track={track} locked={!!status?.active} />

          <section className="card zz-card" aria-labelledby="zz-log-title">
            <div className="zz-card-head">
              <h2 id="zz-log-title">事件紀錄</h2>
              <button type="button" disabled={!ble.log.length} onClick={() => void navigator.clipboard?.writeText(
                ble.log.map((e) => `${e.at} ${e.text}`).reverse().join("\n"))}>複製</button>
            </div>
            <ol className="zz-log">
              {ble.log.slice(0, 40).map((e) => <li key={e.id} className={e.tone}><time>{e.at}</time>{e.text}</li>)}
              {!ble.log.length && <li>尚無紀錄</li>}
            </ol>
          </section>
          <p className="zz-note">設定值：出力 {picoValues(settings).dutyPercent}%、轉 90° {picoValues(settings).turn90Ms} ms、
            換行 {picoValues(settings).shiftMs} ms（{store.geometry.shiftMm / 10} cm）。</p>
        </aside>
      </div>
      {ble.message && <p className="zz-toast" role="status">{status?.phase==="complete" && !status.active ?
        "任務已完成，覆蓋率為估算值。" : ble.message}</p>}
    </>}
  </main>;
}
