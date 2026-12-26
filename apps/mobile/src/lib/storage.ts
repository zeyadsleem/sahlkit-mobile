import { createMMKV, type MMKV } from "react-native-mmkv";

/**
 * Settings storage: MMKV (fast, synchronous). MMKV needs a dev build —
 * in Expo Go the native module is absent, so we fall back to an in-memory
 * map and declare it via `storageBackend`. Secrets never go here;
 * they belong in expo-secure-store (see auth client).
 */
let mmkv: MMKV | null = null;
try {
  mmkv = createMMKV({ id: "sahlkit-settings" });
} catch {
  mmkv = null;
}

const memory = new Map<string, string>();

export const storageBackend: "mmkv" | "memory-fallback" = mmkv
  ? "mmkv"
  : "memory-fallback";

export const settings = {
  get(key: string): string | undefined {
    return mmkv ? mmkv.getString(key) : memory.get(key);
  },
  set(key: string, value: string): void {
    if (mmkv) mmkv.set(key, value);
    else memory.set(key, value);
  },
  remove(key: string): void {
    if (mmkv) mmkv.remove(key);
    else memory.delete(key);
  },
};
