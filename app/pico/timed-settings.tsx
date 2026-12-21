"use client";

// ToF＋時間模式的行駛設定面板（韌體 CLEANER_TIMED_MODE）。
// 不使用編碼器與 IMU：直行以設定出力前進，前方 GP13 ToF ≤ 200 mm 時停車；
// 右轉 90°、左轉 180° 以固定時間控制，時間在此實測後寫入 Pico。
// 設定保存在瀏覽器 localStorage；Pico 重開機後數值會清空，需再按一次「寫入 Pico」。
import { useEffect, useState } from "react";
import { operations, stopReasons, type Calibration, type Operation } from "./auto-ble-client";

type Settings = { duty: number; turn90Ms: number; turn180Ms: number; unlimited: boolean; segmentS: number };
const defaults: Settings = { duty: 100, turn90Ms: 1000, turn180Ms: 2000, unlimited: true, segmentS: 2 };
const storageKey = "cleaner-timed-settings";

// 轉彎時間以 20 ms 為單位，範圍 20～5100 ms。
const turnUnits = (ms: number) => Math.min(255, Math.max(1, Math.round(ms / 20)));

type Props = {
  data: Calibration; canAct: boolean;
  issue: (op: Operation, argument?: number) => Promise<void>; onStop: () => void;
};

export default function TimedSettings({ data, canAct, issue, onStop }: Props) {
  const [s, setS] = useState<Settings>(defaults);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) setS({ ...defaults, ...JSON.parse(saved) });
    } catch { /* 使用預設值 */ }
  }, []);
  const update = (patch: Partial<Settings>) => {
    const next = { ...s, ...patch };
    setS(next);
    localStorage.setItem(storageKey, JSON.stringify(next));
  };
  const busy = !canAct || data.driving;

  async function writeAll() {
    await issue(operations.setDuty, Math.min(100, Math.max(10, Math.round(s.duty))));
    await issue(operations.setTurn90, turnUnits(s.turn90Ms));
    await issue(operations.setTurn180, turnUnits(s.turn180Ms));
    await issue(operations.setSegment, s.unlimited ? 0 : Math.min(255, Math.max(1, Math.round(s.segmentS * 10))));
  }

  async function testTurn(op: Operation, ms: number) {
    // 測試轉向使用 Pico 上的出力，先寫入目前出力。
    await issue(operations.setDuty, Math.min(100, Math.max(10, Math.round(s.duty))));
    await issue(op, turnUnits(ms));
  }

  const written = data.dutyPercent === Math.round(s.duty) && data.turn90Ms === turnUnits(s.turn90Ms) * 20 &&
    data.turn180Ms === turnUnits(s.turn180Ms) * 20 &&
    data.segmentMs === (s.unlimited ? 0 : Math.min(255, Math.max(1, Math.round(s.segmentS * 10))) * 100);

  return <div>
    <h3>行駛設定（ToF＋時間模式）</h3>
    <p>直行時以設定出力前進，前方 GP13 ≤ 200 mm 就停車 → 右轉 90° → 仍太近則左轉 180° → 仍太近則停車等「繼續」。</p>
    <dl className="sensor-grid">
      <div><dt>Pico 目前出力</dt><dd>{data.dutyPercent ? `${data.dutyPercent}%` : "未設定"}</dd></div>
      <div><dt>Pico 右轉 90°</dt><dd>{data.turn90Ms ? `${data.turn90Ms} ms` : "未設定"}</dd></div>
      <div><dt>Pico 左轉 180°</dt><dd>{data.turn180Ms ? `${data.turn180Ms} ms` : "未設定"}</dd></div>
      <div><dt>Pico 直行</dt><dd>{data.segmentMs ? `每段 ${data.segmentMs / 1000} 秒` : "不計段，直到按停止"}</dd></div>
    </dl>

    <div className="motor-test-buttons">
      <label>出力（%）
        <input type="number" min="10" max="100" step="5" value={s.duty} disabled={busy}
          onChange={(e) => update({ duty: Number(e.target.value) })} />
      </label>
      <label>右轉 90° 時間（ms）
        <input type="number" min="20" max="5100" step="20" value={s.turn90Ms} disabled={busy}
          onChange={(e) => update({ turn90Ms: Number(e.target.value) })} />
      </label>
      <button type="button" disabled={busy} onClick={() => void testTurn(operations.calibTurnRight, s.turn90Ms)}>測試右轉</button>
      <label>左轉 180° 時間（ms）
        <input type="number" min="20" max="5100" step="20" value={s.turn180Ms} disabled={busy}
          onChange={(e) => update({ turn180Ms: Number(e.target.value) })} />
      </label>
      <button type="button" disabled={busy} onClick={() => void testTurn(operations.calibTurnLeft, s.turn180Ms)}>測試左轉</button>
      <button type="button" className="emergency" onClick={onStop}>停止</button>
    </div>
    <p>調整方法：在地面按「測試右轉」，看車子實際轉了幾度。轉不夠就把時間加大，轉過頭就減小，直到剛好 90°。左轉 180° 也用同樣方式調整。</p>

    <div className="motor-test-buttons">
      <label><input type="checkbox" checked={s.unlimited} disabled={busy}
        onChange={(e) => update({ unlimited: e.currentTarget.checked })} /> 不計段（一直直行，按停止才結束）</label>
      {!s.unlimited && <label>每段直行秒數
        <input type="number" min="0.1" max="25.5" step="0.1" value={s.segmentS} disabled={busy}
          onChange={(e) => update({ segmentS: Number(e.target.value) })} />
      </label>}
      <button type="button" className="primary" disabled={busy} onClick={() => void writeAll()}>寫入 Pico</button>
    </div>
    <p role="status">{written ? "Pico 已使用上方設定。" : "上方設定尚未寫入 Pico。Pico 重開機後需要重新寫入。"}</p>
    <p role="status"><b>上次停止原因：</b>{stopReasons[data.stopReason] ?? `代碼 ${data.stopReason}`}</p>
    <p>電池：{data.batteryValid ? `${data.batteryMv} mV` : "ADC 讀值無效"}</p>
  </div>;
}
