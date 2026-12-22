"use client";
import Link from "next/link";

import { useEffect, useRef, useState } from "react";
import UsbPeripherals from "../usb-peripherals";

const labels = {
  waiting: "等待 Pico 藍牙狀態",
  connected: "Pico 藍牙已連線",
  disconnected: "Pico 藍牙已斷線",
  stale: "Pico 藍牙狀態已中斷",
  invalid: "Pico 藍牙狀態格式異常",
  unavailable: "狀態橋接器未連線",
};

type State = keyof typeof labels;
type Fields = {
  device_id: string; uptime_ms: number; m1_ready?: number; four_ready?: number;
  two_ready?: number; two_ground_ready?: number;
};
type Status = { state: State; fields: Fields | null; reconnected?: boolean };
type BenchMode = "m1" | "four" | "two";
type Setup = "m1" | "four-suspended" | "four-floor" | "two-floor" | "two-blackboard";

export default function PicoBleStatus() {
  const [status, setStatus] = useState<Status>({ state: "waiting", fields: null });
  const [mode, setMode] = useState<BenchMode>("m1");
  const [surface, setSurface] = useState<"suspended" | "floor">("suspended");
  const [twoSurface, setTwoSurface] = useState<"floor" | "blackboard">("floor");
  const [confirmed, setConfirmed] = useState<Setup | null>(null);
  const [busy, setBusy] = useState(false);
  const [passedMode, setPassedMode] = useState<BenchMode | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);

  useEffect(() => {
    let stopped = false;
    let timer: number;
    async function poll() {
      try {
        const response = await fetch("http://127.0.0.1:8766/pico/ble-status", {
          cache: "no-store", signal: AbortSignal.timeout(2000),
        });
        if (!response.ok) throw new Error("BLE status bridge unavailable");
        const result = await response.json();
        if (stopped) return;
        if (!Object.hasOwn(labels, result.state)) {
          setStatus({ state: "invalid", fields: null });
          setConfirmed(null);
        } else {
          const fields: Fields | null = result.state === "connected" && result.fresh === true
            ? result.fields : null;
          setStatus({ state: result.state, reconnected: result.reconnected === true,
            fields });
          if (fields?.two_ready !== undefined) setMode("two");
          else if (fields?.four_ready !== undefined) setMode("four");
          else if (fields?.m1_ready !== undefined) setMode("m1");
          if (fields?.m1_ready !== 1 && fields?.four_ready !== 1 && fields?.two_ground_ready !== 1) setConfirmed(null);
        }
      } catch {
        if (!stopped) {
          setStatus({ state: "unavailable", fields: null });
          setConfirmed(null);
        }
      } finally {
        if (!stopped) timer = window.setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, []);

  const { state, fields, reconnected } = status;
  const four = mode === "four";
  const two = mode === "two";
  const blackboard = two && twoSurface === "blackboard";
  const floor = two || (four && surface === "floor");
  const setup = two ? (blackboard ? "two-blackboard" : "two-floor") : four ? (floor ? "four-floor" : "four-suspended") : "m1";
  const ready = (two ? fields?.two_ground_ready : fields?.[`${mode}_ready`]) === 1;
  const jogPassed = passedMode === mode;
  const canRun = ready && confirmed === setup && !busy && !uncertain;

  async function runBench(linkTest: boolean, heartbeatTest = false) {
    if (!canRun || inFlight.current || (blackboard && !heartbeatTest) || (linkTest && (floor || !jogPassed))) return;
    const channel = heartbeatTest ? "ble-two-floor-heartbeat" : two ? "ble-two-floor" : `ble-${mode}${linkTest ? "-link" : ""}`;
    const path = `${channel}-${linkTest || heartbeatTest ? "test" : "jog"}`;
    inFlight.current = true;
    setConfirmed(null);
    setBusy(true);
    setMessage(linkTest ? "測試中，藍牙會短暫斷線。正在等待重連與 Pico 回報…" : "等待 Pico 回報短轉結果…");
    try {
      const response = await fetch(`http://127.0.0.1:8766/pico/${path}`, {
        method: "POST", headers: { "X-Pico-Bench": channel }, signal: AbortSignal.timeout(16000),
      });
      const outcome = await response.json();
      if (outcome.channel !== channel) throw new Error("Unexpected BLE M1 result");
      const multiResult = !linkTest && (four || two) && response.ok && /^\d+$/.test(outcome.sequence);
      const expectedMask = two ? 5 : 15;
      const elapsed = two && /^\d+$/.test(outcome.elapsed_ms) ? `（${outcome.elapsed_ms} ms）` : "";
      const countSummary = two
        ? /^-?\d+$/.test(outcome.m1_count_delta) && /^-?\d+$/.test(outcome.m3_count_delta)
          ? ` 左側 M1 計數差 ${outcome.m1_count_delta}，右側 M3 計數差 ${outcome.m3_count_delta}。`
          : " 本次未取得 M1、M3 的計數差。"
        : "";
      if (heartbeatTest) {
        if (!response.ok || outcome.result !== "link_stopped" || outcome.reason !== "lease_expired" ||
            !/^\d+$/.test(outcome.elapsed_ms)) throw new Error("Unconfirmed heartbeat timeout stop");
        setMessage(`心跳逾時測試通過。Pico 在 ${outcome.elapsed_ms} ms 送出停止並確認寫入。請關閉 OUTPUT。`);
      } else if (multiResult && outcome.result === "forward_stopped" && outcome.seen_mask === String(expectedMask)) {
        if (!floor) setPassedMode(mode);
        const channels = two ? "M1、M3" : "M1～M4";
        setMessage(`第 ${outcome.sequence} 次短轉${elapsed}。Pico 已確認停止寫入，${channels} 的編碼器都有變化。請關閉 OUTPUT。${countSummary}`);
      } else if (multiResult && outcome.result === "encoders_incomplete"
          && /^(?:[0-9]|1[0-4])$/.test(outcome.seen_mask)) {
        const missingMask = expectedMask & ~Number(outcome.seen_mask);
        const missing = ["M1", "M2", "M3", "M4"].filter((_, index) => missingMask & (1 << index));
        setUncertain(true);
        setMessage(`第 ${outcome.sequence} 次短轉${elapsed}。Pico 已確認停止寫入。${missing.join("、")} 的編碼器未讀到變化，請關閉 OUTPUT。${countSummary}`);
      } else if (!linkTest && mode === "m1" && outcome.result === "encoder_seen" && response.ok) {
        setPassedMode(mode);
        setMessage(`Pico 已回報停止寫入，M1 編碼器讀到變化（最後取樣 ${outcome.sample}）。請關閉 OUTPUT。`);
      } else if ((linkTest || two) && outcome.result === "link_stopped" && response.ok) {
        const cause = outcome.reason === "link_lost" ? "藍牙連線中斷" : "藍牙心跳逾時";
        const summary = linkTest ? "失聯停機測試通過。" : "本次直行提前停止。";
        if (two) setUncertain(true);
        setMessage(`${summary}Pico 因${cause}在 ${outcome.elapsed_ms} ms 送出停止，並確認停止寫入。請關閉 OUTPUT。`);
      } else if (outcome.result === "not_ready" || outcome.result === "busy") {
        setMessage("本次未發出短轉。請確認藍牙連線與馬達板供電狀態。");
      } else if (outcome.result === "no_encoder_sample" && response.ok) {
        setUncertain(true);
        setMessage("Pico 已回報停止寫入，本次未讀到 M1 編碼器變化。請關閉 OUTPUT。");
      } else {
        throw new Error("Unconfirmed BLE M1 result");
      }
    } catch {
      setUncertain(true);
      setMessage("未能確認本次測試結果。請關閉電源供應器的 OUTPUT，再檢查 Pico 狀態。");
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }
  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <p className="product">水洗黑板清潔機器人</p>
          <h1>Pico 藍牙狀態</h1>
        </div>
        <nav className="pico-links" aria-label="Pico 操作台導覽">
          <a className="view-link" href="#usb-controls">USB 硬體控制</a>
          <a className="view-link" href="/pico">USB 台架診斷</a>
          <Link className="view-link" href="/">回到實機控制台</Link>
        </nav>
      </header>
      <section className="metrics" aria-label="Pico 藍牙診斷摘要">
        <div><h2>ROS 2 藍牙回報</h2><p className="metric" aria-live="polite">
          <span className={fields ? "dot" : "dot off"} />
          {fields && reconnected ? "Pico 藍牙已重連" : labels[state]}</p></div>
        <div><h2>Pico 識別碼</h2><p className="metric pico-profile">{fields?.device_id ?? "—"}</p></div>
        <div><h2>Pico 運作時間</h2><p className="metric">{fields ? `${Math.floor(fields.uptime_ms / 1000)} 秒` : "—"}</p></div>
      </section>
      {(fields?.[`${mode}_ready`] !== undefined || busy || message) && <section className="card motor-test">
        <h2>{two ? "M1、M3 藍牙測試" : four ? "四馬達藍牙台架測試" : "M1 藍牙台架測試"}</h2>
        <p>{blackboard ? "心跳逾時測試預計約 85 ms 停止。" : two ? "每次地面直行最多 1.5 秒。" : "每次短轉最多 150 ms。"}測完請關閉馬達板 OUTPUT。</p>
        {two && fields && fields.two_ground_ready === undefined && <p>請燒錄支援 1.5 秒地面直行的韌體。</p>}
        {two && <label>測試面
          <select value={twoSurface} disabled={busy || uncertain} onChange={(event) => {
            setTwoSurface(event.currentTarget.value === "blackboard" ? "blackboard" : "floor");
            setConfirmed(null);
          }}>
            <option value="floor">地面</option>
            <option value="blackboard">黑板</option>
          </select>
        </label>}
        {four && <fieldset>
          <legend>測試方式</legend>
          <label>
            <select aria-label="測試方式" value={surface} disabled={busy || uncertain} onChange={(event) => {
              setSurface(event.currentTarget.value === "floor" ? "floor" : "suspended");
              setConfirmed(null);
            }}>
              <option value="suspended">履帶離地</option>
              <option value="floor">地面直行</option>
            </select>
          </label>
        </fieldset>}
        <label>
          <input type="checkbox" checked={confirmed === setup} disabled={!ready || busy || uncertain}
            onChange={(event) => setConfirmed(event.currentTarget.checked ? setup : null)} />
          {blackboard ? "防墜繩已固定並避開履帶、車身下方無人、線材有餘量、水泵已拔除"
            : two ? "M1、M3 已固定，底盤放平、前方淨空、線材有餘量、水泵已拔除"
            : floor ? "底盤已放在平坦地面、前方淨空、線材有餘量、水泵已拔除"
            : four ? "四顆馬達已固定、兩側履帶離地、水泵已拔除"
              : "只接 M1 且已固定，其他馬達與水泵已拔除"}
        </label>
        <div className="motor-test-buttons">
          {!blackboard && <button type="button" className="primary" disabled={!canRun}
            onClick={() => void runBench(false)}>{two ? "地面直行 1.5 秒" : floor ? "地面直行一次" : four ? "四馬達短轉一次" : "M1 短轉一次"}</button>}
          {two && <button type="button" disabled={!canRun}
            onClick={() => void runBench(false, true)}>測試心跳逾時</button>}
          {!floor && <button type="button" disabled={!canRun || !jogPassed}
            onClick={() => void runBench(true)}>測試斷線停機</button>}
        </div>
        {floor && !blackboard && <p>將車身對準地面直線，短轉停止後比對車頭是否偏向左或右。</p>}
        {!floor && !jogPassed && <p>{four ? "先確認履帶方向與四路編碼器回報，再測斷線停機。" : "先完成 M1 短轉與編碼器回讀，再測斷線停機。"}</p>}
        <div role="status">{message}</div>
      </section>}
      <div id="usb-controls"><UsbPeripherals /></div>
    </main>
  );
}
