"use client";
// 鍵盤遙控（2026-12-28）：W 前進、S 後退、A 左轉、D 右轉。只在「已連線、Z 字韌體、沒有急停、沒有清洗任務」時可用。
// 每次只送 0.5 秒的校正動作，按住時連續重送；放開、切換分頁或視窗失去焦點就不再重送，Pico 最多 0.5 秒後自行停車。
// 不改出力、轉彎時間等設定，也不送「停止」（停止會清除鎖定的起點），因此不影響其他流程。
import { useCallback, useEffect, useRef, useState } from "react";
import { operations, type Operation } from "./auto-ble-client";

type Issue = (op: Operation, argument?: number, label?: string, quiet?: boolean) => Promise<boolean>;
type Key = "w" | "a" | "s" | "d";

// 0.5 秒：前進／後退 5 × 100 ms，轉向 25 × 20 ms。
const commands: Record<Key, { op: Operation; arg: number; label: string; hint: string }> = {
  w: { op: operations.calibDrive, arg: 5, label: "遙控前進", hint: "前進" },
  s: { op: operations.calibReverse, arg: 5, label: "遙控後退", hint: "後退" },
  a: { op: operations.calibTurnLeft, arg: 25, label: "遙控左轉", hint: "左轉" },
  d: { op: operations.calibTurnRight, arg: 25, label: "遙控右轉", hint: "右轉" },
};
const isKey = (k: string): k is Key => k === "w" || k === "a" || k === "s" || k === "d";

// 正在輸入文字時不攔截按鍵，避免影響其他欄位。勾選框、按鈕等不會打字的元件不算。
const nonTyping = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"]);
function typing(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  return el.tagName === "INPUT" && !nonTyping.has((el as HTMLInputElement).type);
}

export default function KeyboardDrive({ issue, allowed, dutyPercent }:
  { issue: Issue; allowed: boolean; dutyPercent: number | null }) {
  const [enabled, setEnabled] = useState(false);
  const [held, setHeld] = useState<Key | null>(null);
  const [message, setMessage] = useState("");
  const heldRef = useRef<Key | null>(null);
  // 2026-12-30：前一筆指令還在等回覆時按下又放開的鍵會被漏掉，看起來像卡住。
  // 記下最後一次按下的鍵，迴圈空出來時至少送一次（點一下 = 走一步 0.5 秒）。
  const tappedRef = useRef<Key | null>(null);
  const running = useRef(false);
  const live = enabled && allowed;
  const liveRef = useRef(live);
  useEffect(() => { liveRef.current = live; if (!live) heldRef.current = tappedRef.current = null; }, [live]);
  const shown = live ? held : null;  // 停用後不顯示按住狀態。

  const release = useCallback(() => { heldRef.current = null; setHeld(null); }, []);
  const cancel = useCallback(() => { tappedRef.current = null; release(); }, [release]);

  // 按住期間連續重送；同一時間只有一個迴圈。
  const drive = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    let rejected = 0;
    try {
      while (liveRef.current && (heldRef.current || tappedRef.current)) {
        const key = heldRef.current ?? tappedRef.current!;
        tappedRef.current = null;
        const c = commands[key];
        if (await issue(c.op, c.arg, c.label, true)) { rejected = 0; setMessage(`${c.hint}中`); continue; }
        if (++rejected >= 3) { setMessage(`${c.label}：Pico 未接受，請放開按鍵後再試。`); cancel(); break; }
        if (!heldRef.current) break;  // 點一下被拒絕就不重試。
        await new Promise((done) => setTimeout(done, 150));
      }
    } finally {
      running.current = false;
      if (!heldRef.current) setMessage((m) => (m.endsWith("中") ? "已放開，0.5 秒內停車" : m));
    }
  }, [issue, cancel]);

  useEffect(() => {
    if (!live) return;
    const down = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (!isKey(k) || e.ctrlKey || e.altKey || e.metaKey || typing(e.target)) return;
      e.preventDefault();
      if (e.repeat && heldRef.current === k) return;
      heldRef.current = tappedRef.current = k;
      setHeld(k);
      void drive();
    };
    const up = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (isKey(k) && heldRef.current === k) release();
    };
    const away = () => { cancel(); setEnabled(false); };
    const hidden = () => { if (document.hidden) away(); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", away);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", away);
      document.removeEventListener("visibilitychange", hidden);
      cancel();
    };
  }, [live, drive, release, cancel]);

  return <section className="card zz-card" aria-labelledby="zz-keys-title">
    <h2 id="zz-keys-title">鍵盤遙控測試</h2>
    <label className="zz-check">
      <input type="checkbox" checked={enabled} disabled={!allowed}
        onChange={(e) => { setEnabled(e.currentTarget.checked); setMessage(""); }} />
      啟用鍵盤遙控（機身已架空或在安全位置）
    </label>
    <div className={`zz-keys ${live ? "" : "off"}`} aria-hidden="true">
      {(Object.keys(commands) as Key[]).map((k) =>
        <span key={k} className={`${k} ${shown === k ? "on" : ""}`}>{k.toUpperCase()}<small>{commands[k].hint}</small></span>)}
    </div>
    <p className="zz-note" role="status">
      {!allowed ? "需連線、Z 字韌體、無急停且沒有清洗任務時才能使用。" :
        !enabled ? "勾選後按住 W／S／A／D 移動，放開後 0.5 秒內停車。" :
          message || `按住 W 前進、S 後退、A 左轉、D 右轉。出力 ${dutyPercent ?? "—"}%（沿用行駛設定）。`}
    </p>
    <p className="zz-note">切換分頁或點到其他視窗會自動停用。遙控不會改設定，但移動後請重新「鎖定起點」再開始清洗。</p>
  </section>;
}
