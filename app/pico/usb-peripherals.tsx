"use client";

import { useEffect, useRef, useState } from "react";

const api = "http://127.0.0.1:8766/pico";
const controls = {
  drive: "M1、M3 短轉 150 ms",
  pump: "水泵短噴 100 ms",
  estop: "送出全停",
  "tof-init": "啟動四顆 ToF",
  "tof-read": "讀取四向距離",
  "imu-read": "讀取 IMU",
  "auto-prepare": "準備自動任務",
  "auto-lock-origin": "鎖定起點",
  "auto-start-left": "開始自動行駛",
  "auto-start-right": "開始自動行駛",
  "auto-stop": "停止",
  "auto-estop": "緊急停止",
  "auto-reset": "解除急停",
  "auto-tof-read": "讀取四向距離",
  "auto-manual-forward": "前進",
  "auto-manual-back": "後退",
  "auto-manual-left": "左轉",
  "auto-manual-right": "右轉",
};
type Action = keyof typeof controls;
const manualActions = ["auto-manual-forward", "auto-manual-back", "auto-manual-left",
  "auto-manual-right"] as const;
type Fields = Record<string, string>;
const autoLabels: Record<string, string> = {
  idle: "待命", starting: "啟動中", cleaning: "直行中", changing_lane: "換排中",
  done: "完成", stopped: "已停止", estop: "急停鎖定", link_lost: "失聯停機",
  interlock: "安全條件中止", output_interlock: "輸出異常中止",
  encoder_read_failed: "編碼器讀取失敗", interrupted: "任務中止",
  origin_changed: "起點已變動，請重新鎖定",
  manual: "手動短動中", manual_done: "手動短動已結束", manual_interlock: "手動安全條件中止",
};

export default function UsbPeripherals({ autoOnly = false }: { autoOnly?: boolean }) {
  const [fields, setFields] = useState<Fields | null>(null);
  const [armed, setArmed] = useState<"drive" | "pump" | null>(null);
  const [manualConfirmed, setManualConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [message, setMessage] = useState("");
  const [ranges, setRanges] = useState("");
  const [imu, setImu] = useState("");
  const [side, setSide] = useState<"left" | "right">("left");
  const [autoConfirmed, setAutoConfirmed] = useState(false);
  const active = useRef(false);
  const running = useRef(false);
  const stoppingRequest = useRef(false);
  const messageSequence = useRef(0);
  const runId = useRef("");

  useEffect(() => {
    active.current = true;
    let ended = false;
    let timer: number;
    async function poll() {
      let next: Fields | null = null;
      let nextRun = "";
      try {
        const response = await fetch(`${api}/status`, { cache: "no-store", signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          const state = await response.json();
          if (state.fresh === true && state.state === "connected") {
            next = state.fields;
            nextRun = state.run_id;
          }
        }
      } catch {
        // A missing or stale publisher clears live values and the operation confirmation.
      }
      if (ended) return;
      if (runId.current !== nextRun || !next) {
        setArmed(null);
        setManualConfirmed(false);
        setRanges("");
        setImu("");
        setAutoConfirmed(false);
      }
      runId.current = nextRun;
      setFields(next);
      timer = window.setTimeout(poll, 1000);
    }
    void poll();
    return () => { ended = true; active.current = false; window.clearTimeout(timer); };
  }, []);

  const supported = fields?.drive_pwm_bench === "1";
  const automatic = Boolean(fields?.auto_state);
  const inMotion = fields?.active === "1";
  const standalone = fields?.standalone === "1";
  const bleControl = fields?.ble_control === "1";
  const usbControl = !standalone && !bleControl;
  const released = fields?.estop_released === "1";
  const autoDiagnostics = automatic && fields?.imu_ready !== undefined;
  const manualReady = automatic && !inMotion && released && fields?.manual_capable === "1"
    && fields.prepared === "1" && fields.imu_zeroed === "1" && fields.estop === "0"
    && fields.stop_write_ack === "1";
  const originLocked = fields?.origin_locked === "1";
  const canLockOrigin = automatic && usbControl && !inMotion && fields?.prepared === "1"
    && fields.estop === "0" && fields.stop_write_ack === "1" && fields.origin_locked !== undefined
    && (!autoDiagnostics || fields.imu_zeroed === "1");
  const autoReady = canLockOrigin && originLocked && fields?.water_available === "1";
  const locked = fields?.state === "locked";
  const ready = locked && fields?.stop_write_ack === "1" && fields.output_uncertain === "0"
    && fields.estop_released === "1";

  async function issue(action: Action) {
    const isStop = action === "auto-stop" || action === "auto-estop";
    if (stoppingRequest.current || (!isStop && running.current)) return;
    const expectedRun = runId.current;
    const messageId = ++messageSequence.current;
    if (isStop) {
      stoppingRequest.current = true;
      setStopping(true);
    } else {
      running.current = true;
      setBusy(true);
    }
    setArmed(null);
    setManualConfirmed(false);
    setAutoConfirmed(false);
    setMessage("等待 Pico 回覆…");
    const readingRanges = action.startsWith("tof-") || action === "auto-tof-read";
    if (readingRanges) setRanges("");
    if (action === "imu-read") setImu("");
    try {
      const response = await fetch(`${api}/${action}-jog`, {
        method: "POST", headers: { "X-Pico-Bench": action },
        signal: AbortSignal.timeout(action === "auto-prepare" ? 15500 : 7500),
      });
      const reply = await response.json();
      if (!active.current || messageSequence.current !== messageId) return;
      if (!response.ok || reply.channel !== action || runId.current !== expectedRun) {
        throw new Error("Unconfirmed Pico operation");
      }
      if (action === "drive" && reply.result === "forward_stopped") {
        setMessage(reply.seen_mask === "5" ? "停止寫入已確認，M1、M3 編碼器都有變化。"
          : `停止寫入已確認。編碼器回讀遮罩 ${reply.seen_mask}，請核對兩路接線。`);
      } else if (action === "pump" && reply.result === "pump_completed") {
        setMessage("Pico 已結束 100 ms 泵控制輸出。請目視確認是否出水。");
      } else if (action === "estop" && reply.result === "stop_confirmed") {
        setMessage("Pico 已關閉泵輸出並確認馬達停止寫入。");
      } else if (action === "auto-estop" && reply.result === "stop_confirmed") {
        setMessage("Pico 已鎖定急停，並確認馬達停止寫入。");
      } else if (action === "auto-reset" && reply.result === "auto_reset") {
        setMessage("急停已解除。請重新確認並鎖定起點。");
      } else if (action === "auto-reset" && reply.result === "auto_reset_rejected") {
        setMessage("Pico 拒絕解除急停。請核對機身急停與感測器狀態。");
      } else if (action === "auto-stop" && reply.result === "stop_confirmed") {
        setMessage("Pico 已結束任務並確認馬達停止寫入。");
      } else if (action === "auto-lock-origin" && reply.result === "origin_locked") {
        setMessage("Pico 已記錄左右履帶的起點計數。");
      } else if (action === "auto-lock-origin" && reply.result === "origin_rejected") {
        setMessage("Pico 未能鎖定起點。請確認馬達板停止寫入及編碼器連線。");
      } else if (action === "auto-prepare" && reply.result === "auto_prepared") {
        setMessage("Pico 已載入校正並完成感測器準備。");
      } else if (action.startsWith("auto-start-") && reply.result === "auto_started") {
        setMessage("Pico 已接受啟動，任務狀態以韌體回報為準。");
      } else if (reply.result === "manual_completed") {
        setMessage("Pico 已結束短動，並確認馬達停止寫入。");
      } else if (reply.result === "manual_interrupted") {
        setMessage(`短動已中止，馬達停止寫入已確認。${autoLabels[reply.reading] ?? ""}`);
      } else if (reply.result === "manual_rejected") {
        setMessage("Pico 拒絕短動。請核對四向距離、板面姿態及電池狀態。");
      } else if (reply.result === "auto_prepare_failed" || reply.result === "auto_rejected") {
        const detail = typeof reply.reading === "string" && reply.reading ? ` ${reply.reading}` : "";
        setMessage(`Pico 尚未進入自動行駛。${detail}`);
      } else if (typeof reply.reading === "string" && ["sensor_reading", "sensor_error"].includes(reply.result)) {
        if (readingRanges) setRanges(reply.reading);
        if (action === "imu-read") setImu(reply.reading);
        setMessage(reply.result === "sensor_reading" ? "已收到 Pico 回覆。" : "感測器回覆異常，請查看原始訊息。");
      } else {
        throw new Error("Pico operation rejected or not confirmed");
      }
    } catch {
      if (active.current && messageSequence.current === messageId) {
        setMessage("本次操作未獲確認。請檢查連線與供電。若車或泵仍在運轉，使用機身急停或切斷輸出電源。");
      }
    } finally {
      if (isStop) {
        stoppingRequest.current = false;
        if (active.current) setStopping(false);
      } else {
        running.current = false;
        if (active.current) setBusy(false);
      }
    }
  }

  const button = (action: Action, disabled: boolean, className?: string) => (
    <button type="button" className={className}
      disabled={stopping || disabled || (busy && action !== "auto-stop" && action !== "auto-estop")}
      onClick={() => void issue(action)}>{controls[action]}</button>
  );

  return <>
    {!autoOnly && <section className="card motor-test" aria-label="USB 硬體控制" hidden={automatic}>
      <h2>USB 硬體控制</h2>
      <p>{fields ? `Pico USB 已連線 · ${fields.profile}` : "等待 Pico USB 韌體回報"}</p>
      <p>機身急停訊號：{fields?.estop_released === "1" ? "已釋放" : fields?.estop_released === "0" ? "已觸發" : "未取得"}</p>
      {button("estop", !fields)}
      <p>此按鈕使用序列埠送出停止。立即停機請使用機身急停或切斷輸出電源。</p>
      {supported && <>
        <div className="motor-test-options">
          <label><input type="radio" name="usb-arm" checked={armed === "drive"} disabled={busy || !ready}
            onChange={() => setArmed("drive")} /> 底盤在地面、前方淨空，線材避開履帶</label>
          {fields?.pump_bench === "1" && <label><input type="radio" name="usb-arm" checked={armed === "pump"} disabled={busy || !ready}
            onChange={() => setArmed("pump")} /> 車身靜止，水泵驅動已接妥，水路可接水</label>}
        </div>
        <div className="motor-test-buttons">
          {button("drive", !ready || armed !== "drive")}
          {fields?.pump_bench === "1" && button("pump", !ready || armed !== "pump")}
        </div>
      </>}
      {fields && !supported && <p>請使用四模組 USB 韌體以操作雙馬達、水泵和感測器。</p>}
      {!automatic && <p role="status">{message}</p>}
    </section>}
    <section className="card motor-test" aria-label="自動行駛">
      <h2>自動行駛</h2>
      {automatic && fields ? <>
        <dl className="sensor-grid">
          <div><dt>任務狀態</dt><dd aria-live="polite">{fields.estop === "1" ? "急停鎖定" : autoLabels[fields.auto_state] ?? fields.auto_state}</dd></div>
          <div><dt>已完成列數</dt><dd>{fields.rows}／{fields.planned_rows}</dd></div>
          <div><dt>黑板擦起點</dt><dd>{inMotion ? "起點已用於本次任務" : originLocked ? "已鎖定" : "未鎖定"}</dd></div>
          <div><dt>停止寫入確認</dt><dd>{inMotion ? "等候任務停止" : fields.stop_write_ack === "1" ? "已確認" : "未確認"}</dd></div>
          <div><dt>感測器準備</dt><dd>{fields.prepared === "1" ? "已準備" : "未準備"}</dd></div>
          {autoDiagnostics && <>
            <div><dt>IMU 歸零</dt><dd>{fields.imu_zeroed === "1" ? "已完成" : "未完成"}</dd></div>
            <div><dt>任務相對轉角</dt><dd>{fields.heading_valid === "1"
              ? `${(Number(fields.heading_cdeg) / 100).toFixed(1)}°` : "—"}</dd></div>
            <div><dt>電池電壓</dt><dd>{Number(fields.battery_mv) > 0
              ? `${(Number(fields.battery_mv) / 1000).toFixed(2)} V` : "未取得"}</dd></div>
            <div><dt>BLE 狀態服務</dt><dd>{fields.ble_ready === "1" ? "已啟動" : "未啟動"}</dd></div>
            <div><dt>水泵控制輸出</dt><dd>{fields.pump_output === "1" ? "開啟" : "關閉"}</dd></div>
            <div><dt>估算剩水可供噴灑</dt><dd>{fields.water_available === "1" ? "可用" : "未確認或不足"}</dd></div>
          </>}
        </dl>
        {usbControl && <><label><input type="checkbox" checked={autoConfirmed} disabled={busy || inMotion}
          onChange={(event) => setAutoConfirmed(event.currentTarget.checked)} /> 安全繩已固定、黑板下方淨空、已對準起點且水已補滿</label>
        <label>首次換排方向
          <select value={side} disabled={busy || inMotion} onChange={(event) => {
            setSide(event.currentTarget.value === "right" ? "right" : "left");
            setAutoConfirmed(false);
          }}><option value="left">向左</option><option value="right">向右</option></select>
        </label></>}
        {standalone && <p>獨立模式使用機身按鈕準備並啟動清潔。</p>}
        {bleControl && <p>請在首頁透過藍牙準備並啟動清潔。</p>}
        <div className="motor-test-buttons">
          {usbControl && <>
            {button("auto-prepare", inMotion || (autoDiagnostics ? !released : fields.estop !== "0") || !autoConfirmed)}
            {button("auto-lock-origin", !canLockOrigin || !autoConfirmed)}
            {button(`auto-start-${side}`, !autoReady || !autoConfirmed, "primary")}
          </>}
          {button("auto-stop", false)}
          {button("auto-estop", false, "emergency")}
          {usbControl && fields.estop === "1" && button("auto-reset",
            !autoConfirmed || (autoDiagnostics && (!released || fields.prepared !== "1")))}
        </div>
        {fields.manual_capable === "1" && <fieldset disabled={busy || stopping || !manualReady}>
          <legend>手動行駛</legend>
          <label><input type="checkbox" checked={manualConfirmed}
            onChange={(event) => setManualConfirmed(event.currentTarget.checked)} /> 安全繩已固定，移動方向淨空</label>
          <div className="motor-test-buttons">
            {manualActions.map((action) => <span key={action}>{button(action, !manualConfirmed)}</span>)}
          </div>
          <p>每次按下最多短動 150 ms。短動會解除原本的起點鎖定。</p>
        </fieldset>}
        {fields.origin_locked === undefined && <p>目前韌體未回報起點鎖定。請更新自動行駛韌體。</p>}
        <p>{usbControl && "先手動對準起點，再鎖定。"}立即停機請使用機身急停或切斷輸出電源。</p>
        <p role="status">{message}</p>
      </> : <>
        <p>等待機器上電，請查看 Pico 藍牙狀態。</p>
        <div className="motor-test-buttons">{button("auto-lock-origin", true)}{button("auto-start-left", true)}
          {button("auto-stop", true)}{button("auto-estop", true, "emergency")}</div>
      </>}
    </section>
    {(!autoOnly && supported || autoDiagnostics) && <section className="card motor-test" aria-label="USB 感測器">
      <h2>感測器讀取</h2>
      <div className="motor-test-buttons">
        {supported && button("tof-init", !locked)}
        {autoDiagnostics ? button("auto-tof-read", !released || inMotion || fields?.prepared !== "1")
          : button("tof-read", !locked)}
        {button("imu-read", autoDiagnostics ? !released || inMotion : !locked)}
      </div>
      <div><h3>四向 ToF 距離與狀態</h3><pre>{ranges || "尚未讀取"}</pre></div>
      <div><h3>IMU 三軸加速度、角速度與傾角</h3><pre>{imu || "尚未讀取"}</pre></div>
    </section>}
  </>;
}
