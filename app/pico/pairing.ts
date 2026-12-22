export type Profile = { id: string; key: CryptoKey; paused: boolean };
// IndexedDB 能直接保存不可匯出的 CryptoKey。只保留最近一次驗證成功的裝置。
export async function profile(change?: Profile | null): Promise<Profile | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("blackboard-zigzag-pairing", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("devices");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<Profile | undefined>((resolve, reject) => {
      const tx = db.transaction("devices", change === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("devices");
      const request = change === undefined ? store.get("last") :
        change === null ? store.delete("last") : store.put(change, "last");
      tx.oncomplete = () => resolve(change === undefined ? request.result : undefined);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function importPairingFile(file: File) {
  if (file.size !== 32) throw new Error("請選取原本的 32 位元組 ble-auto-key.bin。");
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  } finally { bytes.fill(0); }
}
