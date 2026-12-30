// 模擬 Pico（預覽用，不連任何硬體）。
// 依韌體 auto_main.cpp（CLEANER_TIMED_MODE）的指令規則與 timed_cleaning_task.h 的 Z 字狀態機，
// 在虛擬黑板上模擬機身、四向 ToF 與 BLE 狀態封包，讓操作者不接 Pico 也能看完整流程。
// 封包以與韌體相同的位元組格式產生，再經 decodeStatus／decodeCalibration 解碼。
import { decodeCalibration, decodeStatus, operations, type Operation } from "./auto-ble-client";
import { farMm, type Geometry, type Heading, type TrackSample } from "./timed-logic";
import { cycleMs, phaseCode, TimedTask, type Motion } from "./zigzag-task";

export type DemoOptions = { geometry: Geometry; startHeading: Heading };
export type DemoPico = ReturnType<typeof createDemoPico>;

export function createDemoPico(options: DemoOptions) {
  let g = options.geometry;
  const task = new TimedTask();
  // 機身狀態（mm、度；角度為畫面座標，0 朝右、順時針為正）。
  let x = g.boardW * 0.45, y = g.boardH * 0.55, angle: number = options.startHeading;
  let simNow = 0, lastReal = 0, speedUp = 1;
  let sprayOn = false, pumpNow = false;  // 噴水總開關（開機預設關）與水泵此刻輸出。
  let duty = 100, prepared = false, active = false, origin = false, estop = false, stopAck = true;
  let sequence = 0, accepted = false, stopCode = 0, calibSeq = 0, battery = 12300;
  let calibUntil = 0, calibMotion: Motion | "backward" = "stop";
  let remainder = 0, lastHeartbeat = 0, connected = false;
  let onDrop: (() => void) | null = null;
  // 10× 時兩次網頁輪詢相隔約 40 個模擬週期，保留中間的轉向與路徑。
  const samples: TrackSample[] = [];

  const speedMmS = () => 1.5 * duty;           // 100% 約 150 mm/s。
  const turnDegMs = () => 90 / task.config.turn90Ms;  // 模擬為「設定時間剛好轉 90°」。

  // 從機身邊緣沿某方向到黑板邊緣的距離（ToF 讀值）。
  function ray(offsetDeg: number, half: number) {
    const rad = ((angle + offsetDeg) * Math.PI) / 180;
    const dx = Math.cos(rad), dy = Math.sin(rad);
    const ts = [dx > 1e-6 ? (g.boardW - x) / dx : Infinity, dx < -1e-6 ? -x / dx : Infinity,
      dy > 1e-6 ? (g.boardH - y) / dy : Infinity, dy < -1e-6 ? -y / dy : Infinity];
    const mm = Math.min(...ts) - half + (Math.random() - 0.5) * 8;
    return Math.max(1, Math.round(mm));
  }
  function tof(): number[] {
    const halfL = g.robotL / 2, halfW = g.robotW / 2;
    return [ray(0, halfL), ray(180, halfL), ray(270, halfW), ray(90, halfW)]
      .map((mm) => (mm > 2000 ? farMm : mm));
  }
  const forTask = (mm: number) => (mm === farMm ? 2000 : mm);  // 韌體以 far_range_mm 代入。

  function finish(result: "stopped" | "estop" | "link_lost" | "tof_fault" | "done") {
    active = false;
    pumpNow = false;
    stopCode = { stopped: 1, estop: 2, link_lost: 3, tof_fault: 4, done: 8 }[result];
    if (result !== "done") task.phase = result === "stopped" || result === "estop" ? "idle" : "fault";
    origin = false;
    calibMotion = "stop";
    calibUntil = 0;
    stopAck = true;
  }

  function move(motion: Motion | "backward", dt: number) {
    if (motion === "forward" || motion === "backward") {
      const rad = (angle * Math.PI) / 180, sign = motion === "backward" ? -1 : 1;
      x += sign * Math.cos(rad) * speedMmS() * dt / 1000;
      y += sign * Math.sin(rad) * speedMmS() * dt / 1000;
      const half = g.robotW / 2;
      x = Math.min(g.boardW - half, Math.max(half, x));
      y = Math.min(g.boardH - half, Math.max(half, y));
    }
    if (motion === "right") angle += turnDegMs() * dt;
    if (motion === "left") angle -= turnDegMs() * dt;
    if (motion === "stop") angle = Math.round(angle / 90) * 90;  // 停車時對齊，模擬理想轉彎。
  }

  function cycle(realNow: number) {
    if (active) {
      if (estop) return finish("estop");
      if (realNow - lastHeartbeat > 1000) return finish("link_lost");
      const d = tof();
      const motion = task.step(simNow, forTask(d[0]), forTask(d[2]), forTask(d[3]), stopAck);
      if (task.phase === "complete") return finish("done");
      if (task.phase === "fault") return finish("tof_fault");
      stopAck = motion === "stop";
      pumpNow = task.pump(simNow, motion !== "stop") && sprayOn;  // 與韌體相同：確定在動才噴。
      move(motion, cycleMs);
    } else if (calibUntil > simNow) {
      stopAck = false;
      move(calibMotion, cycleMs);
    } else {
      if (calibMotion !== "stop") move("stop", 0);
      calibMotion = "stop";
      stopAck = true;
    }
  }

  function advance() {
    const real = performance.now();
    if (!lastReal) lastReal = real;
    let budget = remainder + Math.min(2000, (real - lastReal) * speedUp);
    lastReal = real;
    while (budget >= cycleMs) {
      simNow += cycleMs;
      budget -= cycleMs;
      const moving = active;
      cycle(real);
      if (moving) samples.push({ phase:task.phase, active, tofMm:tof(), tofMask:15 });
    }
    remainder = budget;
    battery = Math.max(10800, battery - (active ? 0.02 : 0.002) * speedUp);
  }

  // 原始位元組與韌體特徵 07 相同；statusFrame() 再解碼給網頁使用。
  function statusBytes() {
    const d = prepared ? tof() : [0, 0, 0, 0];
    const b = new DataView(new ArrayBuffer(21));
    b.setUint8(0, 4);
    b.setUint8(1, (prepared ? 1 : 0) | (active ? 2 : 0) | (stopAck ? 4 : 0) | (estop ? 8 : 0) |
      (origin ? 16 : 0) | 32 | (task.valid() ? 128 : 0));
    b.setUint8(2, task.completed);
    b.setUint8(3, task.planned);
    b.setUint8(4, sequence & 255);
    b.setUint8(5, accepted ? 1 : 0);
    b.setUint8(6, phaseCode[task.phase]);
    b.setUint16(7, d[0], true);
    d.forEach((mm, i) => b.setUint16(11 + 2 * i, mm, true));
    b.setUint8(19, prepared ? 15 : 0);
    return b;
  }
  const statusFrame = () => decodeStatus(statusBytes());

  // 原始位元組與韌體特徵 08 相同。
  function calibrationBytes() {
    const b = new DataView(new ArrayBuffer(33));
    b.setUint8(0, 2);
    b.setUint8(1, 4 | (calibUntil > simNow ? 8 : 0) | (sprayOn ? 16 : 0) | (pumpNow ? 32 : 0));
    b.setUint16(22, Math.round(battery), true);
    b.setUint8(24, ++calibSeq & 255);
    b.setUint8(25, 2);
    b.setUint8(26, duty);
    b.setUint8(27, task.config.segmentMs / 100);
    b.setUint16(28, task.config.turn90Ms, true);
    b.setUint16(30, task.config.shiftMs, true);
    b.setUint8(32, stopCode);
    return b;
  }
  const calibrationFrame = () => decodeCalibration(calibrationBytes());

  function command(op: Operation, arg: number) {
    const front = () => forTask(tof()[0]);
    if (op === operations.heartbeat) {
      if (active) lastHeartbeat = performance.now();
      return;  // 韌體的心跳不回報結果、不增加序號。
    }
    let ok = false;
    if (op === operations.stop || op === operations.estop) {
      if (op === operations.estop) estop = true;
      calibUntil = 0;
      finish(op === operations.estop ? "estop" : "stopped");
      ok = true;
    } else if (op === operations.setSpray) {  // 與韌體相同：運轉中也接受，關閉立即關泵。
      sprayOn = arg === 1;
      if (!sprayOn) pumpNow = false;
      ok = true;
    } else if (op === operations.resume && active && task.phase === "blocked") {
      ok = !estop && task.resume(simNow, front(), stopAck);
      if (ok) lastHeartbeat = performance.now();
    } else if (!active) {
      lastHeartbeat = performance.now();
      switch (op) {
        case operations.prepare: origin = false; prepared = stopAck; ok = prepared; break;
        case operations.lockOrigin: origin = prepared && stopAck && !estop; ok = origin; break;
        case operations.startSegments: {
          const hadOrigin = origin;
          origin = false;
          // 與韌體 start_timed() 相同：前方要有讀值；前方貼邊時由任務先原地轉向。
          const d = tof().map(forTask);
          ok = hadOrigin && prepared && task.valid() && stopAck && !estop && front() > 0 &&
            task.start(arg, simNow, d[0], d[1], d[2], d[3]);
          if (ok) { active = true; lastHeartbeat = performance.now(); }
          break;
        }
        case operations.setSegment: task.config.segmentMs = 100 * arg; ok = true; break;
        case operations.setTurn90: task.config.turn90Ms = 20 * arg; ok = true; break;
        case operations.setTurn180: task.config.shiftMs = 20 * arg; ok = true; break;  // Z 字：換行時間。
        case operations.setDuty: duty = arg; ok = true; break;
        case operations.calibTurnRight: case operations.calibTurnLeft: case operations.calibDrive:
        case operations.calibReverse:
          if (!active && !estop) {  // 與韌體相同：重送時先停再動，所以行進中也接受。
            calibMotion = op === operations.calibTurnRight ? "right" : op === operations.calibTurnLeft ? "left" :
              op === operations.calibReverse ? "backward" : "forward";
            calibUntil = simNow + (op === operations.calibDrive || op === operations.calibReverse ? 100 : 20) * arg;
            ok = true;
          }
          break;
        case operations.reset: if (stopAck) { estop = false; origin = false; ok = true; } break;
      }
    }
    accepted = ok;
    sequence++;
  }

  const link = {
    async open(disconnected: () => void) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      connected = true;
      onDrop = disconnected;
      advance();
      const guard = () => { if (!connected) throw new Error("模擬連線已中斷"); };
      return {
        initial: statusFrame(),
        drainSamples: () => samples.splice(0),
        spraying: () => pumpNow,
        deviceName: "Cleaner Pico Auto（模擬）",
        read: async () => { guard(); advance(); return statusFrame(); },
        send: async (op: Operation, argument = 1) => { guard(); command(op, argument); },
        disconnect: () => link.drop(false),
        readCalibration: async () => { guard(); return calibrationFrame(); },
        // 給 ROS 2 橋接模擬（ros2/sim/fake-pico.mjs）使用的原始特徵值。
        readStatusBytes: () => { guard(); advance(); return new Uint8Array(statusBytes().buffer); },
        readCalibrationBytes: () => { guard(); return new Uint8Array(calibrationBytes().buffer); },
      };
    },
    // 模擬藍牙中斷：Pico 端與韌體相同，任務中或已鎖定起點時以 link_lost 停車。
    drop(notify = true) {
      if (!connected) return;
      connected = false;
      samples.length = 0;
      if (active || origin || calibUntil > simNow) finish("link_lost");
      const callback = onDrop;
      onDrop = null;
      if (notify) callback?.();
    },
    setSpeed(value: number) { speedUp = value; },
    setGeometry(next: Geometry) {
      g = next;
      x = Math.min(g.boardW - g.robotW / 2, x);
      y = Math.min(g.boardH - g.robotW / 2, y);
    },
    // 重新放置機身（只在未行駛時）。
    place(nx: number, ny: number, heading: Heading) {
      if (active || calibUntil > simNow) return false;
      origin = false;
      task.phase = "idle";
      task.completed = task.planned = 0;
      x = Math.min(g.boardW - g.robotW / 2, Math.max(g.robotW / 2, nx));
      y = Math.min(g.boardH - g.robotW / 2, Math.max(g.robotW / 2, ny));
      angle = heading;
      return true;
    },
    truth: () => ({ x, y, angle }),
  };
  return link;
}
