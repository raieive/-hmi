"use client";

import { useEffect, useRef, useState } from "react";
import { allTof, connectAutoBle, maxSegments, operations, tofDirections, type Calibration, type Operation } from "./auto-ble-client";
import CalibrationPanel from "./calibration-panel";
import TimedSettings from "./timed-settings";

type Session = Awaited<ReturnType<typeof connectAutoBle>>;
type Status = Session["initial"];
const taskLabels: Record<Status["phase"], string> = {
  idle: "待命", straight: "直行清洗", right: "向右轉向", checkRight: "檢查前方淨空",
  left: "向左轉向", checkLeft: "檢查前方淨空", blocked: "前方淨空不足",
  complete: "清洗完成", fault: "任務已中止，請檢查機身與感測器",
  // Z 字模式新增階段（新版控制台見 zigzag-console.tsx）。
  shift: "換行前進", secondRight: "再右轉 90°", secondLeft: "再左轉 90°", checkSecond: "檢查前方淨空",
  around: "掉頭 180°", checkAround: "檢查前方淨空", transit: "回程到另一側",
};
const diagnosticLabels: Record<Status["diagnostic"], string> = {
  idle: "尚未測試", ok: "已取得有效距離", address: "未通過前方 ToF 的識別或位址檢查",
  initialization: "前方 ToF 初始化失敗", timeout: "等待前方 ToF 量測逾時",
  invalid: "前方 ToF 回報無效量測", bus: "讀取前方 ToF 時發生 I²C 錯誤",
  interrupt: "前方 ToF 回傳非預期的中斷狀態",
};
const addressLabels: Record<Status["addressDetail"], string> = {
  unknown: "",
  defaultActive: "四條 XSHUT 拉低後，預設位址 0x29 仍有回應。",
  assignedActive: "開啟前方 ToF 之前，目標位址 0x30 已有回應。",
  shutdownLow: "釋放 GP13 後，Pico W 的 GP13 仍讀為低電位。",
  noIdReply: "已開啟 GP13（XSHUT），但 0x29 未回覆識別碼讀取。請確認該顆 ToF 的供電與 SDA／SCL 接線。",
  unexpectedId: "0x29 有回覆，但讀到的晶片識別碼不符。",
  addressWrite: "識別成功，寫入新位址 0x30 時失敗。",
  addressReadback: "寫入新位址後，位址驗證未通過。",
  finalReadback: "新位址最後一次複查未通過。",
};

// 韌體以 0xFFFF 表示通訊正常但超出量程；行駛判斷將此方向視為淨空。
function formatMm(mm: number) {
  if (mm === 0xffff) return "超出量程（淨空）";
  return mm ? `${mm} mm` : "尚無有效讀值";
}

export default function AutoBleControls() {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>();
  const [confirmed, setConfirmed] = useState(false);
  const [segments, setSegments] = useState("1");
  const [message, setMessage] = useState("");
  const session = useRef<Session | null>(null);
  const pending = useRef(false);
  const userCommand = useRef(false);
  const running = useRef(false);
  const [calibration, setCalibration] = useState<Calibration>();
  const ticks = useRef(0);

  function disconnect(message: string) {
    const current = session.current;
    session.current = null;
    running.current = false;
    current?.disconnect();
    setStatus(undefined);
    setCalibration(undefined);
    setConfirmed(false);
    setMessage(message);
  }

  function received(current: Session, value: Status) {
    if (session.current === current) setStatus(value);
  }

  useEffect(() => {
    const tick = window.setInterval(async () => {
      const current = session.current;
      if (!current || pending.current || userCommand.current) return;
      pending.current = true;
      try {
        if (running.current) await current.send(operations.heartbeat);
        const next = await current.read();
        if (session.current === current) {
          running.current = next.active && running.current;
          setStatus(next);
        }
        // 校正量測約每 0.5 秒讀一次；行駛中不讀，避免拖慢心跳。讀取失敗不影響連線。
        if (!running.current && current.readCalibration && ++ticks.current % 3 === 0) {
          try {
            const value = await current.readCalibration();
            if (session.current === current) setCalibration(value);
          } catch { /* 舊韌體或暫時讀取失敗，保留上一筆 */ }
        }
      } catch {
        if (session.current === current) disconnect("BLE 回報中斷。");
      } finally {
        pending.current = false;
      }
    }, 160);
    function hide() {
      if (document.hidden && session.current) disconnect("操作台離開前景，已關閉 BLE 連線。");
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", hide);
      const current = session.current;
      session.current = null;
      current?.disconnect();
    };
  }, []);

  async function connect() {
    if (pending.current || session.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const current = await connectAutoBle(key.trim(), () => {
        if (session.current === current) disconnect("Pico 藍牙已斷線。");
      });
      session.current = current;
      setKey("");
      received(current, current.initial);
      setMessage("已讀到 Pico 狀態。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Pico 藍牙連線失敗。");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function issue(op: Operation, argument = 1) {
    const current = session.current;
    if (!current || !status) return;
    const stopping = op === operations.stop || op === operations.estop;
    if (stopping) running.current = false;
    if (stopping && (pending.current || userCommand.current)) {
      disconnect("BLE 有請求進行中，已斷線停送心跳。請確認機身停止。");
      return;
    }
    if (userCommand.current) return;
    userCommand.current = true;
    setBusy(true);
    try {
      const waitUntil = performance.now() + 500;
      while (pending.current && performance.now() < waitUntil)
        await new Promise((resolve) => setTimeout(resolve, 20));
      if (session.current !== current) return;
      if (pending.current) throw new Error("BLE occupied");
      const before = await current.read();
      await current.send(op, argument);
      const deadline = performance.now() + 4500;
      while (session.current === current && performance.now() < deadline) {
        const next = await current.read();
        if (next.sequence === ((before.sequence + 1) & 255)) {
          received(current, next);
          running.current = next.active && !stopping && (running.current || next.accepted);
          setMessage(next.accepted ? (stopping ? "Pico 已確認停止寫入。" :
            op === operations.diagnoseFront || op === operations.setTofMask ? "Pico 已回報診斷結果。" :
            "Pico 已接受指令。")
            : op === operations.resume && next.phase === "blocked" ? "前方淨空不足，請清除障礙後再按繼續。"
            : "Pico 拒絕指令，請查看準備、起點與停機狀態。");
          if (stopping && !next.accepted) disconnect("停止寫入尚未確認。請使用機身停機。");
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 45));
      }
      throw new Error("No BLE result");
    } catch {
      if (session.current === current) disconnect("BLE 指令未獲確認，已關閉連線。");
    } finally {
      userCommand.current = false;
      setBusy(false);
    }
  }

  const ready = !!status && !busy && !status.busy && !status.active;
  const segmentCount = Number(segments);
  const validSegments = Number.isInteger(segmentCount) && segmentCount >= 1 && segmentCount <= maxSegments;
  const canStart = ready && validSegments && confirmed && status.calibrated && status.prepared && status.origin &&
    status.stopAck && status.water && !status.estop;
  const canResume = !!status && status.active && !busy && !status.busy && !status.estop &&
    status.phase === "blocked" && status.stopAck && status.calibrated;
  const canTestTof = ready && !status.estop && !status.calibrated;

  return <section className="card motor-test" aria-label="藍牙自動行駛">
    <h2>藍牙自動行駛</h2>
    {status ? <>
      {status.legacy ? <p>已連線，請更新 Pico W 韌體以使用分段清洗。</p> :
        !status.calibrated && calibration?.timed ? <p role="alert">ToF＋時間模式：請先在下方「行駛設定」調好轉彎時間並按「寫入 Pico」，才能準備與啟動。</p> :
        !status.calibrated && <p role="alert">這是校正鎖定版韌體，「準備／鎖定起點／開始」會被 Pico 拒絕，車子不會動。
          請先用馬達台架量測 14 個 clean_setup 校正值，再以 CLEANER_LOCAL_PLAN 與
          CLEANER_BLE_CALIBRATION_VERIFIED=ON 重新建置並燒錄，詳見 docs/整合問題與修正_2026-12-16.md。</p>}
      <dl className="sensor-grid">
        <div><dt>任務狀態</dt><dd>{status.estop ? "急停鎖定" : taskLabels[status.phase]}</dd></div>
        <div><dt>完成段數</dt><dd>{status.legacy ? "—" : `${status.segments}／${status.plannedSegments}`}</dd></div>
        <div><dt>{status.diagnosticSupported && !status.calibrated ? "前方最近一次診斷（GP13）" :
          "前方距離（GP13）"}</dt><dd>{formatMm(status.frontMm)}</dd></div>
        <div><dt>感測器</dt><dd>{status.prepared ? "已準備" : "未準備"}</dd></div>
        <div><dt>起點</dt><dd>{status.origin ? "已鎖定" : "未鎖定"}</dd></div>
        <div><dt>停止寫入</dt><dd>{status.stopAck ? "已確認" : "未確認"}</dd></div>
      </dl>
      {!status.active && (calibration?.timed ?
        <TimedSettings data={calibration} canAct={ready && !status.estop} issue={issue}
          onStop={() => void issue(operations.stop)} /> :
        <CalibrationPanel data={calibration} supported={!!session.current?.readCalibration}
          canDrive={ready && !status.estop} onDrive={(tenths) => void issue(operations.calibDrive, tenths)}
          onStop={() => void issue(operations.stop)} />)}
      {status.tofControlsSupported && <div>
        <h3>四向 ToF</h3>
        <dl className="sensor-grid">{tofDirections.map((direction, index) => {
          const bit = 1 << index;
          const enabled = Boolean(status.tofMask & bit);
          const distance = status.tofMm[index];
          return <div key={direction}>
            <dt>{direction}</dt>
            <dd>{enabled ? formatMm(distance) : "關閉"}</dd>
            {!status.calibrated && <button type="button" aria-pressed={enabled} disabled={!canTestTof}
              onClick={() => void issue(operations.setTofMask, status.tofMask ^ bit)}>
              {enabled ? `關閉${direction}` : `開啟${direction}`}
            </button>}
          </div>;
        })}</dl>
        {!status.calibrated && <div className="motor-test-buttons">
          <button disabled={!canTestTof || status.tofMask === allTof}
            onClick={() => void issue(operations.setTofMask, allTof)}>開啟四顆 ToF</button>
          <button disabled={!canTestTof || !status.tofMask}
            onClick={() => void issue(operations.setTofMask, 0)}>關閉四顆 ToF</button>
        </div>}
        {status.tofErrorIndex > 0 && <p role="status">
          {tofDirections[status.tofErrorIndex - 1]} ToF {status.diagnostic === "address" ?
            `未通過位址檢查。${addressLabels[status.addressDetail]}` : "初始化失敗。"}ToF 已停止量測，請檢查該顆的供電、SDA／SCL 與 XSHUT 接線後再按一次「準備自動任務」。
        </p>}
      </div>}
      {status.diagnosticSupported && !status.calibrated && <div>
        <button disabled={!canTestTof || Boolean(status.tofMask)}
          onClick={() => void issue(operations.diagnoseFront)}>診斷前方 ToF（GP13）</button>
        {!status.tofMask && !status.tofErrorIndex && <p role="status">{diagnosticLabels[status.diagnostic]}
          {status.diagnostic === "address" && `。${addressLabels[status.addressDetail]}`}
          {status.diagnostic === "invalid" && `（感測器狀態碼 ${status.diagnosticStatus}）`}</p>}
      </div>}
      <label><input type="checkbox" checked={confirmed} disabled={!ready}
        onChange={(event) => setConfirmed(event.currentTarget.checked)} /> 安全繩已固定、下方淨空、已對準起點且水已補滿</label>
      <label>{calibration?.timed ? (calibration.segmentMs ? `清洗段數（每段 ${calibration.segmentMs / 1000} 秒）` : "清洗段數（不計段模式不使用）") : "清洗段數（每段 200 mm）"}
        <input type="number" min="1" max={maxSegments} step="1" value={segments} disabled={!ready}
          onChange={(event) => setSegments(event.target.value)} />
      </label>
      <div className="motor-test-buttons">
        <button disabled={!ready || !confirmed || !status.calibrated} onClick={() => void issue(operations.prepare)}>準備自動任務</button>
        <button disabled={!ready || !confirmed || !status.calibrated || status.estop || !status.prepared}
          onClick={() => void issue(operations.lockOrigin)}>鎖定起點</button>
        <button className="primary" disabled={!canStart}
          onClick={() => void issue(operations.startSegments, segmentCount)}>開始自動清洗</button>
        <button disabled={!canResume} onClick={() => void issue(operations.resume)}>繼續</button>
        <button onClick={() => void issue(operations.stop)}>停止清洗</button>
        <button className="emergency" onClick={() => void issue(operations.estop)}>緊急停止</button>
        {status.estop && <button disabled={!ready || !status.prepared} onClick={() => void issue(operations.reset)}>解除急停</button>}
        <button onClick={() => disconnect("已關閉 BLE 連線。")}>中斷連線</button>
      </div>
    </> : <div className="motor-test-buttons">
      <label>BLE 操控金鑰 <input type="password" value={key} autoComplete="off"
        onChange={(event) => setKey(event.currentTarget.value)} disabled={busy} /></label>
      <button className="primary" disabled={busy} onClick={() => void connect()}>連線到 Pico</button>
    </div>}
    <p role="status">{message}</p>
  </section>;
}
