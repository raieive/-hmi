"use client";

// 行駛設定（Z 字模式）與黑板／機身尺寸。
// 轉 90° 與換行都靠時間控制：先在現場測試，再用實際角度或距離自動換算時間，最後寫入 Pico。
import { useState } from "react";
import { operations, type Calibration, type Operation } from "./auto-ble-client";
import {
  correctedTurnMs, dutyArg, estimateLanes, laneArg, headingLabels, maxLanes, picoValues, settingsDiff, shiftMsFor,
  surfaces, timeArg, type DriveSettings, type Geometry, type Heading, type SettingsStore, type Surface,
  type TrackSnapshot,
} from "./timed-logic";

type Issue = (op: Operation, argument?: number, label?: string) => Promise<boolean>;
type Save = (update: (s: SettingsStore) => SettingsStore) => void;

const diffLabels = { dutyPercent: "出力", turn90Ms: "轉 90°", shiftMs: "換行", segmentMs: "每行上限" } as const;

function NumberField({ label, value, unit, min, max, step, disabled, onChange }: {
  label: string; value: number; unit: string; min: number; max: number; step: number; disabled?: boolean;
  onChange: (value: number) => void;
}) {
  // 輸入中保留草稿字串，離開欄位或按 Enter 才寫回（避免清空重打時立刻被夾到最小值）。
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
    setDraft(null);
  };
  return <label className="zz-field">
    <span>{label}</span>
    <span className="zz-input">
      <input type="number" value={draft ?? String(value)} min={min} max={max} step={step} disabled={disabled}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
      <span>{unit}</span>
    </span>
  </label>;
}

function TextNumber({ label, value, unit, placeholder, onChange }: {
  label: string; value: string; unit: string; placeholder: string; onChange: (value: string) => void;
}) {
  return <label className="zz-field">
    <span>{label}</span>
    <span className="zz-input">
      <input type="number" inputMode="decimal" value={value} placeholder={placeholder} min={0}
        onChange={(e) => onChange(e.target.value)} />
      <span>{unit}</span>
    </span>
  </label>;
}

export function DriveSettingsPanel({ store, save, calibration, canAct, issue }: {
  store: SettingsStore; save: Save; calibration?: Calibration | null; canAct: boolean; issue: Issue;
}) {
  const s = store.profiles[store.surface];
  const [rightDeg, setRightDeg] = useState("");
  const [leftDeg, setLeftDeg] = useState("");
  const [testS, setTestS] = useState("2");
  const [measured, setMeasured] = useState("");
  const update = (patch: Partial<DriveSettings>) => save((st) => ({
    ...st, profiles: { ...st.profiles, [st.surface]: { ...st.profiles[st.surface], ...patch } },
  }));
  const pico = calibration?.zigzag ? {
    dutyPercent: calibration.dutyPercent, turn90Ms: calibration.turn90Ms,
    shiftMs: calibration.shiftMs, segmentMs: calibration.segmentMs,
  } : null;
  const diff = pico ? settingsDiff(s, pico) : [];
  const want = picoValues(s);
  const disabled = !canAct || !!calibration?.driving;

  async function writeAll() {
    if (!await issue(operations.setDuty, dutyArg(s.duty), "寫入出力")) return;
    if (!await issue(operations.setTurn90, timeArg(s.turn90Ms), "寫入轉 90° 時間")) return;
    if (!await issue(operations.setTurn180, timeArg(s.shiftMs), "寫入換行時間")) return;
    await issue(operations.setSegment, laneArg(s), "寫入每行上限");
  }
  async function testTurn(op: Operation, label: string) {
    if (await issue(operations.setDuty, dutyArg(s.duty), "寫入出力")) await issue(op, timeArg(s.turn90Ms), label);
  }
  async function testDrive() {
    if (await issue(operations.setDuty, dutyArg(s.duty), "寫入出力")) {
      await issue(operations.calibDrive, Number(testS) * 10, `測試直行 ${testS} 秒`);
    }
  }
  const fixRight = correctedTurnMs(s.turn90Ms, 90, Number(rightDeg));
  const fixLeft = correctedTurnMs(s.turn90Ms, 90, Number(leftDeg));
  const fixShift = shiftMsFor(Number(testS) * 1000, Number(measured), store.geometry.shiftMm);
  const speed = Number(measured) > 0 ? Math.round(Number(measured) / Number(testS)) : null;

  return <section className="card zz-card" aria-labelledby="zz-drive-title">
    <div className="zz-card-head">
      <h2 id="zz-drive-title">行駛設定</h2>
      <div className="zz-segmented" role="radiogroup" aria-label="設定組">
        {(Object.keys(surfaces) as Surface[]).map((key) => <button key={key} type="button" role="radio"
          aria-checked={store.surface === key} onClick={() => save((st) => ({ ...st, surface: key }))}>
          {surfaces[key]}</button>)}
      </div>
    </div>
    <p className="zz-note">轉彎與換行時間會隨出力、電池電壓和表面摩擦改變；地面與黑板各存一組，上黑板前請在黑板上重測。</p>

    <NumberField label="出力" unit="%" value={s.duty} min={10} max={100} step={5} disabled={disabled}
      onChange={(duty) => update({ duty })} />

    <fieldset className="zz-group" disabled={disabled}>
      <legend>轉 90°（左右共用）</legend>
      <NumberField label="轉彎時間" unit="ms" value={s.turn90Ms} min={20} max={5100} step={20}
        onChange={(turn90Ms) => update({ turn90Ms })} />
      <div className="zz-row">
        <button type="button" onClick={() => void testTurn(operations.calibTurnRight, "測試右轉 90°")}>測試右轉</button>
        <button type="button" onClick={() => void testTurn(operations.calibTurnLeft, "測試左轉 90°")}>測試左轉</button>
      </div>
      <div className="zz-row">
        <TextNumber label="右轉實際轉了" unit="°" value={rightDeg} placeholder="90"
          onChange={setRightDeg} />
        <button type="button" disabled={!fixRight} onClick={() => fixRight && update({ turn90Ms: fixRight })}>
          {fixRight ? `改為 ${fixRight} ms` : "換算"}</button>
      </div>
      <div className="zz-row">
        <TextNumber label="左轉實際轉了" unit="°" value={leftDeg} placeholder="90"
          onChange={setLeftDeg} />
        <button type="button" disabled={!fixLeft} onClick={() => fixLeft && update({ turn90Ms: fixLeft })}>
          {fixLeft ? `改為 ${fixLeft} ms` : "換算"}</button>
      </div>
      {fixRight && fixLeft && Math.abs(fixRight - fixLeft) > 100 &&
        <p className="zz-note warn">左右換算相差 {Math.abs(fixRight - fixLeft)} ms，左右轉共用同一個時間，請取中間值或檢查履帶張力。</p>}
    </fieldset>

    <fieldset className="zz-group" disabled={disabled}>
      <legend>換行前進（目標 {store.geometry.shiftMm / 10} cm）</legend>
      <NumberField label="換行時間" unit="ms" value={s.shiftMs} min={20} max={5100} step={20}
        onChange={(shiftMs) => update({ shiftMs })} />
      <div className="zz-row">
        <label className="zz-field"><span>測試直行</span>
          <select value={testS} onChange={(e) => setTestS(e.target.value)}>
            <option value="1">1 秒</option><option value="2">2 秒</option><option value="3">3 秒</option>
          </select>
        </label>
        <button type="button" onClick={() => void testDrive()}>測試直行</button>
      </div>
      <div className="zz-row">
        <TextNumber label="尺量走了" unit="mm" value={measured} placeholder="例如 300"
          onChange={setMeasured} />
        <button type="button" disabled={!fixShift} onClick={() => fixShift && update({ shiftMs: fixShift })}>
          {fixShift ? `改為 ${fixShift} ms` : "換算"}</button>
      </div>
      {speed && <p className="zz-note">實測速度約 {speed} mm/s（出力 {s.duty}%）。</p>}
    </fieldset>

    <fieldset className="zz-group" disabled={disabled}>
      <legend>任務範圍</legend>
      <label className="zz-check"><input type="checkbox" checked={s.laneLimit}
        onChange={(e) => update({ laneLimit: e.currentTarget.checked })} /> 每行限時（只清部分寬度）</label>
      {s.laneLimit && <NumberField label="每行秒數" unit="秒" value={s.laneS} min={0.1} max={25.5} step={0.1}
        onChange={(laneS) => update({ laneS })} />}
      <NumberField label="最多行數" unit="行" value={s.lanes} min={1} max={maxLanes} step={1}
        onChange={(lanes) => update({ lanes })} />
      <p className="zz-note">依黑板尺寸預估約 {estimateLanes(store.geometry)} 行；設 {maxLanes} 行代表清到兩側邊緣為止。</p>
    </fieldset>

    <div className="zz-row zz-write">
      <button type="button" className="primary" disabled={disabled || !pico} onClick={() => void writeAll()}>寫入 Pico</button>
      <span role="status" className={diff.length ? "zz-chip warn" : pico ? "zz-chip ok" : "zz-chip"}>
        {!pico ? "等待 Pico 設定" : diff.length ? `未寫入：${diff.map((k) => diffLabels[k]).join("、")}` : "Pico 已使用這組設定"}
      </span>
    </div>
    {pico && <dl className="zz-compare">
      {(Object.keys(diffLabels) as (keyof typeof diffLabels)[]).map((k) => <div key={k} className={diff.includes(k) ? "diff" : ""}>
        <dt>{diffLabels[k]}</dt>
        <dd>Pico {k === "dutyPercent" ? `${pico[k]}%` : k === "segmentMs" && !pico[k] ? "不限" : `${pico[k]} ms`}
          {diff.includes(k) && <> → {k === "dutyPercent" ? `${want[k]}%` : k === "segmentMs" && !want[k] ? "不限" : `${want[k]} ms`}</>}</dd>
      </div>)}
    </dl>}
  </section>;
}

export function GeometryPanel({ store, save, track, locked }: {
  store: SettingsStore; save: Save; track?: TrackSnapshot; locked: boolean;
}) {
  const g = store.geometry;
  const set = (patch: Partial<Geometry>) => save((st) => ({ ...st, geometry: { ...st.geometry, ...patch } }));
  const cm = (mm: number) => Math.round(mm) / 10;
  const span = track?.estimate;
  return <section className="card zz-card" aria-labelledby="zz-geo-title">
    <h2 id="zz-geo-title">黑板與機身</h2>
    <fieldset className="zz-grid2 zz-group" disabled={locked}>
      <NumberField label="黑板寬" unit="cm" value={cm(g.boardW)} min={30} max={1000} step={1}
        onChange={(v) => set({ boardW: v * 10 })} />
      <NumberField label="黑板高" unit="cm" value={cm(g.boardH)} min={30} max={1000} step={1}
        onChange={(v) => set({ boardH: v * 10 })} />
      <NumberField label="機身長" unit="cm" value={cm(g.robotL)} min={5} max={100} step={0.5}
        onChange={(v) => set({ robotL: v * 10 })} />
      <NumberField label="機身寬" unit="cm" value={cm(g.robotW)} min={5} max={100} step={0.5}
        onChange={(v) => set({ robotW: v * 10 })} />
      <NumberField label="換行距離" unit="cm" value={cm(g.shiftMm)} min={2} max={100} step={0.5}
        onChange={(v) => set({ shiftMm: v * 10 })} />
      <label className="zz-field"><span>出發車頭方向</span>
        <select value={store.startHeading} disabled={locked}
          onChange={(e) => save((st) => ({ ...st, startHeading: Number(e.target.value) as Heading }))}>
          {([0, 90, 180, 270] as Heading[]).map((h) => <option key={h} value={h}>{headingLabels[h]}</option>)}
        </select>
      </label>
    </fieldset>
    <p className="zz-note">車頭方向用於把四向 ToF 對應到黑板的上下左右；行駛中依每次轉彎推算，假設每次剛好轉 90°。</p>
    {span && (span.spanX || span.spanY) && <p className="zz-note">
      ToF 實測：{span.spanX ? `寬約 ${cm(span.spanX)} cm` : ""}{span.spanX && span.spanY ? "、" : ""}
      {span.spanY ? `高約 ${cm(span.spanY)} cm` : ""}（可用來核對上方尺寸）</p>}
  </section>;
}
