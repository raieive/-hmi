// Z 字任務（app/pico/zigzag-task.ts，韌體 timed_cleaning_task.h 的 TypeScript 版本）在虛擬黑板上的整體行為。
import assert from "node:assert/strict";
import test from "node:test";
import { cycleMs, pauseMs, TimedTask, triggerMm } from "../app/pico/zigzag-task.ts";

const W = 2000, H = 1000, R = 210, speed = 150;  // mm、mm/s；換行 1400 ms ≈ 210 mm。

// 理想運動模型：轉彎時間剛好轉 90°，ToF 為機身邊緣到黑板邊緣的距離。
function run({ x, y, angle, sides = true, back = true, maxMs = 15 * 60 * 1000 }) {
  const task = new TimedTask();
  task.config = { segmentMs: 0, turn90Ms: 1000, shiftMs: 1400 };
  const ray = (offset) => {
    const rad = ((angle + offset) * Math.PI) / 180, dx = Math.cos(rad), dy = Math.sin(rad);
    const t = Math.min(dx > 1e-6 ? (W - x) / dx : Infinity, dx < -1e-6 ? -x / dx : Infinity,
      dy > 1e-6 ? (H - y) / dy : Infinity, dy < -1e-6 ? -y / dy : Infinity);
    return Math.max(1, Math.round(Math.min(2000, t - R / 2)));
  };
  const read = () => [ray(0), back ? ray(180) : 0, sides ? ray(270) : 0, sides ? ray(90) : 0];
  let now = 0, stopped = true;
  const d0 = read();
  assert.ok(task.start(64, now, d0[0], d0[1], d0[2], d0[3]));
  const firstPhase = task.phase;
  const rows = new Set(), phases = new Set();
  let minFront = Infinity, sprayWhileStopped = false, sprayed = false, sprayTurning = false;
  let moved = false, stopFrom = 0, minPause = Infinity;  // 兩個動作之間最短的停車時間。
  while (now < maxMs && !["complete", "blocked", "fault"].includes(task.phase)) {
    now += cycleMs;
    const d = read();
    const motion = task.step(now, d[0], d[2], d[3], stopped);
    phases.add(task.phase);
    const pumping = task.pump(now, motion !== "stop");
    if (pumping && motion === "stop") sprayWhileStopped = true;
    if (pumping) sprayed = true;
    if (pumping && (motion === "left" || motion === "right")) sprayTurning = true;
    if (motion !== "stop" && stopped && moved) minPause = Math.min(minPause, now - stopFrom);
    if (motion !== "stop") moved = true;
    if (motion === "stop" && !stopped) stopFrom = now;
    stopped = motion === "stop";
    if (motion === "forward") {
      const rad = (angle * Math.PI) / 180;
      x = Math.min(W - R / 2, Math.max(R / 2, x + Math.cos(rad) * speed * cycleMs / 1000));
      y = Math.min(H - R / 2, Math.max(R / 2, y + Math.sin(rad) * speed * cycleMs / 1000));
      minFront = Math.min(minFront, read()[0]);
      if (task.phase === "straight") rows.add(Math.round(y / 50) * 50);
    } else if (motion === "right") angle += (90 / 1000) * cycleMs;
    else if (motion === "left") angle -= (90 / 1000) * cycleMs;
    else angle = Math.round(angle / 90) * 90;
  }
  return { phase: task.phase, firstPhase, rows: [...rows].sort((a, b) => a - b), phases, minFront, sprayWhileStopped, sprayed, sprayTurning, minPause, now };
}

test("from the middle of the board it cleans both sides and finishes", () => {
  const r = run({ x: 900, y: 550, angle: 0 });
  assert.equal(r.phase, "complete");
  assert.equal(r.firstPhase, "straight");
  assert.ok(r.phases.has("transit"), "一側清完後掉頭清另一側");
  const reach = R / 2 + triggerMm + 25;  // 到邊時車身中心離框最近距離＋50 mm 取整容差。
  assert.ok(r.rows[0] <= reach, `清到上緣附近（最上 ${r.rows[0]}）`);
  assert.ok(r.rows.at(-1) >= H - reach, `清到下緣附近（最下 ${r.rows.at(-1)}）`);
  assert.ok(r.minFront > 0, "前進時不撞邊框");
  assert.equal(r.sprayWhileStopped, false);  // 確定在動才噴。
  assert.equal(r.sprayed, true);
  assert.equal(r.sprayTurning, true);       // 2026-12-30：轉向時也噴（開 2 秒、關 2 秒）。
});

test("nose against the frame at start: turns around first, then works", () => {
  const r = run({ x: W - R / 2 - 40, y: 500, angle: 0 });  // 車頭離右邊框 40 mm。
  assert.equal(r.firstPhase, "around");
  assert.equal(r.phase, "complete");
});

test("starting in a corner without back or side ToF still finds a clear direction", () => {
  const r = run({ x: W - R / 2 - 40, y: R / 2 + 30, angle: 0, sides: false, back: false });
  assert.equal(r.firstPhase, "right");  // 沒有讀值：依序試轉 90°。
  assert.equal(r.phase, "complete");
});

test("side against the frame: the first lane runs along it and the turn goes away from it", () => {
  const r = run({ x: 700, y: R / 2 + 20, angle: 0 });  // 左側（上緣）離邊框 20 mm。
  assert.equal(r.firstPhase, "straight");
  assert.ok(r.phases.has("right"), "到邊時向右（遠離上緣）轉");
  assert.equal(r.phase, "complete");
});

test("without side ToF it falls back to try-right-then-turn-around", () => {
  const r = run({ x: 900, y: 550, angle: 0, sides: false });
  assert.equal(r.phase, "complete");
});

test("trigger distance is 25 cm", () => {
  assert.equal(triggerMm, 250);
});

test("at the edges every action is separated by a 1 s stop", () => {
  const r = run({ x: 900, y: 550, angle: 0 });
  assert.equal(r.phase, "complete");
  assert.equal(pauseMs, 1000);
  assert.ok(Number.isFinite(r.minPause) && r.minPause >= pauseMs && r.minPause < pauseMs + 2 * cycleMs, `最短停頓 ${r.minPause} ms`);
});

test("水泵：每段移動一開始就噴，開 2 秒、關 2 秒；停下後重新計算", () => {
  const task = new TimedTask();
  assert.equal(task.pump(0, false), false);
  assert.equal(task.pump(10, true), true);
  assert.equal(task.pump(2009, true), true);
  assert.equal(task.pump(2010, true), false);
  assert.equal(task.pump(4010, true), true);
  assert.equal(task.pump(4100, false), false);
  assert.equal(task.pump(4140, true), true);
});
