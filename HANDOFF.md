# 交接：黑板清潔機器人網頁控制台（web-hmi，Z 字模式）

> 續作更新：已完成選檔配對、圖像控制、模擬地圖修正、型別檢查、lint、建置和測試。以下為原交接紀錄，最新操作及限制請見 [Z 字控制台續作與驗收](docs/Z字控制台續作.md)。實機仍待驗收。

最後更新：2026-12-21。本文件寫給接手的程式代理（Codex）。韌體、BLE 協定與整體背景寫在韌體倉庫的 `HANDOFF.md`（https://github.com/raieive/-/blob/main/HANDOFF.md）。本文件只講網頁。

## 一句話

這是用 Web Bluetooth 控制 Pico W 黑板清潔機器人的網頁，跑「ToF＋時間」的 Z 字清潔模式。功能有四向 ToF 定位、黑板地圖、清潔覆蓋紀錄、自動重連，以及不接 Pico 也能操作的模擬模式。**所有程式碼都還沒有編譯、lint 或跑過測試。**

## 倉庫與分支

- 倉庫：https://github.com/raieive/-hmi
- **`zigzag-console`**：新版，最新提交是 `c951bb8`。請在這個分支上工作。
- `main`：改版前的舊介面（`30c8782`），保留作對照，不要再改。
- 本機路徑：`pico_ble_tof_timed_20261216/web-hmi (2)/web-hmi/`。它在韌體倉庫的資料夾裡，但韌體倉庫的 `.gitignore` 排除了它，兩個是獨立的 git 倉庫。

## 技術棧與執行

- Next.js 16 App Router，透過 vinext（Vite）建置，部署目標是 Cloudflare Workers（wrangler）。React 19、TypeScript 5.9、Tailwind 4，樣式主要寫在 `app/globals.css` 的 `zz-*` class。
- **需要 Node.js 24。** Node 23.11 在 vinext 的 RSC 建置階段會當掉。使用者電腦上用 `fnm exec --using 24 <指令>`。
- 指令：
  ```
  npm install
  npm run dev                      # 開發伺服器
  npx tsc --noEmit -p .            # 型別檢查
  npm run lint
  node --test tests/auto-ble-client.test.mjs tests/timed-logic.test.mjs tests/zigzag-task.test.mjs tests/simulation.test.mjs
  npm test                         # 先 vinext build，再跑 tests/rendered-html.test.mjs
  ```
- 測試檔是 `.mjs`，直接 `import` `.ts` 原始碼，靠 Node 的型別剝除（type stripping）執行。所以被測試的 `.ts` 檔**不能用** enum、namespace、參數屬性這類需要轉譯的語法，相對 import 也要寫副檔名，或者乾脆不 import。`zigzag-task.ts` 刻意完全不 import 任何東西，就是這個原因。
- Web Bluetooth 只能在 Chrome／Edge、`https` 或 `localhost` 下使用。

## 不可提交

- `.wrangler/`：裡面的 `.wrangler/pico-startup/ble-auto-key.bin` 是 BLE 控制金鑰，已被忽略。
- `tsconfig.tsbuildinfo`：建置產物，目前未被忽略。可以把它加進 `.gitignore`。
- `dist/`、`node_modules/`、`.npm-cache/`、`.pnpm-store/`、`.dev-*.log`：已被忽略。

## 檔案地圖（`app/pico/`）

| 檔案 | 角色 |
| --- | --- |
| `../page.tsx` | 首頁，只渲染 `<ZigzagConsole />` |
| `zigzag-console.tsx` | 主畫面，負責版面與組裝其他元件，邏輯盡量不放這裡 |
| `use-cleaner-ble.ts` | 連線與指令的 React hook，所有 BLE 狀態都從這裡出來 |
| `auto-ble-client.ts` | 低階 BLE：裝置選擇、金鑰匯入、HMAC 簽章、狀態與校正封包解碼 |
| `timed-logic.ts` | 純邏輯，不依賴 React：參數換算、啟動條件、定位、`BoardTracker` |
| `zigzag-task.ts` | 韌體 `timed_cleaning_task.h` 的 TypeScript 鏡像，**兩邊必須同步** |
| `demo-link.ts` | 模擬 Pico，產生真實格式的位元組封包，介面與真的連線一樣 |
| `board-map.tsx` | SVG 黑板地圖：覆蓋區域、路徑、機身、ToF 射線、滑鼠十字線 |
| `front-trace.tsx` | 前方 ToF 30 秒走勢圖，附 120 mm 門檻線 |
| `drive-settings.tsx` | `DriveSettingsPanel`（行駛校正、寫入 Pico）與 `GeometryPanel`（黑板與機身尺寸） |
| `settings-store.ts` | 設定存 localStorage（key `cleaner-zigzag-settings`），用 `useSyncExternalStore` 讀取 |
| `auto-ble-controls.tsx`、`timed-settings.tsx`、`calibration-panel.tsx`、`usb-peripherals.tsx`、`ble/page.tsx` | 舊介面留下的檔案，首頁已不使用。`ble/page.tsx` 是舊的 `/pico/ble` 路由，還在引用其他幾個舊元件，所以要刪就把這條路由一起刪。`auto-ble-controls.tsx` 只補了新階段的標籤，讓 `Record` 型別能通過 |

## 資料流

1. `useCleanerBle(geometry, startHeading)` 建立連線，可以是真的 Pico（`openSession`），也可以是模擬（`createDemoPico`）。之後每 160 ms 讀一次狀態特徵（07），解碼成 `status`；校正封包（08）解碼成 `calibration`。
2. 每筆 `status` 會餵給 ref 裡的 `BoardTracker`，它負責：
   - 用四向 ToF 估算位置（`estimatePosition`）；
   - 依轉彎階段推算車頭方向（假設每次剛好轉 90°）；
   - 累積路徑（清洗段和移動段分開記）與覆蓋格（30 mm 一格）。
3. `zigzag-console.tsx` 把 `status`、`calibration`、tracker 快照與設定交給各面板顯示。
4. 指令統一走 `issue(op, arg, label): Promise<boolean>`：取挑戰碼、簽章、寫入，再等狀態封包的序號和接受旗標回覆。
   - 停止指令最多等 300 ms，沒有確認就直接斷線，因為 Pico 斷線時會自動停車。
5. 心跳只在「本頁按下開始」的任務行駛中送出。
6. 自動重連的重試間隔是 1、2、3、5、8 秒，最多 12 次，分頁在背景時暫停。重連後**只恢復監看，絕不自動行駛**。

## 關鍵約定

- **單位**：程式內部一律用 mm 和 ms。畫面上的尺寸輸入用 cm，指令參數另有倍率：
  - 時間參數 × 20 ms，見 `timeArg`；
  - 每行上限 × 100 ms，見 `laneArg`。
- **方向**：`estimatePosition` 用螢幕座標的車頭方向。四顆感測器相對車頭的角度是前 0°、後 180°、左 270°、右 90°。
- **ToF 讀值**：`0` 代表沒有讀值，`0xFFFF` 代表超出量程（畫面顯示 FAR）。`0xFFFF` 不能當成距離參與計算。
- **門檻**：前方 ≤ 120 mm（`triggerMm`）為到邊。韌體與網頁兩邊都是這個值，改的話兩邊一起改。
- **啟動條件**（`startBlockers`）：只要求前方有讀值。車頭貼邊可以出發，由韌體的起步搜尋處理。`startHints` 會提示離邊太近、轉向可能擦邊（`swingMarginMm = 43`）。
- **BLE 指令編號是沿用的**：`16` 現在代表「設定換行時間」，`15` 是「設定轉 90°」。Z 字模式由校正封包 [25] = 2 判斷（`calibration.zigzag`）。完整表格見韌體倉庫的 `HANDOFF.md`。
- 數字輸入用 `NumberField`：打字時只更新草稿字串，失焦或按 Enter 才寫入設定，避免打到一半就被夾值。

## 待辦（依優先順序）

1. **讓型別檢查、lint 與測試全部通過**（指令見上）。
   - 可能出問題的地方：
     - `.mjs` 測試 import `.ts` 時的副檔名與型別剝除限制；
     - `board-map.tsx`、`zigzag-console.tsx` 的 React 19 型別；
     - eslint 的 `react-hooks` 規則，`use-cleaner-ble.ts` 用了很多 ref 與 effect；
     - `tests/rendered-html.test.mjs` 斷言的首頁文字是否和 `zigzag-console.tsx` 一致。
   - 使用者要求：**無法修好的測試直接刪除**，並在提交訊息中寫明刪了什麼。
   - `db/`、`worker/` 原本就有的 Cloudflare 型別錯誤不用處理。
   - `tests/simulation.test.mjs` 是舊測試，測的是 `app/simulation.ts`。這是舊模擬，供舊的 `/simulation` 路由（`app/simulation/page.tsx`）使用，新首頁沒用到。如果它失敗而要刪除，`app/simulation.ts`、`app/simulation/page.tsx`，以及 `tests/rendered-html.test.mjs` 裡檢查 `/simulation` 的測試要一起刪掉。
2. **刪除不再使用的舊檔**（見檔案地圖最後一列），刪除前用 grep 確認除了彼此和 `ble/page.tsx` 之外沒有其他引用。
3. **用模擬模式手動檢查**：在 `npm run dev` 的首頁按「模擬模式（不接 Pico）」，依序做準備、鎖定起點、開始，看地圖路徑、覆蓋與階段是否合理。試幾個起點：中間、車頭貼邊、角落。
4. **與韌體同步**：`zigzag-task.ts` 要和韌體倉庫的 `pico_motor_bench/pico_motor_bench/timed_cleaning_task.h` 行為一致。修改任一邊時，兩邊都改，並更新 `tests/zigzag-task.test.mjs`。
5. **實機驗收**由使用者操作，代理提供步驟即可：
   - 連線與自動重連：關掉 Pico 電源再打開；
   - 「行駛設定」的轉 90° 與換行測試按鈕，以及寫入 Pico；
   - 完整 Z 字跑一次，對照地圖。

## 已知限制

- 位置是估算值。車頭方向是依轉彎階段推算的，時間控制的轉角誤差會讓地圖逐漸偏移。ToF 打到黑板上的物品（板擦、粉筆槽）也會讓位置跳動。
- 第二趟不計行數，地圖上會看到重疊的覆蓋區域。這是使用者的決定。
- 模擬模式是理想運動學：轉彎剛好 90°、沒有打滑。它只能驗證流程，不能驗證校正值。
