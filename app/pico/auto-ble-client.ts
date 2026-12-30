const serviceId = "371cef90-5eb8-476b-b3f3-0e52e54deaa0";
const characteristic = (n: number) => `371cef90-5eb8-476b-b3f3-0e52e54dea0${n}`;

export const operations = {
  prepare: 1, lockOrigin: 2, startSegments: 9, resume: 10, diagnoseFront: 11, setTofMask: 12,
  heartbeat: 5, stop: 6, estop: 7, reset: 8, calibDrive: 13,
  // ToF＋時間模式（韌體 CLEANER_TIMED_MODE）專用：
  setSegment: 14, setTurn90: 15, setTurn180: 16, setDuty: 17, calibTurnRight: 18, calibTurnLeft: 19,
  calibReverse: 20,  // 後退 × 100 ms（1～30），鍵盤遙控用。
  setSpray: 21,      // 噴水總開關：0 = 關、1 = 開；運轉中也可切換。Pico 開機預設關。
} as const;
// 校正前進時間上限：30 × 100 ms = 3 秒（與韌體一致）。
export const maxCalibDriveTenths = 30;
export const maxSegments = 64;
export const tofDirections = ["前方（GP13）", "後方（GP10）", "左側（GP11）", "右側（GP12）"] as const;
export const allTof = (1 << tofDirections.length) - 1;
// 9～15 為 ToF＋時間 Z 字模式新增（韌體 BleCleaningPhase 只在最後追加）。
const phases = ["idle", "straight", "right", "checkRight", "left", "checkLeft",
  "blocked", "complete", "fault", "shift", "secondRight", "secondLeft", "checkSecond",
  "around", "checkAround", "transit"] as const;
const diagnostics = ["idle", "ok", "address", "initialization", "timeout", "invalid",
  "bus", "interrupt"] as const;
const addressDetails = ["unknown", "defaultActive", "assignedActive", "shutdownLow",
  "noIdReply", "unexpectedId", "addressWrite", "addressReadback", "finalReadback"] as const;

export type Operation = typeof operations[keyof typeof operations];

type GattCharacteristic = {
  readValue(): Promise<DataView>;
  writeValueWithResponse(value: Uint8Array<ArrayBuffer>): Promise<void>;
};
type GattService = { getCharacteristic(uuid: string): Promise<GattCharacteristic> };
type GattServer = {
  connected: boolean;
  connect(): Promise<GattServer>;
  getPrimaryService(uuid: string): Promise<GattService>;
  disconnect(): void;
};
export type BleDevice = EventTarget & { id: string; gatt?: GattServer; name?: string };
type BleNavigator = Navigator & {
  bluetooth?: {
    getDevices?(): Promise<BleDevice[]>;
    requestDevice(options: { filters: { services: string[] }[] }): Promise<BleDevice>;
  };
};

export function decodeStatus(value: DataView) {
  const legacy = value.byteLength === 6 && value.getUint8(0) === 1;
  const tofControlsSupported = value.byteLength === 21 && value.getUint8(0) === 4;
  const diagnosticSupported = tofControlsSupported || (value.byteLength === 11 && value.getUint8(0) === 3);
  const current = diagnosticSupported || (value.byteLength === 9 && value.getUint8(0) === 2);
  if (!legacy && !current) throw new Error("不支援的 Pico BLE 回覆");
  const phase = current ? phases[value.getUint8(6)] : "idle";
  const diagnostic = diagnosticSupported ? diagnostics[value.getUint8(9)] : "idle";
  const diagnosticStatus = diagnosticSupported ? value.getUint8(10) : 0;
  if (!phase || !diagnostic) throw new Error("未知的 Pico 狀態");
  const flags = value.getUint8(1);
  return {
    prepared: Boolean(flags & 1), active: Boolean(flags & 2), stopAck: Boolean(flags & 4),
    estop: Boolean(flags & 8), origin: Boolean(flags & 16), water: Boolean(flags & 32),
    busy: Boolean(flags & 64), segments: value.getUint8(2), plannedSegments: value.getUint8(3),
    sequence: value.getUint8(4), accepted: value.getUint8(5) === 1,
    legacy, calibrated: current && Boolean(flags & 128), phase,
    frontMm: current ? value.getUint16(7, true) : 0,
    diagnosticSupported, diagnostic, diagnosticStatus,
    addressDetail: diagnostic === "address" ? addressDetails[diagnosticStatus] ?? "unknown" : "unknown",
    tofControlsSupported, tofMask: tofControlsSupported ? value.getUint8(19) : 0,
    tofErrorIndex: tofControlsSupported ? value.getUint8(20) : 0,
    tofMm: tofControlsSupported ? tofDirections.map((_, index) => value.getUint16(11 + 2 * index, true)) : [],
  };
}

// 校正量測特徵 08（唯讀，小端序），欄位定義見韌體 update_calibration()。
// v1 為 25 位元組；v2 為 32 位元組，加上 ToF＋時間模式的出力與轉彎時間。
export function decodeCalibration(value: DataView) {
  // v2 長度 32；加上停止原因後為 33。
  // [25] 模式：1 = 舊版 ToF＋時間（[30..31] 為左轉 180°），2 = Z 字（[30..31] 為換行前進時間）。
  const v2 = (value.byteLength === 32 || value.byteLength === 33) && value.getUint8(0) === 2;
  const mode = v2 ? value.getUint8(25) : 0;
  if (!v2 && (value.byteLength !== 25 || value.getUint8(0) !== 1)) throw new Error("不支援的校正量測回覆");
  const flags = value.getUint8(1);
  const axis = (offset: number, scale: number) =>
    [0, 1, 2].map((i) => value.getInt16(offset + 2 * i, true) / scale);
  return {
    countsValid: Boolean(flags & 1), imuValid: Boolean(flags & 2), batteryValid: Boolean(flags & 4),
    driving: Boolean(flags & 8),
    // Z 字韌體 2026-12-30 起：bit4 噴水總開關、bit5 水泵（GP17）此刻輸出中。
    sprayEnabled: Boolean(flags & 16), pumpOn: Boolean(flags & 32),
    // 編碼器為 32 位元累計值，以有號整數呈現，相減時用 countDelta() 處理回繞。
    left: value.getInt32(2, true), right: value.getInt32(6, true),
    gyroDps: axis(10, 100), accelG: axis(16, 1000),
    batteryMv: value.getUint16(22, true), sequence: value.getUint8(24),
    timed: mode === 1 || mode === 2,
    zigzag: mode === 2,
    shiftMs: mode === 2 ? value.getUint16(30, true) : 0,
    dutyPercent: v2 ? value.getUint8(26) : 0,
    segmentMs: v2 ? value.getUint8(27) * 100 : 0,
    turn90Ms: v2 ? value.getUint16(28, true) : 0,
    turn180Ms: v2 ? value.getUint16(30, true) : 0,
    stopReason: value.byteLength === 33 ? value.getUint8(32) : 0,
  };
}
export type Calibration = ReturnType<typeof decodeCalibration>;

// 韌體 stop_code() 對應的停止原因。
export const stopReasons: Record<number, string> = {
  0: "尚無紀錄", 1: "使用者按停止", 2: "急停（網頁或 GP14）", 3: "藍牙斷線或心跳逾時",
  4: "前方 ToF 讀不到（已自動恢復 3 次仍失敗）", 5: "馬達板寫入失敗（I²C1）", 6: "停止寫入未確認",
  7: "其他安全聯鎖", 8: "完成指定段數", 9: "前方 ToF 自動恢復失敗",
};

// 32 位元回繞相減，回傳有號差值。
export function countDelta(now: number, base: number) {
  return (now - base) | 0;
}

// 每公尺有號計數 = 計數差 × 1000 ÷ 實測距離（mm），四捨五入成 clean_setup 需要的整數。
export function countsPerMeter(delta: number, distanceMm: number) {
  if (!Number.isFinite(distanceMm) || distanceMm <= 0) return null;
  return Math.round((delta * 1000) / distanceMm);
}

export async function signOperation(nonce: DataView, key: CryptoKey, op: Operation, argument = 1) {
  if (nonce.byteLength !== 16) throw new Error("BLE challenge unavailable");
  const valid = op === operations.startSegments ?
    Number.isInteger(argument) && argument >= 1 && argument <= maxSegments :
    op === operations.setTofMask ? Number.isInteger(argument) && argument >= 0 && argument <= allTof :
    op === operations.calibDrive || op === operations.calibReverse ?
      Number.isInteger(argument) && argument >= 1 && argument <= maxCalibDriveTenths :
    op === operations.setSegment ? Number.isInteger(argument) && argument >= 0 && argument <= 255 :
    op === operations.setDuty ? Number.isInteger(argument) && argument >= 10 && argument <= 100 :
    op === operations.setSpray ? argument === 0 || argument === 1 :
    op === operations.setTurn90 || op === operations.setTurn180 ||
      op === operations.calibTurnRight || op === operations.calibTurnLeft ?
      Number.isInteger(argument) && argument >= 1 && argument <= 255 :
    argument === 1;
  if (!valid) throw new Error("無效的 BLE 指令參數");
  const message = new Uint8Array(18);
  message.set(new Uint8Array(nonce.buffer, nonce.byteOffset, nonce.byteLength));
  message.set([op, argument], 16);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const frame = new Uint8Array(18);
  frame.set([op, argument]);
  frame.set(signature.subarray(0, 16), 2);
  return frame;
}

function bluetoothApi() {
  const localHost = ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  const bluetooth = (navigator as BleNavigator).bluetooth;
  if (!localHost || !bluetooth || !window.isSecureContext || window.top !== window.self) throw new Error("請在本機 Chrome 開啟實機控制台");
  return bluetooth;
}

// 只搜尋曾在這個來源驗證的裝置，不自動選取其他 Pico。
export async function rememberedCleaner(id: string) {
  const devices = await bluetoothApi().getDevices?.();
  return devices?.find((device) => device.id === id);
}

// 選擇裝置需要使用者點擊；之後同一個 device 可在不點擊的情況下重新連線。
export async function requestCleaner() {
  return bluetoothApi().requestDevice({ filters: [{ services: [serviceId] }] });
}

export async function openSession(device: BleDevice, key: CryptoKey, disconnected: () => void, signal: AbortSignal) {
  const gatt = device.gatt;
  if (!gatt) throw new Error("找不到 Pico 的 BLE 服務");
  const abort = () => gatt.disconnect();
  signal.addEventListener("abort", abort, {once:true});
  try {
    signal.throwIfAborted();
    await gatt.connect();
    signal.throwIfAborted();
    const service = await gatt.getPrimaryService(serviceId);
    const challenge = await service.getCharacteristic(characteristic(5));
    const control = await service.getCharacteristic(characteristic(6));
    const status = await service.getCharacteristic(characteristic(7));
    // 舊版韌體沒有校正量測特徵，取不到時面板顯示需更新韌體。
    const calibration = await service.getCharacteristic(characteristic(8)).catch(() => null);
    const read = async () => decodeStatus(await status.readValue());
    const send = async (op: Operation, argument = 1) => {
      const frame = await signOperation(await challenge.readValue(), key, op, argument);
      signal.throwIfAborted();
      await control.writeValueWithResponse(frame);
    };
    // 驗證本機金鑰。待命心跳不會準備或開始行駛。
    const before = await read();
    if (before.active || before.busy) throw new Error("裝置忙碌，請先確認機身已停止。");
    await send(operations.heartbeat);
    const initial = await read();
    signal.throwIfAborted();
    if (!gatt.connected || initial.active) throw new Error("Pico 狀態異常。");
    signal.removeEventListener("abort", abort);
    device.addEventListener("gattserverdisconnected", disconnected, { once: true });
    return {
      initial, read, send, disconnect: () => {
        device.removeEventListener("gattserverdisconnected", disconnected);
        gatt.disconnect();
      }, deviceName: device.name ?? "Pico",
      readCalibration: calibration ? async () => decodeCalibration(await calibration.readValue()) : null,
    };
  } catch (error) {
    signal.removeEventListener("abort", abort);
    gatt.disconnect();
    throw error;
  }
}
