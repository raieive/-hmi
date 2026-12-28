// 僅限本機的獨立模擬堆疊。使用既有瀏覽器測試所需的 Playwright，不載入真實藍牙。
/* eslint @typescript-eslint/no-require-imports: "off" */
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function run() {
  assert.equal(process.env.CLEANER_SIM_ONLY, "1", "僅能在隔離的 fake-pico 測試環境執行");
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const page = await browser.newPage();
  const button = name => page.getByRole("button", {name,exact:true});
  const error = [];
  const sent = [];
  const reports = [];
  let socket;
  page.on("pageerror", e => error.push(e.message));
  page.on("websocket", ws => {
    if (ws.url() !== "ws://localhost:9090/") return;
    socket = ws;
    ws.on("framesent", ({payload}) => sent.push(JSON.parse(payload)));
    ws.on("framereceived", ({payload}) => {
      const packet = JSON.parse(payload);
      if (packet.topic === "/cleaner/status") reports.push(packet.msg);
    });
  });
  try {
    await page.addInitScript(() => Object.defineProperty(navigator,"bluetooth",{value:undefined}));
    await page.goto("http://127.0.0.1:39122/", {timeout:45000});
    page.setDefaultTimeout(14000);
    await button("透過 ROS 2 連線（ws://localhost:9090）").click();
    await page.getByText("ROS 2 · fake-pico 127.0.0.1:8771",{exact:true}).waitFor();
    assert.ok(reports.length && reports.every(r => r.device === "fake-pico 127.0.0.1:8771"));
    assert.equal(sent.filter(m => m.op === "publish" || m.op === "call_service").length,0);
    await button("只測距").click();
    await page.getByText("測試四向測距：Pico 已接受。",{exact:true}).waitFor();
    assert.equal(sent.filter(m => m.op === "publish").length,0);
    assert.equal(await page.locator(".zz-range b").count(),4);
    console.log("PASS monitoring and ranging without a heartbeat");
    const confirm = page.locator("#zz-mission-title + ol + label input");
    await confirm.check();
    await button("準備").click();
    await button("鎖定起點").click();
    await button("開始清洗").click();
    await page.getByText("開始清洗：Pico 已接受。",{exact:true}).waitFor();
    // 驗證啟動服務完成後心跳持續，單次預告心跳不足以通過此測試。
    for (let i=0; i<5; i++) {
      await socket.waitForEvent("framesent", {
        predicate: ({payload}) => JSON.parse(payload).topic === "/cleaner/heartbeat", timeout: 1500,
      });
    }
    assert.equal(reports.at(-1).active,true);
    // 2026-12-28：實機藍牙較慢時，開始後橋接曾誤判操作者心跳中斷而自行停車。持續 3 秒必須仍在行駛。
    const startedAt = reports.length;
    await page.waitForTimeout(3000);
    const during = reports.slice(startedAt);
    assert.ok(during.length >= 5 && during.every(r => r.active && r.operator_present),
      `開始後 3 秒內停車或操作者消失：${JSON.stringify(during.map(r => [r.active, r.operator_present, r.stop_reason_text]).slice(-5))}`);
    const firstBeat = sent.findIndex(m => m.op==="publish" && m.topic==="/cleaner/heartbeat");
    assert.ok(firstBeat>=0 && firstBeat < sent.findIndex(m=>m.args?.action==="start"));
    assert.ok(reports.some(m=>m.operator_present));
    await button("停止清洗").click();
    await page.getByText("停止清洗：Pico 已接受。",{exact:true}).waitFor();
    assert.ok(reports.some(m=>m.active));
    assert.ok(sent.some(m=>m.args?.action==="stop"));
    await button("中斷連線").click();
    await button("透過 ROS 2 連線（ws://localhost:9090）").click();
    await confirm.waitFor();
    assert.equal(await confirm.isChecked(),false);
    assert.equal(await button("開始清洗").isDisabled(),true);
    assert.equal(sent.filter(m=>m.args?.action==="start").length,1);
    assert.equal(reports.at(-1).active,false);
    assert.deepEqual(error,[]);
    console.log("PASS prepare, origin, operator heartbeat, start, stop and monitor-only reconnect");
  } catch (e) {
    console.error((await page.locator("body").innerText()).slice(-700));
    console.error("traffic",sent.map(m=>m.args?.action||m.op).slice(-20));
    throw e;
  } finally {
    await browser.close();
  }
}
run().catch(e => { console.error(e); process.exitCode=1; });
