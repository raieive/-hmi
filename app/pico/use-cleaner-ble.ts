"use client";

// Pico BLE、ROS 2 與模擬連線、輪詢、心跳、指令確認與自動重連。
// 安全原則：
// - 只有本頁開始（或繼續）的任務才送心跳；重連後不會自動恢復行駛。Pico 斷線時韌體會以 link_lost 停車。
// - 停止／急停遇到 BLE 忙碌時，最多等 300 ms；仍忙就直接斷線，讓 Pico 因斷線停車。
// - 分頁切到背景時中斷連線（背景計時器會被節流，心跳可能逾時），回到前景再自動重連。
import { useCallback, useEffect, useRef, useState } from "react";
import { operations, stopReasons, type Calibration, type Operation, decodeStatus } from "./auto-ble-client";
import { BoardTracker, phaseInfo, type Geometry, type Heading, type TrackSample, type TrackSnapshot } from "./timed-logic";

export type Status = ReturnType<typeof decodeStatus>;
export type Link = {
  ros?: { simulated: boolean; ageMs(): number; confirmed?: boolean };
  initial: Status; deviceName: string;
  drainSamples?(): TrackSample[];
  spraying?(): boolean;
  read(): Promise<Status>; send(op: Operation, argument?: number): Promise<void>; disconnect(): void;
  readCalibration: (() => Promise<Calibration>) | null;
};
export type Opener = (disconnected: () => void, signal: AbortSignal) => Promise<Link>;

export type LinkState = "idle" | "connecting" | "connected" | "reconnecting" | "paused" | "lost";
export type LinkInfo = {
  state: LinkState; deviceName: string; demo: boolean; ros: boolean; rosSimulated: boolean; attempt: number; nextRetryAt: number | null;
  rttMs: number | null; lastOkAt: number | null; connectedAt: number | null; drops: number; reconnects: number;
  failedReads: number;
};
export type LogEntry = { id: number; at: string; text: string; tone: "info" | "ok" | "warn" | "danger" };
export type Sample = { t: number; mm: number };

const historyMs = 30000;
const retryDelays = [1000, 2000, 3000, 5000, 8000];
const maxAttempts = 12;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const initialLink: LinkInfo = {
  state: "idle", deviceName: "", demo: false, ros: false, rosSimulated: false, attempt: 0, nextRetryAt: null, rttMs: null,
  lastOkAt: null, connectedAt: null, drops: 0, reconnects: 0, failedReads: 0,
};

export function useCleanerBle(geometry: Geometry, startHeading: Heading) {
  const [status, setStatus] = useState<Status>();
  const [calibration, setCalibration] = useState<Calibration | null>();  // null = 韌體沒有特徵 08。
  const [link, setLink] = useState<LinkInfo>(initialLink);
  const [busy, setBusy] = useState(false);
  const [demoSpray, setDemoSpray] = useState(false);
  const [message, setMessage] = useState("");
  const [log, setLog] = useState<LogEntry[]>([]);
  const [history, setHistory] = useState<Sample[]>([]);
  const [track, setTrack] = useState<TrackSnapshot>();
  const [clock, setClock] = useState({ now: 0, straightSince: null as number | null, activeSince: null as number | null });
  const [autoReconnect, setAutoReconnect] = useState(true);

  const session = useRef<Link | null>(null);
  const opener = useRef<Opener | null>(null);
  const statusRef = useRef<Status | undefined>(undefined);
  const pending = useRef(false);
  const userCommand = useRef(false);
  const running = useRef(false);
  const ticks = useRef(0);
  const logId = useRef(0);
  const lastStopReason = useRef<number | null>(null);
  const retryTimer = useRef<number | undefined>(undefined);
  const attempt = useRef(0);
  const autoRef = useRef(true);
  const tracker = useRef<BoardTracker | null>(null);
  const lifecycle = useRef<AbortController | null>(null);
  const lostRef = useRef<(text: string, tone?: LogEntry["tone"]) => void>(() => {});
  const retryRef = useRef<() => void>(() => {});
  const rtt = useRef<number | null>(null);

  useEffect(() => { autoRef.current = autoReconnect; }, [autoReconnect]);
  useEffect(() => {
    if (!tracker.current) tracker.current = new BoardTracker(geometry, startHeading);
    tracker.current.setGeometry(geometry);
    tracker.current.setStart(startHeading);
  }, [geometry, startHeading]);

  const note = useCallback((text: string, tone: LogEntry["tone"] = "info") => {
    const entry = { id: ++logId.current, at: new Date().toLocaleTimeString("zh-TW", { hour12: false }), text, tone };
    setLog((items) => [entry, ...items].slice(0, 100));
  }, []);

  const apply = useCallback((next: Status) => {
    const prev = statusRef.current;
    statusRef.current = next;
    setStatus(next);
    const t = performance.now();
    if (prev && prev.phase !== next.phase) {
      const info = phaseInfo[next.phase];
      note(`階段：${info.label}`, info.tone === "danger" ? "danger" : info.tone === "warn" ? "warn" : "info");
    }
    if (!prev || prev.phase !== next.phase) {
      setClock((c) => ({ ...c, straightSince: next.phase === "straight" ? t : c.straightSince }));
    }
    if (prev && !prev.active && next.active) {
      setClock((c) => ({ ...c, activeSince: t }));
      note("自動清洗開始", "ok");
    }
    if (prev?.active && !next.active) {
      setClock((c) => ({ ...c, activeSince: null }));
      note("自動清洗結束");
    }
    if (prev && !prev.estop && next.estop) note("急停鎖定", "danger");
    if (prev?.estop && !next.estop) note("急停已解除", "ok");
    if (next.prepared || next.active) {
      setHistory((items) => [...items.filter((s) => t - s.t <= historyMs), { t, mm: next.frontMm }]);
    }
    if (tracker.current) {
      for (const sample of session.current?.drainSamples?.() ?? []) tracker.current.consume(sample);
      setDemoSpray(session.current?.spraying?.() ?? false);
      setTrack(tracker.current.update({ phase: next.phase, active: next.active, tofMm: next.tofMm, tofMask: next.tofMask }));
    }
  }, [note]);

  const applyCalibration = useCallback((value: Calibration) => {
    setCalibration(value);
    const previous = lastStopReason.current;
    lastStopReason.current = value.stopReason;
    if (value.stopReason && previous !== null && previous !== value.stopReason) {
      const reason = stopReasons[value.stopReason] ?? `代碼 ${value.stopReason}`;
      note(`停止原因：${reason}`, value.stopReason === 1 || value.stopReason === 8 ? "info" : "warn");
    }
  }, [note]);

  const refreshCalibration = useCallback(async (current: Link) => {
    if (!current.readCalibration) {
      setCalibration(null);
      return;
    }
    try {
      const value = await current.readCalibration();
      if (session.current === current) applyCalibration(value);
    } catch { /* 暫時讀取失敗，保留上一筆 */ }
  }, [applyCalibration]);

  // 建立（或重新建立）連線。
  const open = useCallback(async (reconnecting: boolean) => {
    const make = opener.current;
    if (!make || session.current || pending.current || document.hidden) return false;
    const controller = new AbortController();
    lifecycle.current = controller;
    pending.current = true;
    const timeout = window.setTimeout(() => {
      if (lifecycle.current !== controller) return;
      lostRef.current("建立連線逾時。");
    }, 15000);
    try {
      const current = await make(() => {
        if (lifecycle.current === controller) lostRef.current("Pico 或橋接已斷線。");
      }, controller.signal);
      if (controller.signal.aborted || document.hidden) { current.disconnect(); return false; }
      session.current = current;
      statusRef.current = undefined;
      lastStopReason.current = null;
      running.current = false;
      apply(current.initial);
      await refreshCalibration(current);
      if (session.current !== current) return false;
      const at = performance.now();
      setLink((l) => ({
        ...l, state: "connected", rosSimulated: !!current.ros?.simulated, deviceName: current.deviceName, attempt: 0, nextRetryAt: null,
        connectedAt: at, lastOkAt: at, reconnects: l.reconnects + (reconnecting ? 1 : 0),
      }));
      attempt.current = 0;
      if (reconnecting) {
        setMessage("已自動重新連線。請確認機身已停下，重新確認安全與起點。");
        note("已自動重新連線", "ok");
      } else {
        setMessage(`已連線到 ${current.deviceName}。`);
        note(`已連線到 ${current.deviceName}`, "ok");
      }
      return true;
    } finally {
      window.clearTimeout(timeout);
      if (lifecycle.current === controller) pending.current = false;
    }
  }, [apply, note, refreshCalibration]);

  // 安排下一次重連。
  const scheduleRetry = useCallback(() => {
    window.clearTimeout(retryTimer.current);
    if (!opener.current || !autoRef.current) {
      setLink((l) => ({ ...l, state: "lost", nextRetryAt: null }));
      return;
    }
    if (document.hidden) {
      setLink((l) => ({ ...l, state: "paused", nextRetryAt: null }));
      return;
    }
    if (attempt.current >= maxAttempts) {
      setLink((l) => ({ ...l, state: "lost", nextRetryAt: null }));
      note(`自動重連 ${maxAttempts} 次仍失敗，已停止重試。`, "danger");
      return;
    }
    const delay = retryDelays[Math.min(attempt.current, retryDelays.length - 1)];
    attempt.current += 1;
    const n = attempt.current;
    setLink((l) => ({ ...l, state: "reconnecting", attempt: n, nextRetryAt: performance.now() + delay }));
    retryTimer.current = window.setTimeout(async () => {
      if (!opener.current || session.current || pending.current) return;
      if (!autoRef.current || document.hidden) { retryRef.current(); return; }
      const make = opener.current;
      try {
        await open(true);
      } catch {
        if (opener.current !== make || document.hidden) return;
        note(`第 ${n} 次重連失敗`, "warn");
        retryRef.current();
      }
    }, delay);
  }, [note, open]);

  const cancel = useCallback(() => {
    lifecycle.current?.abort();
    lifecycle.current = null;
    pending.current = false;
    userCommand.current = false;
    setBusy(false);
    setCalibration(undefined);
    setClock({ now: performance.now(), straightSince: null, activeSince: null });
  }, []);

  // 非使用者要求的斷線：清除狀態並自動重連。
  function lost(text: string, tone: LogEntry["tone"] = "warn") {
    const current = session.current;
    session.current = null;
    cancel();
    running.current = false;
    statusRef.current = undefined;
    current?.disconnect();
    setStatus(undefined);
    setHistory([]);
    setMessage(text);
    note(text, tone);
    setLink((l) => ({ ...l, drops: l.drops + 1, connectedAt: null }));
    attempt.current = 0;
    scheduleRetry();
  }
  useEffect(() => {
    lostRef.current = lost;
    retryRef.current = scheduleRetry;
  });

  // 使用者要求的斷線：不再重連，並忘記裝置與金鑰。
  const disconnect = useCallback((text = "已關閉連線。") => {
    window.clearTimeout(retryTimer.current);
    const current = session.current;
    session.current = null;
    cancel();
    opener.current = null;
    running.current = false;
    statusRef.current = undefined;
    current?.disconnect();
    setStatus(undefined);
    setCalibration(undefined);
    setHistory([]);
    setLink((l) => ({ ...initialLink, drops: l.drops, reconnects: l.reconnects }));
    setMessage(text);
    note(text);
  }, [cancel, note]);

  const connect = useCallback(async (make: Opener, mode: boolean | "ros", restoring = false) => {
    if (pending.current || session.current || document.hidden) return false;
    tracker.current = new BoardTracker(geometry, startHeading);
    setTrack(undefined);
    window.clearTimeout(retryTimer.current);
    opener.current = make;
    attempt.current = 0;
    setBusy(true);
    setLink((l) => ({ ...l, state: "connecting", demo: mode === true, ros: mode === "ros", rosSimulated: false }));
    try {
      return await open(false);
    } catch (error) {
      if (opener.current !== make || document.hidden) return false;
      if (restoring) {
        setMessage("等待已配對的 Pico W 上電。");
        scheduleRetry();
        return false;
      }
      const text = error instanceof Error ? error.message : "Pico 連線失敗。";
      opener.current = null;
      setLink((l) => ({ ...l, state: "idle" }));
      setMessage(text);
      note(text, "warn");
      return false;
    } finally {
      setBusy(false);
    }
  }, [note, open, geometry, startHeading, scheduleRetry]);

  const retryNow = useCallback(() => {
    if (session.current || !opener.current || pending.current || document.hidden) return;
    attempt.current = 0;
    window.clearTimeout(retryTimer.current);
    setLink((l) => ({ ...l, state: "reconnecting", attempt: 1, nextRetryAt: null }));
    void open(true).catch(() => { if (opener.current) scheduleRetry(); });
  }, [open, scheduleRetry]);

  // 輪詢：約每 160 ms 讀一次狀態；本頁開始的任務進行中先送心跳。
  useEffect(() => {
    const tick = window.setInterval(async () => {
      setClock((c) => ({ ...c, now: performance.now() }));
      const current = session.current;
      if (!current || pending.current || userCommand.current) return;
      pending.current = true;
      const t0 = performance.now();
      try {
        if (running.current) await current.send(operations.heartbeat);
        const next = await current.read();
        if (session.current !== current) return;
        const t1 = performance.now();
        rtt.current = rtt.current === null ? t1 - t0 : rtt.current * 0.8 + (t1 - t0) * 0.2;
        const smoothed = Math.round(rtt.current);
        // ROS 讀的是訂閱快取，不能把本機讀取耗時誤標成藍牙往返時間。
        const age = current.ros?.ageMs();
        setLink((l) => ({ ...l, rttMs: age === undefined ? smoothed : null, lastOkAt: t1 - (age ?? 0) }));
        running.current = next.active && running.current;
        apply(next);
        // 校正特徵約每 0.5 秒讀一次。藍牙直連行駛中不讀，避免拖慢心跳；ROS 與模擬讀的是本機快取，
        // 行駛中照讀，水泵旗標（韌體行駛中仍會更新）才看得到即時狀態。
        if ((!running.current || current.ros || current.spraying) && ++ticks.current % 3 === 0)
          await refreshCalibration(current);
      } catch {
        setLink((l) => ({ ...l, failedReads: l.failedReads + 1 }));
        if (session.current === current) lostRef.current("狀態回報中斷。");
      } finally {
        if (session.current === current) pending.current = false;
      }
    }, 160);
    function visibility() {
      if (document.hidden && opener.current) {
        lostRef.current("已離開前景並中斷連線，請確認實機已停下。");
      } else if (!document.hidden && !session.current && opener.current && autoRef.current) {
        attempt.current = 0;
        scheduleRetry();
      }
    }
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.clearInterval(tick);
      window.clearTimeout(retryTimer.current);
      document.removeEventListener("visibilitychange", visibility);
      const current = session.current;
      session.current = null;
      opener.current = null;
      lifecycle.current?.abort();
      current?.disconnect();
    };
  }, [apply, refreshCalibration, scheduleRetry]);

  // 送出指令並等待 Pico 回報結果；回傳是否被接受。
  // quiet：鍵盤遙控等高頻重送使用，成功時不寫入訊息與事件紀錄，被拒絕仍記錄。
  const issue = useCallback(async (op: Operation, argument = 1, label = "指令", quiet = false) => {
    const current = session.current;
    if (!current || !statusRef.current) return false;
    const stopping = op === operations.stop || op === operations.estop;
    // 2026-12-28：使用者已驗證網頁急停，ROS 實機開放完整流程（與藍牙直連相同的安全確認）。
    if (op === operations.resume && !running.current) return false;
    if (stopping) {
      running.current = false;
      if (userCommand.current) {
        // WebSocket 斷開不會直接中斷閘道的 BLE。先送出停止，再撤銷在途操作及心跳。
        if (current.ros) void current.send(op, 1).catch(() => {});
        lostRef.current("有指令進行中，已中斷連線。請確認機身已停止。", "danger");
        return false;
      }
    } else if (userCommand.current) {
      return false;
    }
    userCommand.current = true;
    setBusy(true);
    // 2026-12-28：ROS 實機的開始／繼續含 BLE 往返與等待序號，常超過橋接的 0.6 秒操作者逾時；
    // 一般輪詢在指令期間暫停，因此由操作者這次的明確要求持續送心跳，直到指令結束。
    const keepAlive = current.ros && (op === operations.startSegments || op === operations.resume) ?
      window.setInterval(() => { void current.send(operations.heartbeat).catch(() => {}); }, 160) : undefined;
    // 逾時涵蓋整個 GATT 交易，包含等待讀取、簽章、寫入及回覆。
    const timeout = window.setTimeout(() => {
      if (session.current === current) lostRef.current(`${label}逾時，已中斷連線。請確認機身已停止。`, "danger");
    }, stopping ? (current.ros ? 1500 : 300) : op === operations.prepare ? 9000 : 5000);  // ROS 停止含藍牙往返，給 1.5 秒。
    try {
      const waitUntil = performance.now() + (stopping ? 300 : 500);
      while (pending.current && performance.now() < waitUntil) await sleep(20);
      if (session.current !== current) return false;
      if (pending.current) {
        if (stopping) {
          lostRef.current("通訊忙碌，已直接斷線。請確認機身已停止。", "danger");
          return false;
        }
        throw new Error("BLE occupied");
      }
      const before = await current.read();
      if (session.current !== current) return false;
      if (!stopping && (before.busy || (before.active && op !== operations.resume) ||
          (before.estop && op !== operations.reset))) return false;
      if (op === operations.startSegments && (before.active || before.busy || before.estop ||
          !before.prepared || !before.origin || !before.calibrated || !before.stopAck || !before.frontMm)) return false;
      await current.send(op, argument);
      // 2026-12-30 鍵盤遙控：ROS 閘道回覆時已確認 Pico 接受，不再等狀態主題更新（約省 0.2～0.4 秒），
      // 讓按住時的重送更連續。其他指令仍等序號，以便更新畫面上的狀態。
      if (quiet && current.ros?.confirmed) return true;
      const deadline = performance.now() + (op === operations.prepare ? 8500 : 4500);
      while (session.current === current && performance.now() < deadline) {
        const next = await current.read();
        if (session.current !== current) return false;
        if (next.sequence === ((before.sequence + 1) & 255)) {
          apply(next);
          running.current = next.active && !stopping && (running.current || (op === operations.startSegments && next.accepted));
          if (next.accepted) {
            if (!quiet) {
              setMessage(`${label}：Pico 已接受。`);
              note(`${label}：已接受`, stopping ? "warn" : "ok");
            }
          } else {
            setMessage(`${label}：Pico 拒絕。`);
            note(`${label}：被拒絕`, "warn");
          }
          if (stopping && (!next.accepted || !next.stopAck)) {
            lostRef.current("停止寫入尚未確認，已斷線。請用獨立斷電裝置確認停止。", "danger");
            return false;
          }
          if ((!next.active || op === operations.setSpray) && !stopping && !quiet) await refreshCalibration(current);
          if (session.current !== current) return false;
          return next.accepted;
        }
        await sleep(45);
      }
      throw new Error("No Pico result");
    } catch (error) {
      // 遙控指令被 Pico 或閘道明確拒絕（例如通訊忙碌）時只回報未接受，由呼叫端重試，不斷線。
      if (quiet && error instanceof Error && error.name === "RosRejected") return false;
      if (session.current === current) lostRef.current(`${label}未獲 Pico 確認，已中斷連線。`, "danger");
      return false;
    } finally {
      window.clearTimeout(timeout);
      window.clearInterval(keepAlive);
      if (session.current === current) {
        userCommand.current = false;
        setBusy(false);
      }
    }
  }, [apply, note, refreshCalibration]);

  const clearTrack = useCallback(() => {
    tracker.current?.clear();
    if (tracker.current) setTrack(tracker.current.snapshot());
    note("已清除位置與清潔紀錄");
  }, [note]);

  return {
    status, calibration, link, busy, message, log, history, track, clock, autoReconnect, demoSpray,
    setAutoReconnect, connect, disconnect, retryNow, issue, clearTrack, note,
  };
}
