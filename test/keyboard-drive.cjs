// 鍵盤遙控（keyboard-drive.tsx）經 rosbridge → 橋接 → 閘道 → fake-pico 的瀏覽器測試。僅限隔離的模擬環境。
/* eslint @typescript-eslint/no-require-imports: "off" */
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function run() {
  assert.equal(process.env.CLEANER_SIM_ONLY, "1", "僅能在隔離的 fake-pico 測試環境執行");
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const page = await browser.newPage();
  const button = name => page.getByRole("button", {name, exact: true});
  const errors = [], calls = [], reports = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("websocket", ws => {
    if (ws.url() !== "ws://localhost:9090/") return;
    ws.on("framesent", ({payload}) => {
      const m = JSON.parse(payload);
      if (m.op === "call_service") calls.push({action: m.args.action, arg: m.args.arg, t: Date.now()});
    });
    ws.on("framereceived", ({payload}) => {
      const m = JSON.parse(payload);
      if (m.topic === "/cleaner/status") reports.push(m.msg);
    });
  });
  const front = () => reports.at(-1).tof_mm[0];
  const settle = async ms => page.waitForTimeout(ms);
  try {
    await page.addInitScript(() => Object.defineProperty(navigator, "bluetooth", {value: undefined}));
    await page.goto("http://127.0.0.1:39122/", {timeout: 45000});
    page.setDefaultTimeout(14000);
    await button("透過 ROS 2 連線（ws://localhost:9090）").click();
    await page.getByText("ROS 2 · fake-pico 127.0.0.1:8771", {exact: true}).waitFor();
    await page.locator("#zz-mission-title + ol + label input").check();
    await button("準備").click();
    await page.getByText("準備感測器：Pico 已接受。", {exact: true}).waitFor();
    await settle(800);

    const enable = page.getByLabel("啟用鍵盤遙控（機身已架空或在安全位置）");
    assert.equal(await enable.isDisabled(), false);
    // 未勾選前按 W 不得送出任何指令。
    const before = calls.length;
    await page.keyboard.down("w"); await settle(600); await page.keyboard.up("w");
    assert.equal(calls.length, before, "未啟用時不應送出遙控指令");
    console.log("PASS keys ignored until enabled");

    await enable.check();
    const f0 = front();
    await page.keyboard.down("w"); await settle(1500); await page.keyboard.up("w");
    const wCalls = calls.filter(c => c.action === "calib_drive" && c.arg === 5);
    assert.ok(wCalls.length >= 2, `按住 W 應連續重送，實際 ${wCalls.length} 次`);
    await settle(1200);
    const f1 = front();
    assert.ok(f1 < f0 - 20, `前進後前方距離應變短：${f0} → ${f1}`);
    const afterRelease = calls.length;
    await settle(800);
    assert.equal(calls.length, afterRelease, "放開後不應再送指令");
    assert.equal(reports.at(-1).active, false);
    console.log(`PASS W drives forward (${wCalls.length} refreshes, front ${f0} → ${f1} mm) and stops after release`);

    await page.keyboard.down("s"); await settle(1500); await page.keyboard.up("s");
    await settle(1200);
    const f2 = front();
    assert.ok(calls.some(c => c.action === "calib_reverse" && c.arg === 5), "S 應送出 calib_reverse");
    assert.ok(f2 > f1 + 20, `後退後前方距離應變長：${f1} → ${f2}`);
    console.log(`PASS S reverses (front ${f1} → ${f2} mm)`);

    await page.keyboard.down("d"); await settle(700); await page.keyboard.up("d");
    await page.keyboard.down("a"); await settle(700); await page.keyboard.up("a");
    await settle(800);
    assert.ok(calls.some(c => c.action === "calib_turn_right" && c.arg === 25));
    assert.ok(calls.some(c => c.action === "calib_turn_left" && c.arg === 25));
    console.log("PASS D and A turn");

    // 不干擾：事件紀錄沒有遙控洗版、設定指令沒被送出、輸入欄位打字不會移動。
    const log = await page.locator("#zz-log-title").locator("xpath=ancestor::section").innerText();
    assert.ok(!log.includes("遙控"), "成功的遙控指令不應寫入事件紀錄");
    assert.ok(!calls.some(c => ["set_duty", "set_turn90", "set_shift", "set_segment", "stop"].includes(c.action)),
      "遙控不應改設定或送停止");
    const input = page.locator(".zz input[type=number]").first();
    const n = calls.length;
    await input.focus(); await page.keyboard.press("w"); await page.keyboard.press("s"); await settle(500);
    assert.equal(calls.length, n, "在輸入欄位打字不應觸發遙控");
    assert.equal(await page.getByText("鎖定起點：Pico 已接受。").count(), 0);
    assert.equal(await button("鎖定起點").isDisabled(), false, "遙控後仍可鎖定起點");
    console.log("PASS no log spam, no settings changes, typing in fields does not drive");

    // 失去焦點會自動停用。
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    assert.equal(await enable.isChecked(), false);
    console.log("PASS window blur disables remote control");
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error((await page.locator("body").innerText()).slice(-600));
    console.error("calls", calls.slice(-12));
    throw e;
  } finally {
    await browser.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
