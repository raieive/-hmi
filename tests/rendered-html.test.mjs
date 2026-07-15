import assert from "node:assert/strict";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("renders the blackboard robot HMI", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /水洗黑板清潔機器人/);
  assert.match(html, /黑板即時位置/);
  assert.match(html, /操作模式/);
  assert.match(html, /安全警報/);
  assert.match(html, /緊急停止/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/);
});
