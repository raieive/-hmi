import assert from "node:assert/strict";
import test from "node:test";
import { initial, lanes, simulate } from "../app/simulation.ts";

const run = (state, ...types) => types.reduce((robot, type) => simulate(robot, { type }), state);
const cleaning = () => run(initial, "home", "tick", "start");

test("定位後才開始，走完路徑後停止", () => {
  assert.equal(run(initial, "start").phase, "idle");
  let state = cleaning();
  for (let step = 0; step < 70; step++) state = run(state, "tick");
  assert.equal(state.phase, "done");
  assert.equal(state.rows, lanes.length);
  assert.ok(state.water < initial.water);
  assert.equal(state.spraying, false);
  assert.deepEqual(run(state, "tick"), state);
});

test("轉向與停止時關泵，急停需解除及重新定位", () => {
  const spraying = run(cleaning(), ...Array(6).fill("tick"));
  assert.equal(spraying.spraying, true);
  assert.equal(run(spraying, "stop", "tick").spraying, false);
  const turn = run(spraying, ...Array(5).fill("tick"));
  assert.equal(turn.spraying, false);
  const stopped = run(spraying, "estop", "start", "tick");
  assert.equal(stopped.phase, "estop");
  assert.equal(stopped.spraying, false);
  assert.equal(run(stopped, "reset", "start").phase, "idle");
  assert.equal(run(stopped, "reset").position, null);
});

test("恢復模擬連線時維持待命，斷線期間保留急停鎖定", () => {
  const offline = run(cleaning(), "connection", "tick");
  assert.equal(offline.phase, "offline");
  assert.equal(offline.spraying, false);
  assert.equal(run(offline, "connection", "start").phase, "idle");
  assert.equal(run(cleaning(), "estop", "connection", "reset", "connection").phase, "estop");
});

test("手動移動後需重新定位才能開始預定路徑", () => {
  const positioned = run(initial, "home", "tick");
  const moved = run(positioned, "forward");
  assert.notDeepEqual(moved.position, positioned.position);
  assert.equal(run(moved, "start").phase, "idle");
  assert.equal(run(moved, "home", "tick", "start").phase, "cleaning");
});
