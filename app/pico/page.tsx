"use client";
import Link from "next/link";

import { useEffect, useRef, useState } from "react";

const labels = {
  waiting: "等待 Pico 狀態",
  connected: "Pico 已連線",
  disconnected: "Pico 通訊中斷",
  stale: "Pico 狀態已過期",
  invalid: "Pico 狀態格式異常",
  unavailable: "狀態橋接器未連線",
};
type Connection = keyof typeof labels;
type Status = { state: Connection; fields: Record<string, string> | null };
const channels = ["M1", "M2", "M3", "M4"] as const;
type Channel = typeof channels[number];
type JogTarget = Channel | "forward";

function channelReady(status: Status, channel: JogTarget) {
  const fields = status.fields;
  return status.state === "connected" && fields?.state === "locked" &&
    fields[`${channel.toLowerCase()}_pwm_bench`] === "1" &&
    fields.stop_write_ack === "1" && fields.output_uncertain === "0";
}

const unconfirmed = "未能確認測試結果。請關閉電源供應器的 OUTPUT，先檢查接線與 Pico 狀態。";

export default function PicoStatus() {
  const [status, setStatus] = useState<Status>({ state: "waiting", fields: null });
  const [confirmed, setConfirmed] = useState<JogTarget | null>(null);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  useEffect(() => {
    let disposed = false;
    let timer: number;
    async function poll() {
      try {
        const response = await fetch("http://127.0.0.1:8766/pico/status", {
          cache: "no-store", signal: AbortSignal.timeout(2000),
        });
        if (!response.ok) throw new Error("Status bridge unavailable");
        const result = await response.json();
        if (!disposed) {
          const next: Status = Object.hasOwn(labels, result.state)
            ? { state: result.state, fields: result.fresh ? result.fields : null }
            : { state: "invalid", fields: null };
          setStatus(next);
          setConfirmed((channel) => channel && channelReady(next, channel) ? channel : null);
        }
      } catch {
        if (!disposed) {
          setStatus({ state: "unavailable", fields: null });
          setConfirmed(null);
        }
      } finally {
        if (!disposed) timer = window.setTimeout(poll, 1000);
      }
    }
    void poll();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, []);

  async function jog(channel: JogTarget) {
    if (confirmed !== channel || !channelReady(status, channel) || uncertain || inFlight.current) return;
    inFlight.current = true;
    setConfirmed(null);
    setPending(true);
    const label = channel === "forward" ? "四馬達前進方向" : channel;
    setMessage(`已送出 ${label} 測試請求，等待 Pico 回覆…`);
    const channelId = channel.toLowerCase();
    try {
      const response = await fetch(`http://127.0.0.1:8766/pico/${channelId}-jog`, {
        method: "POST", headers: { "X-Pico-Bench": channelId }, signal: AbortSignal.timeout(8000),
      });
      const { channel: replyChannel, result, sample, seen_mask } = await response.json();
      if (replyChannel !== channelId) throw new Error("Unexpected bench result channel");
      if (response.ok && channel === "forward" && result === "forward_stopped") {
        if (typeof seen_mask !== "string" || !/^(?:[0-9]|1[0-5])$/.test(seen_mask)) {
          throw new Error("Invalid encoder mask");
        }
        const mask = Number(seen_mask);
        const moved = channels.filter((_, index) => mask & (1 << index));
        const summary = moved.length ? `${moved.join("、")} 編碼器讀到變化` : "未讀到編碼器變化";
        setMessage(`Pico 已回報四馬達停止寫入。${summary}。請關閉 OUTPUT。`);
        if (moved.length !== channels.length) setUncertain(true);
      } else if (response.ok && channel !== "forward" && result === "encoder_seen") {
        setMessage(`Pico 已回報停止寫入，${channel} 編碼器讀到變化（最後取樣 ${sample}）。`);
      } else if (response.ok && result === "no_encoder_sample") {
        setMessage(`Pico 已回報停止寫入，本次未讀到 ${channel} 編碼器變化。請關閉 OUTPUT，再檢查 ${channel}。`);
        setUncertain(true);
      } else if (result === "not_ready" || result === "expired") {
        setMessage("未送出短轉指令。請確認 Pico 顯示鎖定，且已確認停止寫入。");
      } else if (response.status === 409 && result === "busy") {
        setMessage("已有一筆短轉測試處理中。");
      } else {
        throw new Error("Bench test outcome unconfirmed");
      }
    } catch {
      setUncertain(true);
      setMessage(unconfirmed);
    } finally {
      setPending(false);
      inFlight.current = false;
    }
  }

  const fields = status.fields;
  const anyReady = channels.some((channel) => channelReady(status, channel));
  const forwardReady = channelReady(status, "forward");
  const firmwareState = fields?.state === "locked" ? "鎖定" :
    fields?.state === "ready" ? "就緒" : "—";
  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <p className="product">水洗黑板清潔機器人</p>
          <h1>Pico 實機狀態</h1>
        </div>
        <nav className="pico-links" aria-label="Pico 操作台導覽">
          <a className="view-link" href="/pico/ble">藍牙狀態</a>
          <Link className="view-link" href="/">回到實機控制台</Link>
        </nav>
      </header>
      <section className="metrics" aria-label="Pico 診斷摘要">
        <div><h2>ROS 2 回報</h2><p className="metric" aria-live="polite">
          <span className={status.state === "connected" ? "dot" : "dot off"} />
          {labels[status.state]}</p></div>
        <div><h2>韌體狀態</h2><p className="metric">{firmwareState}</p></div>
        <div><h2>馬達設定</h2><p className="metric pico-profile">{fields?.profile ?? "—"}</p></div>
        <div><h2>停止寫入確認</h2><p className="metric">{fields ?
          (fields.stop_write_ack === "1" ? "已確認" : "未確認") : "—"}</p></div>
      </section>
      <section className="card motor-test">
        <h2>馬達台架測試</h2>
        <p>短轉約 150 ms。測試後關閉電源供應器的 OUTPUT。</p>
        {!anyReady && <p>等 Pico 連線、韌體鎖定且確認停止寫入後，才可測試。</p>}
        <fieldset disabled={pending || uncertain}>
          <legend>拔除其他馬達與水泵後，選擇已接好且固定的通道</legend>
          <div className="motor-test-options">
            {channels.map((channel) => <label key={channel}>
              <input type="radio" name="confirmed-motor" value={channel}
                checked={confirmed === channel} disabled={!channelReady(status, channel)}
                onChange={() => setConfirmed(channel)} />
              {channel}
            </label>)}
          </div>
        </fieldset>
        <div className="motor-test-buttons">
          {channels.map((channel) => <button key={channel} type="button" className="primary"
            disabled={confirmed !== channel || !channelReady(status, channel) || pending || uncertain}
            onClick={() => void jog(channel)}>{`${channel} 短轉一次`}</button>)}
        </div>
        <div className="forward-test">
          <h3>四馬達前進方向測試</h3>
          {fields?.forward_pwm_bench !== "1" && <p>等待已設定四路方向的測試韌體。</p>}
          <label>
            <input type="checkbox" checked={confirmed === "forward"}
              disabled={!forwardReady || pending || uncertain}
              onChange={(event) => setConfirmed(event.currentTarget.checked ? "forward" : null)} />
            四顆馬達已按通道接好，底盤架穩、履帶離地，水泵已拔除
          </label>
          <button type="button" className="primary" disabled={!forwardReady || confirmed !== "forward" || pending || uncertain}
            onClick={() => void jog("forward")}>四馬達短轉一次</button>
        </div>
        <div role="status">{message}</div>
      </section>
      <section className="card">
        <h2>Pico 狀態回報</h2>
        <p>{fields ? "以下是這筆 USB 診斷回覆的欄位。" : "收到有效狀態後，這裡會顯示韌體回報。"}</p>
        {fields && <pre className="pico-status">{Object.entries(fields)
          .map(([key, value]) => `${key}=${value}`).join("\n")}</pre>}
      </section>
    </main>
  );
}
