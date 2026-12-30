// ROS 2 的 WebSocket 傳輸。簽章與挑戰碼留在 Windows 閘道，網頁只處理 ROS 訊息。
import { decodeCalibration, decodeStatus, operations, type Calibration, type Operation } from "./auto-ble-client.ts";
import type { Link, Opener, Status } from "./use-cleaner-ble";

export const rosUrl = "ws://localhost:9090";
const command = "/cleaner/command";
const heartbeat = "/cleaner/heartbeat";
const statusTopic = "/cleaner/status";
const rawTopic = "/cleaner/status_raw";
const calibrationTopic = "/cleaner/calibration_raw";
const arrayType = "std_msgs/msg/UInt8MultiArray";

// 與 cleaner_protocol.OPS 對應。舊網頁稱為 setTurn180 的 16 在 Z 字模式是換行時間。
const actions: Record<Exclude<Operation, 5>, string> = {
  1: "prepare", 2: "lock_origin", 6: "stop", 7: "estop", 8: "reset",
  9: "start", 10: "resume", 11: "diagnose_front", 12: "set_tof_mask",
  13: "calib_drive", 14: "set_segment", 15: "set_turn90", 16: "set_shift",
  17: "set_duty", 18: "calib_turn_right", 19: "calib_turn_left", 20: "calib_reverse", 21: "set_spray",
};

function frame(data: unknown): DataView {
  if (typeof data === "string" && data.length <= 44) {
    return new DataView(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer);
  }
  if (Array.isArray(data) && data.length <= 33 &&
      data.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) {
    return new DataView(Uint8Array.from(data).buffer);
  }
  throw new Error("ROS 2 原始封包格式錯誤。");
}

type Reply = { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };

export const openRosLink: Opener = (disconnected, signal) => new Promise<Link>((resolve, reject) => {
  if (signal.aborted) return reject(new Error("已取消 ROS 2 連線。"));
  const ws = new WebSocket(rosUrl);
  const calls = new Map<string, Reply>();
  let counter = 0;
  let closed = false;
  let ready = false;
  let status: Status | undefined;
  let calibration: Calibration | undefined;
  let receivedAt = 0;
  let device: string | undefined;
  let presenceReports = 0;
  const timeout = setTimeout(() => close("未收到 ROS 2 狀態與校正資料，請檢查橋接節點和閘道。"), 12000);

  function cancel() { close("已關閉 ROS 2 連線。", false); }

  function close(message: string, notify = true) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    const error = new Error(message);
    for (const reply of calls.values()) {
      clearTimeout(reply.timer);
      reply.reject(error);
    }
    calls.clear();
    ws.close();
    if (!ready) reject(error);
    else if (notify) disconnected();
  }

  function transmit(packet: object) {
    if (closed || signal.aborted || ws.readyState !== 1) throw new Error("ROS 2 已斷線。");
    ws.send(JSON.stringify(packet));
  }

  // 斷流時不再以舊資料維持行駛。即使 /status 仍在發布，也必須有新的 Pico 原始狀態。
  function latest() {
    if (closed || !status || performance.now() - receivedAt > 900) throw new Error("ROS 2 狀態已逾時。");
    return status;
  }

  async function send(op: Operation, argument = 1): Promise<void> {
    if (op === operations.heartbeat) {
      latest();
      transmit({ op: "publish", topic: heartbeat, msg: {} });
      return;
    }
    const action = actions[op];
    if (!action) throw new Error("未知的 ROS 2 指令。");
    const stopping = op === operations.stop || op === operations.estop;
    if (!stopping) latest();
    // 只有操作者明確要求開始／繼續時才先送心跳，等待橋接節點回報已收到。
    // 連線、重連、只測距都不啟動心跳。分頁離開前景時 hook 會取消本次連線。
    if (op === operations.startSegments || op === operations.resume) {
      const before = presenceReports;
      for (let i = 0; i < 10 && presenceReports === before; i++) {
        await send(operations.heartbeat);
        await new Promise((done) => setTimeout(done, 160));
      }
      if (presenceReports === before) throw new Error("橋接節點未確認操作者心跳。");
      latest();
    }
    const id = "cleaner-" + ++counter;
    return new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => {
        calls.delete(id);
        fail(new Error("ROS 2 指令逾時。"));
      }, stopping ? 1400 : op === operations.prepare ? 8800 : 4800);  // 停止經藍牙往返，實機約需數百 ms。
      calls.set(id, { resolve: ok, reject: fail, timer });
      try {
        transmit({ op: "call_service", id, service: command, type: "cleaner_interfaces/srv/CleanerCommand",
          args: { action, arg: argument } });
      } catch (error) {
        clearTimeout(timer);
        calls.delete(id);
        fail(error);
      }
    });
  }

  signal.addEventListener("abort", cancel, { once: true });
  ws.onerror = () => close("無法連線到 rosbridge，請確認 ws://localhost:9090 已啟動。");
  ws.onclose = () => close("rosbridge 已中斷。");
  ws.onopen = () => {
    if (closed) return;
    transmit({ op: "advertise", topic: heartbeat, type: "std_msgs/msg/Empty" });
    for (const topic of [statusTopic, rawTopic, calibrationTopic]) {
      transmit({ op: "subscribe", topic, queue_length: 1,
        type: topic === statusTopic ? "cleaner_interfaces/msg/CleanerStatus" : arrayType });
    }
  };
  ws.onmessage = (event) => {
    if (closed) return;
    try {
      const m = JSON.parse(event.data);
      if (m.op === "service_response" && m.service === command) {
        const reply = calls.get(m.id);
        if (!reply) return;
        clearTimeout(reply.timer);
        calls.delete(m.id);
        if (m.result === true && m.values?.accepted === true) reply.resolve();
        else {
          // 閘道有回覆但不接受（Pico 拒絕、通訊忙碌）：標記為 RosRejected，呼叫端可決定是否視為斷線。
          const error = new Error(m.values?.message || "ROS 2 拒絕指令。");
          if (m.result === true) error.name = "RosRejected";
          reply.reject(error);
        }
        return;
      }
      if (m.op !== "publish") return;
      if (m.topic === statusTopic) {
        if (m.msg.link_state !== "connected") {
          if (ready) close("ROS 2 閘道或 Pico 已斷線。");
          status = calibration = device = undefined;
          return;
        }
        const name = String(m.msg.device || "Pico W");
        if (device && name !== device) return close("ROS 2 裝置已更換。");
        device = name;
        if (m.msg.operator_present === true) presenceReports++;
      } else if (m.topic === rawTopic) {
        status = decodeStatus(frame(m.msg.data));
        receivedAt = performance.now();
      } else if (m.topic === calibrationTopic) {
        calibration = decodeCalibration(frame(m.msg.data));
      }
      if (!ready && status && calibration && device && performance.now() - receivedAt <= 900) {
        ready = true;
        clearTimeout(timeout);
        resolve({
          initial: status, deviceName: "ROS 2 · " + device, disconnect: cancel,
          // 閘道的服務回覆已確認 Pico 接受（序號已前進），send() 成功即代表已接受。
          ros: { simulated: device.startsWith("fake-pico "), ageMs: () => performance.now() - receivedAt, confirmed: true },
          read: async () => latest(),
          readCalibration: async () => {
            if (closed || !calibration) throw new Error("沒有 ROS 2 校正資料。");
            return calibration;
          },
          send,
        });
      }
    } catch { close("ROS 2 回傳無效的狀態資料。"); }
  };
});
