import assert from "node:assert/strict";
import test from "node:test";

async function render(path = "/") {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request(`http://localhost${path}`, { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("home shows the zigzag console's connect step before any Pico is linked", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /實機控制台/);
  assert.match(html, /ToF＋時間 Z 字模式/);
  assert.match(html, /連線到 Pico/);
  assert.match(html, /模擬模式（不接 Pico）/);
  assert.match(html, /選取配對檔/);
  assert.match(html, /透過 ROS 2 連線/);
  assert.match(html, /ws:\/\/localhost:9090/);
  assert.doesNotMatch(html, /type="password"|64 碼/);
  assert.match(html, /未連線/);
  // 未連線前不顯示任何行駛指令。
  assert.doesNotMatch(html, /開始清洗<\/button>|鎖定起點<\/button>|估計剩餘水量|開始全板清潔/);
  assert.match(html, /href="\/pico\/ble"/);
});

test("simulation remains available on its own route", async () => {
  const response = await render("/simulation");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /水洗黑板清潔機器人/);
  assert.match(html, /黑板位置/);
  assert.match(html, /清潔控制/);
  assert.match(html, /估計剩餘水量/);
  assert.match(html, /模擬模式/);
  assert.match(html, /尚未定位/);
  assert.match(html, /緊急停止/);
  assert.doesNotMatch(html, /毛刷|髒污位置|攝影機|codex-preview|Your site is taking shape/);
});

test("renders Pico status and disables all four bench buttons before connection", async () => {
  const response = await render("/pico");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /等待 Pico 狀態/);
  assert.match(html, /停止寫入確認/);
  assert.match(html, /href="\/pico\/ble"/);
  for (const channel of ["M1", "M2", "M3", "M4"]) {
    assert.match(html, new RegExp(`<button[^>]*disabled[^>]*>${channel} 短轉一次</button>`));
  }
  assert.match(html, /<button[^>]*disabled[^>]*>四馬達短轉一次<\/button>/);
  assert.doesNotMatch(html, /緊急停止|開始全板清潔|估計剩餘水量/);
});

test("renders the Pico BLE diagnostics and separate USB controls", async () => {
  const response = await render("/pico/ble");
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /等待 Pico 藍牙狀態/);
  assert.match(html, /ROS 2 藍牙回報/);
  assert.match(html, /Pico 運作時間/);
  assert.match(html, /<button[^>]*disabled[^>]*>緊急停止<\/button>/);
  assert.doesNotMatch(html, /短轉一次|開始全板清潔/);
});
