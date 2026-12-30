// 僅使用假 WebSocket，不需 ROS、BLE 或配對檔。
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openRosLink } from "../app/pico/ros-link.ts";
import { operations } from "../app/pico/auto-ble-client.ts";

const service = "/cleaner/command";
class Socket {
  sent = [];
  readyState = 0;
  constructor(url) { this.url = url; Socket.last = this; }
  open() { this.readyState = 1; this.onopen(); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.onclose(); }
  receive(message) { this.onmessage({data: JSON.stringify(message)}); }
  publish(name, msg) { this.receive({op:"publish", topic:"/cleaner/" + name, msg}); }
  info(operator = false, state = "connected", device = "fake-pico 127.0.0.1:8771") {
    this.publish("status", {link_state:state, device, operator_present:operator});
  }
  reply(id, accepted = true, result = true) {
    this.receive({op:"service_response", service, id, result, values:{accepted, message:"test reply"}});
  }
}

function open(t) {
  const previous = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  const controller = new AbortController();
  const lost = t.mock.fn();
  const link = openRosLink(lost, controller.signal);
  const ws = Socket.last;
  globalThis.WebSocket = previous;
  t.after(() => controller.abort());
  ws.open();
  return {ws, controller, lost, link};
}

function frames(ws) {
  const status = Buffer.alloc(21);
  status[0] = 4; status[1] = 149; status[4] = 255; status[19] = 15;
  [135, 240, 350, 460].forEach((mm,i) => status.writeUInt16LE(mm, 11+2*i));
  status.writeUInt16LE(135, 7);
  const cal = Buffer.alloc(33);
  cal[0] = 2; cal[25] = 2; cal[26] = 60; cal.writeUInt16LE(950, 30);
  ws.publish("status_raw", {data:status.toString("base64")});
  ws.publish("calibration_raw", {data:cal.toString("base64")});
  return {status, cal};
}

async function connect(t) {
  const setup = open(t);
  setup.ws.info();
  const data = frames(setup.ws);
  return {...setup, ...data, link:await setup.link};
}

test("subscribes, decodes both raw topics and never emits an idle heartbeat", async t => {
  const {link, ws, status, cal} = await connect(t);
  assert.equal(ws.url, "ws://localhost:9090");
  assert.deepEqual(ws.sent.map(m => [m.op,m.topic]), [
    ["advertise","/cleaner/heartbeat"], ["subscribe","/cleaner/status"],
    ["subscribe","/cleaner/status_raw"], ["subscribe","/cleaner/calibration_raw"],
  ]);
  assert.deepEqual(link.initial.tofMm, [135,240,350,460]);
  assert.equal(link.initial.sequence,255);
  assert.equal((await link.readCalibration()).shiftMs,950);
  status[4] = 0; cal[26] = 75;
  ws.publish("status_raw",{data:[...status]});
  ws.publish("calibration_raw",{data:[...cal]});
  assert.equal((await link.read()).sequence,0);
  assert.equal((await link.readCalibration()).dutyPercent,75);
  await delay(220);
  assert.equal(ws.sent.length,4);
  await link.send(operations.heartbeat);
  assert.deepEqual(ws.sent.at(-1),{op:"publish",topic:"/cleaner/heartbeat",msg:{}});
});

test("maps all service actions, primes motion only on request and correlates replies", async t => {
  const {link,ws} = await connect(t);
  const actions = {1:"prepare",2:"lock_origin",6:"stop",7:"estop",8:"reset",9:"start",10:"resume",
    11:"diagnose_front",12:"set_tof_mask",13:"calib_drive",14:"set_segment",15:"set_turn90",
    16:"set_shift",17:"set_duty",18:"calib_turn_right",19:"calib_turn_left",20:"calib_reverse",21:"set_spray"};
  for (const op of Object.values(operations).filter(n=>n!==5)) {
    const arg = op===9 ? 12 : op===16 ? 50 : op===17 ? 60 : 1;
    const pending = link.send(op,arg);
    if (op===9 || op===10) {
      assert.equal(ws.sent.at(-1).topic,"/cleaner/heartbeat");
      ws.info(true);
      await delay(200);
    }
    const request = ws.sent.at(-1);
    assert.equal(request.op,"call_service");
    assert.equal(request.service,service);
    assert.deepEqual(request.args,{action:actions[op],arg});
    ws.reply(request.id);
    await pending;
  }
  const first = link.send(1);
  const second = link.send(6);
  const [a,b] = ws.sent.slice(-2);
  ws.reply("other"); ws.reply(b.id);
  await second;
  ws.reply(a.id,false);
  await assert.rejects(first,/test reply/);
  const failed = link.send(2);
  ws.reply(ws.sent.at(-1).id,true,false);
  await assert.rejects(failed,/test reply/);
});

test("no operator acknowledgement means no start service", async t => {
  const {link,ws} = await connect(t);
  const timer = setInterval(() => {ws.info(false); frames(ws);},150);
  t.after(()=>clearInterval(timer));
  await assert.rejects(link.send(9,3),/心跳/);
  assert.ok(!ws.sent.some(m=>m.op==="call_service"));
});

test("cancellation while awaiting operator cannot resume or start", async t => {
  const {link,ws,controller,lost} = await connect(t);
  const pending = link.send(9,4);
  controller.abort();
  await assert.rejects(pending);
  assert.equal(lost.mock.callCount(),0);
  assert.ok(!ws.sent.some(m=>m.op==="call_service"));
});

test("gateway loss fails outstanding services and invalidates the session once", async t => {
  const {link,ws,lost} = await connect(t);
  const pending = link.send(1);
  ws.info(false,"lost");
  await assert.rejects(pending);
  await assert.rejects(link.read());
  await assert.rejects(link.readCalibration());
  ws.close();
  assert.equal(lost.mock.callCount(),1);
});

test("stale frames never sustain heartbeats, stop still allowed", async t => {
  const {link,ws} = await connect(t);
  await delay(950);
  await assert.rejects(link.send(5),/逾時/);
  await assert.rejects(link.read(),/逾時/);
  assert.equal(ws.sent.length,4);
  const pending=link.send(6);
  assert.equal(ws.sent.at(-1).args.action,"stop");
  await assert.rejects(pending,/逾時/);
});

test("bad frames, device changes and pre-connect abort fail closed", async t => {
  const bad = open(t);
  bad.ws.publish("status_raw",{data:[4, 999]});
  await assert.rejects(bad.link,/無效/);
  const initial = open(t);
  initial.controller.abort();
  await assert.rejects(initial.link,/關閉/);
  const {ws,lost} = await connect(t);
  ws.info(false,"connected","another device");
  assert.equal(lost.mock.callCount(),1);
});
