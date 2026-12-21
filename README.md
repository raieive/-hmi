# 水洗黑板清潔操作台

頁面使用瀏覽器內建的模擬狀態。按「定位」後可開始全板清潔，黑板上的標記會沿示意路徑移動，並更新排數及估計剩餘水量。急停會立即鎖定模擬控制。解除後須重新定位。展開「感測器與模擬連線」可試斷線和重新連線。

執行 `npm run dev` 後，開啟終端顯示的本機網址。`npm test` 可檢查建置後的頁面，`node --test tests/simulation.test.mjs` 可檢查模擬操作邏輯。

正式版先執行 `npm run build`，再執行 `npm start` 並開啟 `http://127.0.0.1:3002/`。Wrangler 從同一份建置輸出提供 Worker 與瀏覽器檔案。Vinext 0.0.50 的 Node 預覽在 Windows 會以系統分隔符索引靜態檔案，導致瀏覽器請求 `/assets/…` 時收到 404。

## Pico 實機狀態

這台 Windows 電腦登入約 30 秒後，工作排程器的 `Blackboard Cleaner Pico Status` 會透過
`test/pico_usb_status/start_windows_hidden.js` 執行 `start_windows.mjs`，
啟動正式版網頁、Ubuntu 的 ROS 2 橋接器及 USB 狀態監看。
插上已分享的指定 Pico 後，程式會根據 USB 序號查出當下的 BUSID，並連到 Ubuntu。
開啟 `http://127.0.0.1:3002/pico` 查看狀態。診斷紀錄位於 `.wrangler/pico-startup/`。

需要手動診斷時可使用以下方式。排程已在執行時，手動啟動第二份監看會與排程競用序列埠。

在 Ubuntu 的專案根目錄，分別在兩個終端執行下列腳本。第一個腳本的序列埠以 `ls /dev/ttyACM*` 實際結果為準。

```bash
bash test/pico_usb_status/monitor_ubuntu.sh --port /dev/ttyACM0
bash test/pico_usb_status/web_ubuntu.sh
```

網頁右上方的「Pico 實機狀態」會讀取本機 `GET http://127.0.0.1:8766/pico/status`。
狀態資料流程為 USB 診斷 → ROS 2 的 `/pico/connection` 與 `/pico/bench_status` → HTTP 查詢 → 網頁。
失聯、停止更新超過 3.5 秒或兩個 Topic 的資料無法配對時，畫面會清除前一筆欄位。
可執行 `python3 test/pico_usb_status/web_bridge_tests.py` 驗證時效與斷線處理。

實機頁可逐顆測試 M1～M4。先固定單顆待測馬達，拔除其他馬達與水泵，再由操作者選擇接妥的通道並按下對應按鈕。實機步驟和介面見 [Pico W 馬達測試文件](../docs/Pico_W_第一階段馬達測試.md#網頁馬達台架測試)。

實機頁的「藍牙狀態」連到 `http://127.0.0.1:3002/pico/ble`。這個頁面使用獨立的唯讀 Pico 韌體，Windows 接收 BLE 後交給 Ubuntu 的 ROS 2。部署及測試步驟見 [Pico W 藍牙狀態測試](../docs/Pico_W_藍牙狀態測試.md)。

A clean full-stack starter running on
[vinext](https://github.com/cloudflare/vinext), with optional Cloudflare D1 and
Drizzle support.

## Prerequisites

- 正式建置使用 Node.js 24。使用 nvm 時，可在本目錄執行 `nvm use`。
- 在這台 Windows 電腦上，Node.js 23.11.0 會讓 Vinext 在 RSC 編譯階段提前結束。已用 Node.js 24 驗證正式建置。

若 PowerShell 預設使用 Node.js 23，可在本目錄選擇已安裝且列在 PATH 的 Node.js 24，並執行完整測試：

```powershell
$node24 = Get-Command node -All | Where-Object { (& $_.Source -v) -match '^v24\.' } | Select-Object -First 1
if (-not $node24) { throw '找不到 Node.js 24' }
$env:Path = "$(Split-Path -Parent $node24.Source);$env:Path"
npm test
```

## Quick Start

```bash
npm install
npm run dev
npm run build
```

This starter does not use `wrangler.jsonc`.

## Included Shape

- edit site code under `app/`
- `.openai/hosting.json` declares optional Sites D1 and R2 bindings
- `vite.config.ts` simulates declared bindings for local development
- `db/schema.ts` starts intentionally empty
- `examples/d1/` contains an optional D1 example surface
- `drizzle.config.ts` supports local migration generation when needed

## Workspace Auth Headers

OpenAI workspace sites can read the current user's email from
`oai-authenticated-user-email`.

SIWC-authenticated workspace sites may also receive
`oai-authenticated-user-full-name` when the user's SIWC profile has a non-empty
`name` claim. The full-name value is percent-encoded UTF-8 and is accompanied by
`oai-authenticated-user-full-name-encoding: percent-encoded-utf-8`.

Treat the full name as optional and fall back to email when it is absent:

```tsx
import { headers } from "next/headers";

export default async function Home() {
  const requestHeaders = await headers();
  const email = requestHeaders.get("oai-authenticated-user-email");
  const encodedFullName = requestHeaders.get("oai-authenticated-user-full-name");
  const fullName =
    encodedFullName &&
    requestHeaders.get("oai-authenticated-user-full-name-encoding") ===
      "percent-encoded-utf-8"
      ? decodeURIComponent(encodedFullName)
      : null;

  const displayName = fullName ?? email;
  // ...
}
```

## Optional Dispatch-Owned ChatGPT Sign-In

Import the ready-to-use helpers from `app/chatgpt-auth.ts` when the site needs
optional or required ChatGPT sign-in:

- Use `getChatGPTUser()` for optional signed-in UI.
- Use `requireChatGPTUser(returnTo)` for server-rendered pages that should send
  anonymous visitors through Sign in with ChatGPT.
- Use `chatGPTSignInPath(returnTo)` and `chatGPTSignOutPath(returnTo)` for
  browser links or actions.
- Pass a same-origin relative `returnTo` path for the destination after sign-in
  or sign-out. The helper validates and safely encodes it.
- Mark protected pages with `export const dynamic = "force-dynamic"` because
  they depend on per-request identity headers.

Dispatch owns `/signin-with-chatgpt`, `/signout-with-chatgpt`, `/callback`, the
OAuth cookies, and identity header injection. Do not implement app routes for
those reserved paths. Routes that do not import and call the helper remain
anonymous-compatible.

SIWC establishes identity only; it does not prove workspace membership. Use the
Sites hosting platform's access policy controls for workspace-wide restrictions,
or enforce explicit server-side membership or allowlist checks.

Use SIWC for account pages, user-specific dashboards, saved records, and write
actions tied to the current ChatGPT user. Leave public content anonymous.

## Useful Commands

- `npm run dev`: start local development
- `npm run build`: verify the vinext build output
- `npm test`: build the starter and verify its rendered loading skeleton
- `npm run db:generate`: generate Drizzle migrations after schema changes

## Learn More

- [vinext Documentation](https://github.com/cloudflare/vinext)
- [Drizzle D1 Guide](https://orm.drizzle.team/docs/get-started/d1-new)
