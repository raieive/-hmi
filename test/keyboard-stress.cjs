// 鍵盤遙控壓力測試：快速連續點按、換鍵、長按，檢查每一次按鍵都送得出指令，且不會斷線或卡住。
// 經 rosbridge → 橋接 → 閘道 → fake-pico（建議加 --latency 模擬實機藍牙）。僅限隔離的模擬環境。
/* eslint @typescript-eslint/no-require-imports: "off" */
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const actionOf = { w: "calib_drive", s: "calib_reverse", a: "calib_turn_left", d: "calib_turn_right" };

async function run() {
  assert.equal(process.env.CLEANER_SIM_ONLY, "1", "僅能在隔離的 fake-pico 測試環境執行");
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const page = await browser.newPage();
  const button = name => page.getByRole("button", {name, exact: true});
  const errors = [], calls = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("websocket", ws => {
    if (ws.url() !== "ws://localhost:9090/") return;
    ws.on("framesent", ({payload}) => {
      const m = JSON.parse(payload);
      if (m.op === "call_service") calls.push({action: m.args.action, t: Date.now()});
    });
  });
  const settle = ms => page.waitForTimeout(ms);
  let seed = 7;
  const rand = (lo, hi) => { seed = (seed * 16807) % 2147483647; return lo + seed % (hi - lo + 1); };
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
    await page.getByLabel("啟用鍵盤遙控（機身已架空或在安全位置）").check();

    const keys = ["w", "s", "a", "d"];
    const missed = [];
    for (let i = 0; i < 40; i++) {
      const k = keys[rand(0, 3)], hold = rand(60, 900), gap = rand(30, 500);
      const start = Date.now();
      await page.keyboard.down(k); await settle(hold); await page.keyboard.up(k);
      await settle(gap);
      // 每一次按下都應在 1.5 秒內送出該鍵的指令（短按也要至少送一次）。
      const deadline = start + 1500;
      while (Date.now() < deadline && !calls.some(c => c.action === actionOf[k] && c.t >= start)) await settle(30);
      if (!calls.some(c => c.action === actionOf[k] && c.t >= start)) missed.push({i, k, hold, gap});
      const body = await page.locator("body").innerText();
      assert.ok(!body.includes("已中斷連線"), `第 ${i} 次（${k}，按 ${hold} ms）後網頁斷線`);
    }
    const note = await page.locator("#zz-keys-title").locator("xpath=ancestor::section").innerText();
    console.log("teleop note:", note.split("\n").slice(-2).join(" / "));
    assert.deepEqual(missed, [], `有按鍵沒有送出指令：${JSON.stringify(missed)}`);
    console.log(`PASS 40 rapid presses all sent (${calls.length} calls), no disconnect`);
    assert.deepEqual(errors, []);
  } catch (e) {
    console.error((await page.locator("body").innerText()).slice(-800));
    console.error("calls", calls.slice(-10));
    throw e;
  } finally {
    await browser.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
