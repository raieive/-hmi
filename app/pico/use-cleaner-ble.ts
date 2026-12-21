"use client";

// Pico BLE 連線、輪詢、心跳、指令確認與自動重連。
// 安全原則：
// - 只有本頁開始（或繼續）的任務才送心跳；重連後不會自動恢復行駛。Pico 斷線時韌體會以 link_lost 停車。
// - 停止／急停遇到 BLE 忙碌時，最多等 300 ms；仍忙就直接斷線，讓 Pico 因斷線停車。
// - 分頁切到背景時中斷連線（背景計時器會被節流，心跳可能逾時），回到前景再自動重連。
import { useCallback, useEffect, useRef, useState } from "react";
import { operations, stopReasons, type Calibration, type Operation, decodeStatus } from "./auto-ble-client";
import { BoardTracker, phaseInfo, type Geometry, type Heading, type TrackSnapshot } from "./timed-logic";

export type Status = ReturnType<typeof decodeStatus>;
export type Link = {
  initial: Status; deviceName: string;
  read(): Promise<Status>; send(op: Operation, argument?: number): Promise<void>; disconnect(): void;
  readCalibration: (() => Promise<Calibration>) | null;
};
export type Opener = (disconnected: () => void) => Promise<Link>;

export type LinkState = "idle" | "connecting" | "connected" | "reconnecting" | "paused" | "lost";
export type LinkInfo = {
  state: LinkState; deviceName: string; demo: boolean; attempt: number; nextRetryAt: number | null;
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
  state: "idle", deviceName: "", demo: false, attempt: 0, nextRetryAt: null, rttMs: null,
  lastOkAt: null, connectedAt: null, drops: 0, reconnects: 0, failedReads: 0,
};

export function useCleanerBle(geometry: Geometry, startHeading: Heading) {
  const [status, setStatus] = useState<Status>();
  const [calibration, setCalibration] = useState<Calibration | null>();  // null = 韌體沒有特徵 08。
  const [link, setLink] = useState<LinkInfo>(initialLink);
  const [busy, setBusy] = useState(false);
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
    if (!make || session.current) return false;
    pending.current = true;
    try {
      const current: Link = await make(() => {
        if (session.current === current) lostRef.current("Pico 藍牙已斷線。");
      });
      session.current = current;
      statusRef.current = undefined;
      lastStopReason.current = null;
      running.current = false;
      apply(current.initial);
      await refreshCalibration(current);
      const at = performance.now();
      setLink((l) => ({
        ...l, state: "connected", deviceName: current.deviceName, attempt: 0, nextRetryAt: null,
        connectedAt: at, lastOkAt: at, reconnects: l.reconnects + (reconnecting ? 1 : 0),
      }));
      attempt.current = 0;
      if (reconnecting) {
        setMessage("已自動重新連線。斷線期間 Pico 已停車，任務需要重新鎖定起點後開始。");
        note("已自動重新連線", "ok");
      } else {
        setMessage(`已連線到 ${current.deviceName}。`);
        note(`已連線到 ${current.deviceName}`, "ok");
      }
      return true;
    } finally {
      pending.current = false;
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
      try {
        if (!(await open(true))) scheduleRetry();
      } catch {
        note(`第 ${n} 次重連失敗`, "warn");
        scheduleRetry();
      }
    }, delay);
  }, [note, open]);

  // 非使用者要求的斷線：清除狀態並自動重連。
  function lost(text: string, tone: LogEntry["tone"] = "warn") {
    const current = session.current;
    session.current = null;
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
  const lostRef = useRef(lost);
  useEffect(() => { lostRef.current = lost; });

  // 使用者要求的斷線：不再重連，並忘記裝置與金鑰。
  const disconnect = useCallback((text = "已關閉 BLE 連線。") => {
    window.clearTimeout(retryTimer.current);
    const current = session.current;
    session.current = null;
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
  }, [note]);

  const connect = useCallback(async (make: Opener, demo: boolean) => {
    if (pending.current || session.current) return false;
    window.clearTimeout(retryTimer.current);
    opener.current = make;
    attempt.current = 0;
    setBusy(true);
    setLink((l) => ({ ...l, state: "connecting", demo }));
    try {
      return await open(false);
    } catch (error) {
      const text = error instanceof Error ? error.message : "Pico 藍牙連線失敗。";
      opener.current = null;
      setLink((l) => ({ ...l, state: "idle" }));
      setMessage(text);
      note(text, "warn");
      return false;
    } finally {
      setBusy(false);
    }
  }, [note, open]);

  const retryNow = useCallback(() => {
    if (session.current || !opener.current) return;
    attempt.current = 0;
    window.clearTimeout(retryTimer.current);
    setLink((l) => ({ ...l, state: "reconnecting", attempt: 1, nextRetryAt: null }));
    void open(true).catch(() => scheduleRetry());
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
        setLink((l) => ({ ...l, rttMs: smoothed, lastOkAt: t1 }));
        running.current = next.active && running.current;
        apply(next);
        // 校正特徵約每 0.5 秒讀一次；行駛中不讀（韌體行駛中也不更新），避免拖慢心跳。
        if (!running.current && ++ticks.current % 3 === 0) await refreshCalibration(current);
      } catch {
        setLink((l) => ({ ...l, failedReads: l.failedReads + 1 }));
        if (session.current === current) lostRef.current("BLE 回報中斷。");
      } finally {
        pending.current = false;
      }
    }, 160);
    function visibility() {
      if (document.hidden && session.current) {
        lostRef.current("操作台離開前景，已中斷 BLE（Pico 會停車），回到前景後自動重連。");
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
      current?.disconnect();
    };
  }, [apply, refreshCalibration, scheduleRetry]);

  // 送出簽章指令並等待 Pico 回報結果；回傳是否被接受。
  const issue = useCallback(async (op: Operation, argument = 1, label = "指令") => {
    const current = session.current;
    if (!current || !statusRef.current) return false;
    const stopping = op === operations.stop || op === operations.estop;
    if (stopping) {
      running.current = false;
      if (userCommand.current) {
        lostRef.current("有指令進行中，已直接斷線讓 Pico 停車。請確認機身已停止。", "danger");
        return false;
      }
    } else if (userCommand.current) {
      return false;
    }
    userCommand.current = true;
    setBusy(true);
    try {
      const waitUntil = performance.now() + (stopping ? 300 : 500);
      while (pending.current && performance.now() < waitUntil) await sleep(20);
      if (session.current !== current) return false;
      if (pending.current) {
        if (stopping) {
          lostRef.current("BLE 忙碌，已直接斷線讓 Pico 停車。請確認機身已停止。", "danger");
          return false;
        }
        throw new Error("BLE occupied");
      }
      const before = await current.read();
      await current.send(op, argument);
      const deadline = performance.now() + 4500;
      while (session.current === current && performance.now() < deadline) {
        const next = await current.read();
        if (next.sequence === ((before.sequence + 1) & 255)) {
          apply(next);
          running.current = next.active && !stopping && (running.current || next.accepted);
          if (next.accepted) {
            setMessage(`${label}：Pico 已接受。`);
            note(`${label}：已接受`, stopping ? "warn" : "ok");
          } else {
            setMessage(`${label}：Pico 拒絕。`);
            note(`${label}：被拒絕`, "warn");
          }
          if (stopping && !next.accepted) {
            lostRef.current("停止寫入尚未確認，已斷線。請用機身急停確認停止。", "danger");
            return false;
          }
          if (!next.active) await refreshCalibration(current);
          return next.accepted;
        }
        await sleep(45);
      }
      throw new Error("No BLE result");
    } catch {
      if (session.current === current) lostRef.current(`${label}未獲 Pico 確認，已中斷連線。`, "danger");
      return false;
    } finally {
      userCommand.current = false;
      setBusy(false);
    }
  }, [apply, note, refreshCalibration]);

  const clearTrack = useCallback(() => {
    tracker.current?.clear();
    if (tracker.current) setTrack(tracker.current.snapshot());
    note("已清除位置與清潔紀錄");
  }, [note]);

  return {
    status, calibration, link, busy, message, log, history, track, clock, autoReconnect,
    setAutoReconnect, connect, disconnect, retryNow, issue, clearTrack, note,
  };
}
