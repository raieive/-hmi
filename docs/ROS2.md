# ROS 2 控制台

兩庫都要使用 `ros2-bridge`。先照 [橋接說明](https://github.com/raieive/-/blob/ros2-bridge/ros2/README.md) 完成 WSL 建置。網頁保留原有的瀏覽器模擬與 Web Bluetooth，另提供本機 rosbridge 連線，三者擇一使用。離線版只含模擬。

```text
Chrome → ws://localhost:9090 → WSL rosbridge → cleaner_bridge
                                               ↕ TCP 8770
                                  Windows 閘道 → fake-pico 或 BLE
```

## 操作與限制

1. 在網頁庫用 Node 24 執行 `npm ci` 和 `npm run dev -- --hostname 127.0.0.1 --port 39122`。
2. 啟動本機橋接及閘道。關閉其他直連 Pico 的頁面。瀏覽器連 ROS 不需選取金鑰，配對檔留在 Windows 閘道端。
3. 在 [控制台](http://127.0.0.1:39122/) 按「透過 ROS 2 連線」。等待連線狀態、狀態封包與校正封包到齊，核對畫面裝置名稱。
4. 機身沒有實體急停按鈕（GP14 未接），網頁「緊急停止」是唯一的停止方式。2026-12-28 使用者驗證網頁急停後，ROS 實機開放完整流程，安全確認與操作者心跳規則與藍牙直連相同。測試時請有人在場、可隨時切斷電源。請勿對外開放控制埠。
5. 僅在隔離的模擬環境驗證行駛。手動開始或繼續 → 發出操作者心跳 → 等待操作者存在回報 → 呼叫服務 → 核對序號。監看與測距不發心跳。分頁隱藏或連線中斷後需重新連線，不會自行繼續。

## 通訊

| 介面 | 用途 |
|---|---|
| `/cleaner/status` | 檢查閘道連線、裝置與操作者狀態 |
| `/cleaner/status_raw`、`/cleaner/calibration_raw` | 將 base64 或位元組陣列還原為 DataView，由既有解碼器讀取 |
| `/cleaner/heartbeat` | 操作者心跳，對應操作碼 5 |
| `/cleaner/command` | 其他操作按協定映射到 action 和 arg，以請求 ID 配對回覆，交由控制台核對 Pico 序號 |

## 回歸測試

網頁庫執行以下指令。瀏覽器測試另需 Chrome 與可供 Node 載入的 Playwright。

```powershell
node --test tests/auto-ble-client.test.mjs tests/timed-logic.test.mjs tests/zigzag-task.test.mjs tests/simulation.test.mjs test/ros-link.test.mjs
npm test
npm run typecheck
npm run lint
node offline/build.cjs
node test/console.cjs
```

跨程序測試需先關閉所有實機閘道。只在獨立 ROS 網域與本機探索範圍內，以 `ros2 launch cleaner_bridge bridge.launch.py`、`fake-pico.mjs --port 8771 --speed 10` 和 `cleaner_gateway.py --fake 127.0.0.1:8771` 建立模擬環境。後兩者必須各加 `--key` 指向同一份隨機 32 位元組測試檔。確認橋接日誌顯示 `fake=True`，並維持網頁在 39122，再執行以下測試。測完關閉模擬程序並移除測試檔。

```powershell
$env:CLEANER_SIM_ONLY = '1'
node test/ros-console.cjs
```

本次驗證通過邏輯 36 項、渲染 4 項、型別、lint、離線建置與瀏覽器回歸。Chrome 經 rosbridge 連至模擬 Pico，驗證監看、四向測距、手動啟動、心跳、停止與重連。這些結果限於模擬。
