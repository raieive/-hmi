"use client";

// 行駛設定與黑板尺寸保存在瀏覽器 localStorage（Pico 重開機會清空，需再按「寫入 Pico」）。
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { parseStore, type SettingsStore } from "./timed-logic";

const storageKey = "cleaner-zigzag-settings";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
const snapshot = () => localStorage.getItem(storageKey) ?? "";
const serverSnapshot = () => "";

export function useSettingsStore() {
  const raw = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const store = useMemo(() => parseStore(raw), [raw]);
  const save = useCallback((update: (current: SettingsStore) => SettingsStore) => {
    const next = update(parseStore(localStorage.getItem(storageKey)));
    localStorage.setItem(storageKey, JSON.stringify(next));
    listeners.forEach((listener) => listener());
  }, []);
  return [store, save] as const;
}
