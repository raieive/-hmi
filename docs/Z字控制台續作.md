# Z 字控制台續作與驗收

本機從 raieive/-hmi 的 zigzag-console 分支 6680a82 及 raieive/- 的 04a2ee7 接續。此版保留原本的 USB、藍牙診斷及 /simulation。新版的「模擬模式」與首頁共用同一套清洗邏輯。原本未被任何路由引用的 auto-ble-controls、timed-settings 和 calibration-panel 已從此分支的工作副本移除。先前的網頁版本另存，未更動。

## 使用

1. 本機使用 Node.js 24。在 zigzag-console 目錄有相依套件後，執行 `npm run dev -- --hostname 127.0.0.1 --port 39121`。使用 Chrome 開啟 [控制台](http://127.0.0.1:39121/)。
2. 先按「模擬模式（不接 Pico）」，選板面中央、車頭貼邊或角落出發。勾選模擬安全確認後按「準備」、「鎖定起點」、「開始清洗」。可選擇 1、4 或 10 倍速，並測試停止、急停、斷線。
3. 模擬模式假設理想轉角，車速依出力估算。換行距離是目標值，實際以時間參數執行。覆蓋率是 30 mm 格網的機身足跡估算，交疊只記一次。完成兩趟不等於板面每個位置都擦乾淨。
4. 首次實機授權請用自己的電腦，選擇與 UF2 對應的 ble-auto-key.bin，再按「連線到 Pico」。檔案留在本機，網頁保存不可匯出的 CryptoKey 和裝置 ID。同來源的程式仍可以使用它簽章，請勿上傳配對檔、文字金鑰或 UF2。
5. 保持網頁在前景，意外斷線時按 1、2、3、5、8 秒退避，之後每 8 秒重試，一輪最多 12 次，超過可按「立即重連」。手動中斷會暫停自動連線，回到首頁可忘記配對。換瀏覽器、連接埠或清除網站資料後需再授權。若瀏覽器不提供 getDevices()，重開網頁須再選擇裝置。重新連線會清除啟動許可，不能自動恢復任務。
6. 「只測距」僅適用於確認為模式 2 的韌體，送出準備感測器指令，會清空起點。未啟用、無讀值與超出量程分開顯示。前方 120 mm 提示對應到邊判斷，其餘方向的提示不代表韌體會因此煞車。未取得兩軸位置時不新增覆蓋。
7. 實機尚未驗收。先前曾有上電馬達持續轉動的回報，應先隔離驅動及泵浦、驗證上電零輸出與獨立停機，再驗收低風險的狀態回報。實機轉向時間、換行 21 cm 所需時間、GP14、斷線後機械停止及防墜仍需現場確認。預設 100% 出力與 1000 ms 不是實測校正值。網頁停止寫入確認不能證明機械已停止。

## 模組與 API

```mermaid
flowchart LR
  View[ZigzagConsole] --> Hook[useCleanerBle]
  View --> Pair[IndexedDB 配對記錄]
  Hook --> GATT[Web Bluetooth]
  GATT --> Pico[Pico W]
  Hook --> Demo[模擬 Pico]
  Demo --> Task[TimedTask]
  Hook --> Tracker[BoardTracker]
  Tracker --> Map[黑板位置與覆蓋圖]
```

```mermaid
flowchart TD
  Boot[開啟網頁] --> Known{已配對且能讀取授權裝置}
  Known -->|否| Pick[選檔或重選裝置]
  Known -->|是| Connect[讀取狀態及驗證]
  Pick --> Connect
  Connect --> Watch[監看]
  Watch --> Test[只測距]
  Test --> Watch
  Watch --> Confirm[安全確認與準備]
  Confirm --> Origin[手動鎖定起點]
  Origin --> Start[按下開始]
  Start --> Active[本頁送心跳]
  Active -->|斷線| Reset[清除安全確認及起點]
  Reset -->|前景重試| Connect
```

沿用服務 371cef90-5eb8-476b-b3f3-0e52e54deaa0。特徵尾碼 05 讀取挑戰、06 寫入簽章指令、07 讀取狀態、08 讀取校正及模式。模式 2 才允許 Z 字清洗。控制指令 1 為準備、2 鎖定起點、5 心跳、6 停止、7 急停、8 解除、9 開始、10 繼續。15 與 16 分別設定 90° 及換行時間，單位 20 ms。無新指令、ROS 2 Topic、遠端控制 API 或資料庫結構變動。

## 軟體驗證

- Node.js 24 執行 `npm test` 產生 dist 並測試渲染，再執行 `npm run typecheck`、`npm run lint`。瀏覽器與 Worker 分別檢查，避免全域 Response.json 型別互相干擾。Worker 宣告以 Wrangler 自動產生，不提交產物。
- 執行 `node --test tests/auto-ble-client.test.mjs tests/timed-logic.test.mjs tests/zigzag-task.test.mjs tests/simulation.test.mjs`。共 29 項通過，另有 4 項渲染測試通過。
- 本機伺服器開啟後執行 `node test/console.cjs`。需能載入 Playwright，可用 CHROME_PATH 指向 Chrome。測試會停用實體藍牙或注入模擬 GATT。檢查四種螢幕寬度、三個起點、完整第二趟、停止與斷線，並驗證重新連線只送心跳。
- 配對韌體的 host_tests.cpp 可輸出逐週期資料，交給 `node test/replay.mjs` 的標準輸入。實測五個模擬情境共 14,216 個 40 ms 週期，兩端的動作、階段、行數、趟次和噴水狀態相同。
