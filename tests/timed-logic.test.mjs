import assert from "node:assert/strict";
import test from "node:test";
import {
  BoardTracker, correctedTurnMs, defaultGeometry, estimateLanes, estimatePosition, farMm, missionSteps,
  parseStore, picoValues, settingsDiff, shiftMsFor, sprayEstimate, startBlockers,
} from "../app/pico/timed-logic.ts";

const g = { boardW: 2000, boardH: 1000, robotL: 210, robotW: 210, shiftMm: 210 };
const ready = {
  zigzagFirmware: true, estop: false, active: false, busy: false, driving: false, calibrated: true,
  written: true, confirmed: true, prepared: true, origin: true, stopAck: true, frontMm: 800,
};

test("settings map to firmware arguments and detect what is not written yet", () => {
  const s = { duty: 85, turn90Ms: 1013, shiftMs: 1405, laneLimit: false, laneS: 5, lanes: 64 };
  assert.deepEqual(picoValues(s), { dutyPercent: 85, turn90Ms: 1020, shiftMs: 1400, segmentMs: 0 });
  assert.deepEqual(settingsDiff(s, { dutyPercent: 85, turn90Ms: 1020, shiftMs: 1400, segmentMs: 0 }), []);
  assert.deepEqual(settingsDiff(s, { dutyPercent: 100, turn90Ms: 1020, shiftMs: 1000, segmentMs: 0 }), ["dutyPercent", "shiftMs"]);
  assert.equal(picoValues({ ...s, laneLimit: true, laneS: 3.3 }).segmentMs, 3300);
});

test("turn and shift calculators round to the 20 ms firmware unit", () => {
  assert.equal(correctedTurnMs(1000, 90, 80), 1120);   // 轉不夠 → 加長。
  assert.equal(correctedTurnMs(1000, 90, 100), 900);   // 轉過頭 → 縮短。
  assert.equal(correctedTurnMs(1000, 90, 0), null);
  assert.equal(shiftMsFor(2000, 300, 210), 1400);      // 2 秒走 300 mm → 21 cm 需 1.4 秒。
  assert.equal(shiftMsFor(2000, 0, 210), null);
  assert.equal(estimateLanes({ ...defaultGeometry, boardH: 1200 }), 6);
});

test("start is blocked until every step is done, and allowed with the nose against the frame", () => {
  assert.deepEqual(startBlockers(ready), []);
  assert.match(startBlockers({ ...ready, written: false })[0], /寫入 Pico/);
  // 車頭貼著邊框也可以開始（任務會先原地轉向）；只有沒有讀值時不行。
  assert.deepEqual(startBlockers({ ...ready, frontMm: 80 }), []);
  assert.match(startBlockers({ ...ready, frontMm: 0 })[0], /沒有讀值/);
  assert.deepEqual(startBlockers({ ...ready, frontMm: farMm }), []);
  assert.equal(missionSteps({ ...ready, origin: false }).find((s) => s.state === "current").key, "origin");
});

test("stored settings fall back to defaults when malformed", () => {
  assert.equal(parseStore("not json").profiles.ground.turn90Ms, 1000);
  const stored = parseStore(JSON.stringify({ surface: "board", startHeading: 90,
    profiles: { board: { duty: 500, shiftMs: 1401 } }, geometry: { boardW: 2400 } }));
  assert.equal(stored.surface, "board");
  assert.equal(stored.profiles.board.duty, 100);
  assert.equal(stored.profiles.board.shiftMs, 1400);
  assert.equal(stored.geometry.boardW, 2400);
  assert.equal(stored.geometry.robotW, 210);
  assert.equal(stored.startHeading, 90);
});

test("position uses the nearest in-range ToF per axis and turns with the heading", () => {
  // 朝右：前 = 右邊緣、後 = 左邊緣、左 = 上邊緣、右 = 下邊緣。
  const e = estimatePosition(g, 0, [500, 1200, 300, farMm], 15);
  assert.equal(e.x, 2000 - 605);
  assert.equal(e.xFrom, 0);
  assert.equal(e.y, 405);
  assert.equal(e.spanX, 605 + 1305);
  // 朝下：前 = 下邊緣、左 = 右邊緣。
  const down = estimatePosition(g, 90, [400, 0, 700, 0], 15);
  assert.equal(down.y, 1000 - 505);
  assert.equal(down.x, 2000 - 805);
  // 未啟用的方向不採用。
  assert.equal(estimatePosition(g, 0, [500, 0, 300, 0], 1).y, null);
});

test("tracker follows turn phases, records coverage only while cleaning, and counts sweeps", () => {
  const t = new BoardTracker(g, 0);
  const tof = [800, 800, 300, 300];
  t.update({ phase: "idle", active: false, tofMm: tof, tofMask: 15 });
  assert.equal(t.snapshot().coverage, 0);
  t.update({ phase: "straight", active: true, tofMm: tof, tofMask: 15 });
  assert.ok(t.snapshot().coverage > 0);
  t.update({ phase: "right", active: true, tofMm: tof, tofMask: 15 });
  assert.equal(t.snapshot().heading, 90);
  t.update({ phase: "secondRight", active: true, tofMm: tof, tofMask: 15 });
  assert.equal(t.snapshot().heading, 180);
  t.update({ phase: "around", active: true, tofMm: tof, tofMask: 15 });
  t.update({ phase: "transit", active: true, tofMm: tof, tofMask: 15 });
  assert.equal(t.snapshot().sweep, 2);
  assert.equal(t.snapshot().heading, 0);
  t.clear();
  assert.equal(t.snapshot().coverage, 0);
});

test("spray estimate follows the firmware cycle: 1 s delay, then 2 s on / 2 s off", () => {
  assert.equal(sprayEstimate("straight", 0, 500), false);
  assert.equal(sprayEstimate("straight", 0, 1500), true);
  assert.equal(sprayEstimate("straight", 0, 3500), false);
  assert.equal(sprayEstimate("shift", 0, 1500), false);
});
