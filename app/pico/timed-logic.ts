// ToF＋時間 Z 字模式控制台的純邏輯（不依賴 React，可直接用 node --test 測試）。
// 數值與韌體 timed_cleaning_task.h、auto_main.cpp（CLEANER_TIMED_MODE）一致。

export const triggerMm = 250;       // 前方 ≤ 250 mm 視為到邊（TimedCleaningTask::trigger_mm，2026-12-21 由 200 改為 120，2026-12-25 改為 180，2026-12-28 改為 250）。
export const farMm = 0xffff;        // 通訊正常但超出量程，行駛判斷視為淨空。
export const maxLanes = 64;         // BleCleaningTask::max_segments。
export const batteryRange = { min: 8000, max: 17500 } as const;

export type Phase = "idle" | "straight" | "right" | "checkRight" | "left" | "checkLeft" |
  "blocked" | "complete" | "fault" | "shift" | "secondRight" | "secondLeft" | "checkSecond" |
  "around" | "checkAround" | "transit";
export type Tone = "neutral" | "active" | "warn" | "danger" | "ok";

export const phaseInfo: Record<Phase, { label: string; tone: Tone }> = {
  idle: { label: "待命", tone: "neutral" },
  straight: { label: "直行清洗", tone: "active" },
  right: { label: "到邊右轉 90°", tone: "active" },
  checkRight: { label: "停穩後檢查前方", tone: "active" },
  left: { label: "到邊左轉 90°", tone: "active" },
  checkLeft: { label: "停穩後檢查前方", tone: "active" },
  shift: { label: "換行前進", tone: "active" },
  secondRight: { label: "再右轉 90°", tone: "active" },
  secondLeft: { label: "再左轉 90°", tone: "active" },
  checkSecond: { label: "停穩後檢查前方", tone: "active" },
  around: { label: "掉頭 180°", tone: "active" },
  checkAround: { label: "停穩後檢查前方", tone: "active" },
  transit: { label: "回程到另一側（不噴水）", tone: "active" },
  blocked: { label: "前方受阻，等待繼續", tone: "warn" },
  complete: { label: "清洗完成", tone: "ok" },
  fault: { label: "任務中止", tone: "danger" },
};

// 流程圖節點：每個韌體階段對應哪一格。
export const flowSteps = [
  { key: "clean", label: "直行清洗", phases: ["straight"] },
  { key: "turn1", label: "到邊轉 90°", phases: ["right", "left", "checkRight", "checkLeft"] },
  { key: "shift", label: "換行 21 cm", phases: ["shift"] },
  { key: "turn2", label: "再轉 90°", phases: ["secondRight", "secondLeft", "checkSecond"] },
  { key: "transit", label: "掉頭清另一側", phases: ["around", "checkAround", "transit"] },
] as const satisfies readonly { key: string; label: string; phases: readonly Phase[] }[];

export function formatMm(mm: number) {
  if (mm === farMm) return "超出量程（淨空）";
  return mm ? `${mm} mm` : "尚無讀值";
}

// 前方是否淨空：null 代表沒有讀值。
export function frontClear(mm: number): boolean | null {
  if (!mm) return null;
  return mm === farMm || mm > triggerMm;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

// ---- 行駛設定 ----

export type DriveSettings = {
  duty: number;        // 出力 %，10～100。
  turn90Ms: number;    // 原地轉 90°（左右共用）。
  shiftMs: number;     // 換行前進時間。
  laneLimit: boolean;  // 每行直行時間上限（只清部分寬度時使用）。
  laneS: number;       // 每行秒數，0.1～25.5。
  lanes: number;       // 最多清洗行數，1～64（開始指令的參數）。
};
export const surfaces = { ground: "地面台架", board: "黑板實機" } as const;
export type Surface = keyof typeof surfaces;

export type Geometry = { boardW: number; boardH: number; robotL: number; robotW: number; shiftMm: number };
export type Heading = 0 | 90 | 180 | 270;  // 畫面座標：0 朝右、90 朝下、180 朝左、270 朝上。
export const headingLabels: Record<Heading, string> = { 0: "朝右 →", 90: "朝下 ↓", 180: "朝左 ←", 270: "朝上 ↑" };

export type SettingsStore = {
  surface: Surface; profiles: Record<Surface, DriveSettings>; geometry: Geometry; startHeading: Heading;
};

// 與韌體內建值相同：全速、轉 90° 1000 ms、換行 1000 ms、每行不限時。
export const defaultSettings: DriveSettings = {
  duty: 100, turn90Ms: 1000, shiftMs: 1000, laneLimit: false, laneS: 5, lanes: maxLanes,
};
// 機身 21 × 21 cm；換行距離預設一個車寬。
export const defaultGeometry: Geometry = { boardW: 3600, boardH: 1200, robotL: 210, robotW: 210, shiftMm: 210 };
export const defaultStore: SettingsStore = {
  surface: "ground", profiles: { ground: defaultSettings, board: defaultSettings },
  geometry: defaultGeometry, startHeading: 0,
};

// 指令參數（與 auto-ble-client signOperation 的範圍一致）。
export const dutyArg = (percent: number) => clamp(Math.round(finite(percent, 100)), 10, 100);
export const timeArg = (ms: number) => clamp(Math.round(finite(ms, 20) / 20), 1, 255);       // × 20 ms
export const laneArg = (s: DriveSettings) =>
  s.laneLimit ? clamp(Math.round(finite(s.laneS, 0.1) * 10), 1, 255) : 0;                     // × 100 ms
export const lanesArg = (s: DriveSettings) => clamp(Math.round(finite(s.lanes, maxLanes)), 1, maxLanes);

// Pico 寫入後實際持有的數值。
export function picoValues(s: DriveSettings) {
  return {
    dutyPercent: dutyArg(s.duty), turn90Ms: timeArg(s.turn90Ms) * 20,
    shiftMs: timeArg(s.shiftMs) * 20, segmentMs: laneArg(s) * 100,
  };
}
export type PicoValues = ReturnType<typeof picoValues>;

export function settingsDiff(s: DriveSettings, pico: PicoValues) {
  const want = picoValues(s);
  return (Object.keys(want) as (keyof PicoValues)[]).filter((key) => want[key] !== pico[key]);
}

// 依實測角度修正轉彎時間：轉 80° 卻要 90° → 時間 × 90 ÷ 80，取 20 ms 倍數。
export function correctedTurnMs(ms: number, targetDeg: number, actualDeg: number) {
  if (!Number.isFinite(actualDeg) || actualDeg <= 0 || !Number.isFinite(ms) || ms <= 0) return null;
  return timeArg((ms * targetDeg) / actualDeg) * 20;
}

// 依實測直行距離換算換行時間：測試前進 testMs 走了 measuredMm，換行要走 targetMm。
export function shiftMsFor(testMs: number, measuredMm: number, targetMm: number) {
  if (![testMs, measuredMm, targetMm].every((v) => Number.isFinite(v) && v > 0)) return null;
  return timeArg((testMs * targetMm) / measuredMm) * 20;
}

// 預估行數：行距為換行距離，第一行與最後一行各留一個車寬。
export function estimateLanes(g: Geometry) {
  if (g.shiftMm <= 0 || g.boardH <= g.robotW) return 1;
  return Math.max(1, Math.ceil((g.boardH - g.robotW) / g.shiftMm) + 1);
}

function readSettings(value: unknown): DriveSettings {
  const v = (typeof value === "object" && value ? value : {}) as Partial<Record<keyof DriveSettings, unknown>>;
  return {
    duty: dutyArg(finite(v.duty, defaultSettings.duty)),
    turn90Ms: timeArg(finite(v.turn90Ms, defaultSettings.turn90Ms)) * 20,
    shiftMs: timeArg(finite(v.shiftMs, defaultSettings.shiftMs)) * 20,
    laneLimit: typeof v.laneLimit === "boolean" ? v.laneLimit : defaultSettings.laneLimit,
    laneS: clamp(finite(v.laneS, defaultSettings.laneS), 0.1, 25.5),
    lanes: clamp(Math.round(finite(v.lanes, maxLanes)), 1, maxLanes),
  };
}

function readGeometry(value: unknown): Geometry {
  const v = (typeof value === "object" && value ? value : {}) as Partial<Record<keyof Geometry, unknown>>;
  const size = (x: unknown, fallback: number, min: number, max: number) =>
    clamp(Math.round(finite(x, fallback)), min, max);
  return {
    boardW: size(v.boardW, defaultGeometry.boardW, 300, 10000),
    boardH: size(v.boardH, defaultGeometry.boardH, 300, 10000),
    robotL: size(v.robotL, defaultGeometry.robotL, 50, 1000),
    robotW: size(v.robotW, defaultGeometry.robotW, 50, 1000),
    shiftMm: size(v.shiftMm, defaultGeometry.shiftMm, 20, 1000),
  };
}

const headings: Heading[] = [0, 90, 180, 270];

// 讀取 localStorage 內容；格式不符時回到預設值。
export function parseStore(raw: string | null | undefined): SettingsStore {
  if (!raw) return defaultStore;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") return defaultStore;
    return {
      surface: data.surface === "board" ? "board" : "ground",
      profiles: { ground: readSettings(data.profiles?.ground), board: readSettings(data.profiles?.board) },
      geometry: readGeometry(data.geometry),
      startHeading: headings.includes(data.startHeading) ? data.startHeading : 0,
    };
  } catch {
    return defaultStore;
  }
}

// ---- 任務步驟與啟動條件 ----

export type MissionInput = {
  zigzagFirmware: boolean; estop: boolean; active: boolean; busy: boolean; driving: boolean;
  calibrated: boolean; written: boolean; confirmed: boolean;
  prepared: boolean; origin: boolean; stopAck: boolean; frontMm: number;
};

// 不能執行「開始」的原因，依操作順序排列；空陣列代表可以開始。
export function startBlockers(m: MissionInput): string[] {
  const out: string[] = [];
  if (!m.zigzagFirmware) out.push("Pico 不是 ToF＋時間 Z 字模式韌體");
  if (m.estop) out.push("急停鎖定中，請先放開 GP14 急停並按「解除急停」");
  if (m.active) out.push("任務進行中");
  if (m.busy || m.driving) out.push("Pico 正在執行其他動作");
  if (!m.calibrated) out.push("Pico 尚未設定轉彎與換行時間");
  if (!m.written) out.push("畫面設定與 Pico 不一致，請按「寫入 Pico」");
  if (!m.confirmed) out.push("請勾選現場安全確認");
  if (!m.prepared) out.push("請按「準備」初始化 ToF");
  if (!m.origin) out.push("請按「鎖定起點」");
  if (!m.stopAck) out.push("馬達停止寫入尚未確認");
  // 前方貼著邊框可以開始（任務會先原地轉向）；只有完全沒有讀值時不能開始。
  if (m.prepared && frontClear(m.frontMm) === null) out.push("前方 ToF 沒有讀值");
  return out;
}

// 起點貼邊提示：前方太近時開始後會先原地轉向；左右太近時第一行沿邊框清。
// 21 × 21 cm 機身原地轉向時四角會多掃出約 43 mm，左右或後方小於這個距離時轉向可能擦到邊框。
export const swingMarginMm = 43;
export function startHints(tofMm: readonly number[], mask: number): string[] {
  const near = (i: number) => (mask & (1 << i)) && tofMm[i] && tofMm[i] !== farMm && tofMm[i] <= triggerMm;
  const tight = (i: number) => (mask & (1 << i)) && tofMm[i] && tofMm[i] !== farMm && tofMm[i] < swingMarginMm;
  const out: string[] = [];
  if (near(0)) out.push("車頭貼著邊框：開始後會先原地轉向淨空的方向（優先掉頭，其次轉向左右較寬的一側）再直行。");
  if (near(2) && near(3)) out.push("左右兩側都貼著邊框：通道寬度不足以換行，到邊後可能停車等待「繼續」。");
  else if (near(2) || near(3)) out.push(`${near(2) ? "左" : "右"}側貼著邊框：第一行會沿著邊框清，到邊時轉向另一側。`);
  const scrape = [1, 2, 3].filter(tight).map((i) => ["", "後", "左", "右"][i]);
  if (scrape.length) out.push(`${scrape.join("、")}方距離小於 ${swingMarginMm / 10} cm，原地轉向時機身四角可能擦到邊框。`);
  return out;
}

export type StepState = "done" | "current" | "todo";
export type MissionStep = { key: "settings" | "confirm" | "prepare" | "origin" | "start"; label: string; state: StepState };

export function missionSteps(m: MissionInput): MissionStep[] {
  const done = [m.written && m.calibrated, m.confirmed, m.prepared, m.origin, m.active];
  const labels = [
    ["settings", "寫入行駛設定"], ["confirm", "現場安全確認"], ["prepare", "準備感測器"],
    ["origin", "鎖定起點"], ["start", "開始清洗"],
  ] as const;
  const firstOpen = done.findIndex((d) => !d);
  return labels.map(([key, label], i) => ({
    key, label, state: done[i] ? "done" : i === firstOpen ? "current" : "todo",
  }));
}

export function resumeBlockers(m: { active: boolean; phase: Phase; estop: boolean; stopAck: boolean; frontMm: number }) {
  const out: string[] = [];
  if (!m.active || m.phase !== "blocked") return ["只有在「前方受阻，等待繼續」時才能繼續"];
  if (m.estop) out.push("急停鎖定中");
  if (!m.stopAck) out.push("馬達停止寫入尚未確認");
  const clear = frontClear(m.frontMm);
  if (clear === false) out.push(`前方只有 ${m.frontMm} mm，請先清除障礙（須大於 ${triggerMm} mm）`);
  if (clear === null) out.push("前方沒有讀值");
  return out;
}

// 水泵狀態（推算）：韌體不回報水泵輸出，依 TimedCleaningTask::spray() 由進入直行的時間推算。
export function sprayEstimate(phase: Phase, straightSinceMs: number | null, nowMs: number) {
  if (phase !== "straight" || straightSinceMs === null) return false;
  const elapsed = nowMs - straightSinceMs;
  return elapsed >= 1000 && (elapsed - 1000) % 4000 < 2000;
}

export function batteryState(valid: boolean, mv: number): { label: string; tone: Tone } {
  if (!valid) return { label: "ADC 讀值無效", tone: "warn" };
  if (mv < batteryRange.min) return { label: `${mv} mV（偏低或只接 USB）`, tone: "warn" };
  if (mv > batteryRange.max) return { label: `${mv} mV（超出範圍）`, tone: "warn" };
  return { label: `${(mv / 1000).toFixed(2)} V`, tone: "ok" };
}

export function formatDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// ---- 四向 ToF 定位 ----

// ToF 順序：前、後、左、右（與韌體 tof::addresses 相同）；相對車頭的順時針角度。
const sensorOffset = [0, 180, 270, 90] as const;
export const rotate = (h: Heading, deg: number) => ((((h + deg) % 360) + 360) % 360) as Heading;

export type Estimate = {
  x: number | null; y: number | null;
  xFrom: number | null; yFrom: number | null;  // 用了哪一顆 ToF（索引）。
  spanX: number | null; spanY: number | null;  // 兩側都有讀值時量到的黑板寬高，可用來核對輸入的尺寸。
};

// 由四向距離估算機身中心（mm，原點為黑板左上角）。只用通訊正常且在量程內的讀值。
export function estimatePosition(g: Geometry, heading: Heading, tofMm: readonly number[], mask: number): Estimate {
  type Hit = { value: number; mm: number; index: number; reach: number };
  const xs: Hit[] = [], ys: Hit[] = [];
  tofMm.forEach((mm, index) => {
    if (!(mask & (1 << index)) || !mm || mm === farMm) return;
    const half = index < 2 ? g.robotL / 2 : g.robotW / 2;
    const reach = mm + half;  // 機身中心到黑板邊緣。
    const world = rotate(heading, sensorOffset[index]);
    if (world === 0) xs.push({ value: g.boardW - reach, mm, index, reach });
    if (world === 180) xs.push({ value: reach, mm, index, reach });
    if (world === 90) ys.push({ value: g.boardH - reach, mm, index, reach });
    if (world === 270) ys.push({ value: reach, mm, index, reach });
  });
  const best = (hits: Hit[]) => hits.reduce<Hit | null>((a, b) => (!a || b.mm < a.mm ? b : a), null);
  const bx = best(xs), by = best(ys);
  const halfX = heading % 180 === 0 ? g.robotL / 2 : g.robotW / 2;
  const halfY = heading % 180 === 0 ? g.robotW / 2 : g.robotL / 2;
  return {
    x: bx ? clamp(bx.value, halfX, g.boardW - halfX) : null,
    y: by ? clamp(by.value, halfY, g.boardH - halfY) : null,
    xFrom: bx?.index ?? null, yFrom: by?.index ?? null,
    spanX: xs.length === 2 ? Math.round(xs[0].reach + xs[1].reach) : null,
    spanY: ys.length === 2 ? Math.round(ys[0].reach + ys[1].reach) : null,
  };
}

// ---- 位置紀錄與清潔覆蓋 ----

const turnDelta: Partial<Record<Phase, number>> = {
  right: 90, secondRight: 90, left: -90, secondLeft: -90, around: 180,
};
const turning: Phase[] = ["right", "left", "secondRight", "secondLeft", "around"];
export const cellMm = 30;

export type TrackSample = { phase: Phase; active: boolean; tofMm: readonly number[]; tofMask: number };
export type TrackSnapshot = {
  heading: Heading; x: number | null; y: number | null; fresh: boolean; estimate: Estimate | null;
  path: { x: number; y: number; cleaning: boolean }[]; coverage: number; sweep: 1 | 2; lanes: number;
  runs: { x: number; y: number; w: number; h: number }[];
};

// 依韌體階段變化推算車頭方向（每次轉彎視為剛好 90°／180°），再用四向 ToF 定位，
// 記錄走過的路徑與已噴水清洗的格子。轉彎中不更新位置。
export class BoardTracker {
  private g: Geometry;
  private heading: Heading = 0;
  private startHeading: Heading = 0;
  private phase: Phase = "idle";
  private active = false;
  private x: number | null = null;
  private y: number | null = null;
  private fresh = false;
  private estimate: Estimate | null = null;
  private path: TrackSnapshot["path"] = [];
  private cols = 0;
  private rows = 0;
  private cells = new Uint8Array(0);
  private covered = 0;
  private sweep: 1 | 2 = 1;
  private lanes = 0;

  constructor(g: Geometry, startHeading: Heading = 0) {
    this.g = g;
    this.setStart(startHeading);
    this.resize(g);
  }

  setGeometry(g: Geometry) {
    if (g.boardW !== this.g.boardW || g.boardH !== this.g.boardH) this.resize(g);
    this.g = g;
  }

  // 出發時的車頭方向（未行駛時可由操作者調整）。
  setStart(heading: Heading) {
    this.startHeading = heading;
    if (!this.active) this.heading = heading;
  }

  clear() {
    this.path = [];
    this.cells.fill(0);
    this.covered = 0;
    this.sweep = 1;
    this.lanes = 0;
  }

  private resize(g: Geometry) {
    this.cols = Math.ceil(g.boardW / cellMm);
    this.rows = Math.ceil(g.boardH / cellMm);
    this.cells = new Uint8Array(this.cols * this.rows);
    this.covered = 0;
    this.path = [];
  }

  private mark(x: number, y: number) {
    const halfX = (this.heading % 180 === 0 ? this.g.robotL : this.g.robotW) / 2;
    const halfY = (this.heading % 180 === 0 ? this.g.robotW : this.g.robotL) / 2;
    const c0 = Math.max(0, Math.floor((x - halfX) / cellMm)), c1 = Math.min(this.cols - 1, Math.floor((x + halfX) / cellMm));
    const r0 = Math.max(0, Math.floor((y - halfY) / cellMm)), r1 = Math.min(this.rows - 1, Math.floor((y + halfY) / cellMm));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const i = r * this.cols + c;
        if (!this.cells[i]) { this.cells[i] = 1; this.covered++; }
      }
    }
  }

  update(s: TrackSample): TrackSnapshot {
    this.consume(s);
    return this.snapshot();
  }

  // 批次重播時最後才計算顯示格，避免每 40 ms 複製整段路徑。
  consume(s: TrackSample) {
    if (s.active && !this.active) {
      this.heading = this.startHeading;  // 新任務從設定的出發方向開始推算。
      this.sweep = 1;
      this.lanes = 0;
    }
    if (s.phase !== this.phase) {
      const delta = turnDelta[s.phase];
      if (delta !== undefined) this.heading = rotate(this.heading, delta);
      if (s.phase === "transit") this.sweep = 2;
      if (this.phase === "straight" && s.phase !== "straight") this.lanes++;
    }
    this.phase = s.phase;
    this.active = s.active;
    if (!turning.includes(s.phase)) {
      const e = estimatePosition(this.g, this.heading, s.tofMm, s.tofMask);
      this.estimate = e;
      this.fresh = e.x !== null && e.y !== null;
      if (e.x !== null) this.x = e.x;
      if (e.y !== null) this.y = e.y;
      if (this.x !== null && this.y !== null) {
        const cleaning = s.active && s.phase === "straight";
        const last = this.path[this.path.length - 1];
        if (!last || Math.hypot(last.x - this.x, last.y - this.y) >= 20 || last.cleaning !== cleaning) {
          this.path.push({ x: this.x, y: this.y, cleaning });
          if (this.path.length > 4000) this.path.splice(0, this.path.length - 4000);
        }
        if (cleaning && this.fresh) this.mark(this.x, this.y);
      }
    } else {
      this.fresh = false;
    }
  }

  snapshot(): TrackSnapshot {
    return {
      heading: this.heading, x: this.x, y: this.y, fresh: this.fresh, estimate: this.estimate,
      path: this.path.slice(), coverage: this.cells.length ? this.covered / this.cells.length : 0,
      sweep: this.sweep, lanes: this.lanes, runs: this.coveredRuns(),
    };
  }

  // 已清洗區域：每一列相鄰的格子合併成一段（mm），供地圖繪製。
  coveredRuns() {
    const out: { x: number; y: number; w: number; h: number }[] = [];
    for (let r = 0; r < this.rows; r++) {
      let start = -1;
      for (let c = 0; c <= this.cols; c++) {
        const on = c < this.cols && this.cells[r * this.cols + c] === 1;
        if (on && start < 0) start = c;
        if (!on && start >= 0) {
          out.push({ x: start * cellMm, y: r * cellMm, w: (c - start) * cellMm, h: cellMm });
          start = -1;
        }
      }
    }
    return out;
  }
}
