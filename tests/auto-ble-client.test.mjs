import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { countDelta, countsPerMeter, decodeCalibration, decodeStatus, operations, signOperation } from "../app/pico/auto-ble-client.ts";

test("authenticated frame matches the firmware nonce, operation and tag layout", async () => {
  const keyBytes = Uint8Array.from({ length: 32 }, (_, i) => i);
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = Uint8Array.from({ length: 18 }, (_, i) => 32 + i);
  const nonce = new DataView(bytes.buffer, 1, 16);
  const op = operations.startSegments;
  const mac = createHmac("sha256", keyBytes).update(bytes.subarray(1, 17)).update(Uint8Array.of(op, 3)).digest();
  assert.deepEqual(await signOperation(nonce, key, op, 3), Uint8Array.of(op, 3, ...mac.subarray(0, 16)));
  await assert.rejects(signOperation(nonce, key, op, 65));
  await assert.rejects(signOperation(nonce, key, operations.resume, 2));
  await assert.rejects(signOperation(new DataView(bytes.buffer, 0, 15), key, op));
  const tofOp = operations.setTofMask;
  const tofMac = createHmac("sha256", keyBytes).update(bytes.subarray(1, 17))
    .update(Uint8Array.of(tofOp, 10)).digest();
  assert.deepEqual(await signOperation(nonce, key, tofOp, 10), Uint8Array.of(tofOp, 10, ...tofMac.subarray(0, 16)));
  await assert.rejects(signOperation(nonce, key, tofOp, 16));
});

test("status requires a complete supported frame and reflects the actual stop acknowledgement", () => {
  const active = decodeStatus(new DataView(Uint8Array.of(1, 3, 1, 4, 255, 1).buffer));
  assert.equal(active.active, true);
  assert.equal(active.stopAck, false);
  assert.equal(active.sequence, 255);
  assert.equal(active.segments, 1);
  assert.equal(active.legacy, true);
  assert.equal(active.calibrated, false);
  const stopped = decodeStatus(new DataView(Uint8Array.of(1, 12, 1, 4, 0, 1).buffer));
  assert.equal(stopped.active, false);
  assert.equal(stopped.stopAck, true);
  assert.equal(stopped.estop, true);
  assert.throws(() => decodeStatus(new DataView(Uint8Array.of(2, 0, 0, 0, 0, 0).buffer)));
  assert.throws(() => decodeStatus(new DataView(new ArrayBuffer(5))));
});

test("decodes segment progress, front range and calibration separately", () => {
  const paused = decodeStatus(new DataView(Uint8Array.of(2, 134, 1, 3, 7, 1, 6, 200, 0).buffer));
  assert.equal(paused.phase, "blocked");
  assert.equal(paused.active, true);
  assert.equal(paused.stopAck, true);
  assert.equal(paused.frontMm, 200);
  assert.equal(paused.plannedSegments, 3);
  assert.equal(paused.calibrated, true);
  const locked = decodeStatus(new DataView(Uint8Array.of(2, 4, 0, 0, 0, 0, 0, 0, 0).buffer));
  assert.equal(locked.calibrated, false);
  assert.equal(locked.frontMm, 0);
});

test("locked firmware reports a sensor-only diagnostic without enabling motion", () => {
  const snapshot = new DataView(Uint8Array.of(3, 4, 0, 0, 1, 1, 0, 0, 0, 5, 7).buffer);
  const result = decodeStatus(snapshot);
  assert.equal(result.calibrated, false);
  assert.equal(result.active, false);
  assert.equal(result.diagnostic, "invalid");
  assert.equal(result.diagnosticStatus, 7);
  snapshot.setUint8(9, 1);
  snapshot.setUint16(7, 310, true);
  assert.equal(decodeStatus(snapshot).diagnostic, "ok");
  assert.equal(decodeStatus(snapshot).frontMm, 310);
});

test("separates a low GP13 from missing I2C identification", () => {
  const snapshot = new DataView(Uint8Array.of(3, 4, 0, 0, 1, 1, 0, 0, 0, 2, 3).buffer);
  assert.equal(decodeStatus(snapshot).addressDetail, "shutdownLow");
  snapshot.setUint8(10, 4);
  assert.equal(decodeStatus(snapshot).addressDetail, "noIdReply");
});

test("decodes four distances, selected sensors and an address failure while locked", () => {
  const frame = new Uint8Array(21);
  frame.set([4, 4]);
  frame.set([0, 0, 44, 1, 0, 0, 144, 1, 0b1010], 11);
  const status = decodeStatus(new DataView(frame.buffer));
  assert.equal(status.tofControlsSupported, true);
  assert.equal(status.calibrated, false);
  assert.equal(status.active, false);
  assert.equal(status.tofMask, 0b1010);
  assert.deepEqual(status.tofMm, [0, 300, 0, 400]);
  frame.fill(0, 11, 20);
  frame.set([2, 1], 9);
  const failed = decodeStatus(new DataView(frame.buffer));
  assert.equal(failed.addressDetail, "defaultActive");
  assert.equal(failed.tofMask, 0);
});

test("calibration readout decodes encoder counts, IMU axes and battery", () => {
  const view = new DataView(new ArrayBuffer(25));
  view.setUint8(0, 1);
  view.setUint8(1, 7);
  view.setInt32(2, -5, true);
  view.setInt32(6, 123456, true);
  [150, -2500, 4321].forEach((v, i) => view.setInt16(10 + 2 * i, v, true));
  [10, -980, 50].forEach((v, i) => view.setInt16(16 + 2 * i, v, true));
  view.setUint16(22, 15210, true);
  view.setUint8(24, 9);
  const c = decodeCalibration(view);
  assert.equal(c.countsValid && c.imuValid && c.batteryValid, true);
  assert.equal(c.left, -5);
  assert.equal(c.right, 123456);
  assert.deepEqual(c.gyroDps, [1.5, -25, 43.21]);
  assert.deepEqual(c.accelG, [0.01, -0.98, 0.05]);
  assert.equal(c.batteryMv, 15210);
  assert.equal(c.sequence, 9);
  view.setUint8(1, 0);
  assert.equal(decodeCalibration(view).countsValid, false);
  assert.throws(() => decodeCalibration(new DataView(new ArrayBuffer(24))));
  view.setUint8(0, 2);
  assert.throws(() => decodeCalibration(view));
});

test("counts per meter keeps the sign and handles 32-bit wraparound", () => {
  assert.equal(countDelta(5, -3), 8);
  assert.equal(countDelta(-2147483648, 2147483647), 1);
  assert.equal(countsPerMeter(-2600, 500), -5200);
  assert.equal(countsPerMeter(1234, 0), null);
});

test("calibration drive is signed with a bounded duration and reports the driving flag", async () => {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const nonce = new DataView(new ArrayBuffer(16));
  const frame = await signOperation(nonce, key, operations.calibDrive, 30);
  assert.equal(frame[0], 13);
  assert.equal(frame[1], 30);
  await assert.rejects(signOperation(nonce, key, operations.calibDrive, 31));
  await assert.rejects(signOperation(nonce, key, operations.calibDrive, 0));
  const view = new DataView(new ArrayBuffer(25));
  view.setUint8(0, 1);
  view.setUint8(1, 9);
  const c = decodeCalibration(view);
  assert.equal(c.driving, true);
  assert.equal(c.countsValid, true);
});

test("timed mode readout and settings commands stay within firmware limits", async () => {
  const view = new DataView(new ArrayBuffer(32));
  view.setUint8(0, 2);
  view.setUint8(25, 1);
  view.setUint8(26, 100);
  view.setUint8(27, 0);
  view.setUint16(28, 1000, true);
  view.setUint16(30, 2020, true);
  const c = decodeCalibration(view);
  assert.equal(c.timed, true);
  assert.equal(c.dutyPercent, 100);
  assert.equal(c.segmentMs, 0);
  assert.equal(c.turn90Ms, 1000);
  assert.equal(c.turn180Ms, 2020);
  view.setUint8(0, 1);
  assert.throws(() => decodeCalibration(view));  // 32 位元組必須是 v2。
  const key = await crypto.subtle.importKey("raw", new Uint8Array(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const nonce = new DataView(new ArrayBuffer(16));
  assert.equal((await signOperation(nonce, key, operations.setSegment, 0))[1], 0);
  assert.equal((await signOperation(nonce, key, operations.setDuty, 100))[0], 17);
  await assert.rejects(signOperation(nonce, key, operations.setDuty, 9));
  await assert.rejects(signOperation(nonce, key, operations.setDuty, 101));
  await assert.rejects(signOperation(nonce, key, operations.setTurn90, 0));
  assert.equal((await signOperation(nonce, key, operations.calibTurnLeft, 255))[0], 19);
  await assert.rejects(signOperation(nonce, key, operations.calibTurnRight, 256));
});

test("stop reason byte is decoded when present", () => {
  const view = new DataView(new ArrayBuffer(33));
  view.setUint8(0, 2);
  view.setUint8(32, 4);
  assert.equal(decodeCalibration(view).stopReason, 4);
  assert.equal(decodeCalibration(new DataView(view.buffer, 0, 32)).stopReason, 0);
});

test("zigzag firmware reports mode 2 with the shift time and the new phases", () => {
  const view = new DataView(new ArrayBuffer(33));
  view.setUint8(0, 2);
  view.setUint8(25, 2);
  view.setUint16(28, 1040, true);
  view.setUint16(30, 1400, true);
  const c = decodeCalibration(view);
  assert.equal(c.timed, true);
  assert.equal(c.zigzag, true);
  assert.equal(c.turn90Ms, 1040);
  assert.equal(c.shiftMs, 1400);
  view.setUint8(25, 1);
  assert.equal(decodeCalibration(view).zigzag, false);
  assert.equal(decodeCalibration(view).shiftMs, 0);

  const names = ["shift", "secondRight", "secondLeft", "checkSecond", "around", "checkAround", "transit"];
  names.forEach((name, i) => {
    const frame = new Uint8Array(21);
    frame.set([4, 0b10000101, 0, 1, 0, 1, 9 + i]);
    assert.equal(decodeStatus(new DataView(frame.buffer)).phase, name);
  });
  const unknown = new Uint8Array(21);
  unknown.set([4, 0, 0, 0, 0, 0, 16]);
  assert.throws(() => decodeStatus(new DataView(unknown.buffer)));
});
