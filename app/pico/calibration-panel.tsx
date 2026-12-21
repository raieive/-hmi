"use client";

// 藍牙校正量測面板：以 BLE 唯讀特徵 08 取得編碼器、IMU 與電池數值，
// 協助填寫 clean_setup 第 6～9、13～14 欄。唯一的控制是「動力前進」：固定 20% 出力、最長 3 秒，
// 需金鑰簽章，韌體在急停、斷線、逾時或停止時送零。
import { useState } from "react";
import { countDelta, countsPerMeter, type Calibration } from "./auto-ble-client";

const axisNames = ["X", "Y", "Z"] as const;

type Props = {
  data?: Calibration; supported: boolean; canDrive: boolean;
  onDrive: (tenths: number) => void; onStop: () => void;
};

export default function CalibrationPanel({ data, supported, canDrive, onDrive, onStop }: Props) {
  const [base, setBase] = useState<{ left: number; right: number }>();
  const [distance, setDistance] = useState("");
  const [seconds, setSeconds] = useState("2");

  if (!supported) {
    return <div><h3>校正量測</h3><p>目前韌體沒有校正量測功能，請燒錄 pico_ble_calibration_locked_20261216.uf2。</p></div>;
  }
  if (!data) return <div><h3>校正量測</h3><p>讀取中…</p></div>;

  const mm = Number(distance);
  const leftDelta = base && data.countsValid ? countDelta(data.left, base.left) : 0;
  const rightDelta = base && data.countsValid ? countDelta(data.right, base.right) : 0;
  const leftPerM = base ? countsPerMeter(leftDelta, mm) : null;
  const rightPerM = base ? countsPerMeter(rightDelta, mm) : null;
  // 角速度絕對值最大的軸，用來判讀板面法線軸（左轉時觀察）。
  const strongest = data.gyroDps.reduce((best, v, i, all) => (Math.abs(v) > Math.abs(all[best]) ? i : best), 0);
  const strongValue = data.gyroDps[strongest];

  return <div>
    <h3>校正量測（藍牙，唯讀）</h3>

    <h4>① 左右履帶每公尺計數（第 6、7 欄）</h4>
    {!data.countsValid ? <p role="alert">讀不到馬達板編碼器，請確認馬達板已供電。</p> : <>
      <dl className="sensor-grid">
        <div><dt>左 M1 累計</dt><dd>{data.left}</dd></div>
        <div><dt>右 M3 累計</dt><dd>{data.right}</dd></div>
        <div><dt>左 M1 差值</dt><dd>{base ? leftDelta : "—"}</dd></div>
        <div><dt>右 M3 差值</dt><dd>{base ? rightDelta : "—"}</dd></div>
      </dl>
      <p>做法：車子放在地面、前方淨空至少 1 m，車尾對準起始線。按「設為起點」→「動力前進」，
        停下後用尺量車尾移動的距離（mm）並填入。重複 3 次取平均。</p>
      <div className="motor-test-buttons">
        <button type="button" disabled={data.driving} onClick={() => setBase({ left: data.left, right: data.right })}>設為起點（歸零差值）</button>
        <label>前進時間
          <select value={seconds} onChange={(e) => setSeconds(e.target.value)} disabled={data.driving}>
            <option value="1">1 秒</option><option value="2">2 秒</option><option value="3">3 秒</option>
          </select>
        </label>
        <button type="button" className="primary" disabled={!canDrive || !base || data.driving}
          onClick={() => onDrive(Number(seconds) * 10)}>動力前進（固定 20% 出力）</button>
        <button type="button" className="emergency" onClick={onStop}>停止</button>
        <label>尺量距離（mm）
          <input type="number" min="1" step="1" value={distance} onChange={(e) => setDistance(e.target.value)} />
        </label>
      </div>
      {data.driving && <p role="status">前進中…</p>}
      {base && <p role="status">左 counts/m = <b>{leftPerM ?? "—"}</b>，右 counts/m = <b>{rightPerM ?? "—"}</b>
        {leftPerM !== null && rightPerM !== null && (Math.abs(leftPerM) < 100 || Math.abs(rightPerM) < 100) &&
          "（絕對值小於 100 會被韌體拒絕，請推遠一點或確認編碼器有計數）"}</p>}
    </>}

    <h4>② IMU 法線軸與左轉正負號（第 8、9 欄）</h4>
    {!data.imuValid ? <p role="alert">讀不到 MPU-6050，請確認 GP4／GP5 接線與 AD0 接地。</p> : <>
      <dl className="sensor-grid">
        {axisNames.map((name, i) => <div key={name}>
          <dt>{name} 軸（填 {i}）</dt>
          <dd>{data.gyroDps[i].toFixed(1)} °/s・{data.accelG[i].toFixed(2)} g</dd>
        </div>)}
      </dl>
      <p>做法：車子貼在黑板上，慢慢<b>向左轉</b>，看哪一軸的 °/s 變化最大。</p>
      {Math.abs(strongValue) >= 10 && <p role="status">目前變化最大：<b>{axisNames[strongest]} 軸</b>，
        第 8 欄填 <b>{strongest}</b>；若此刻正在左轉，第 9 欄填 <b>{strongValue > 0 ? 1 : -1}</b>。</p>}
    </>}

    <h4>③ 電池電壓（第 13、14 欄參考）</h4>
    <p>{data.batteryValid ? `${data.batteryMv} mV（請與三用電表核對）` : "ADC 讀值無效，請確認 GP26 分壓接線。"}</p>
  </div>;
}
