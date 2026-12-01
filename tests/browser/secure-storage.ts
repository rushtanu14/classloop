import type { Page } from "@playwright/test";

// Decrypts one classloop:secure:* localStorage entry the way the app's browser fallback writes it (AES-GCM).
export async function readSecureJson<T>(page: Page, storageKey: string): Promise<T | null> {
  return page.evaluate(async (key) => {
    const stored = localStorage.getItem(key);
    const rawKey = localStorage.getItem("classloop:local-storage-key:v1");
    if (!stored || !rawKey) return null;

    const decodeBase64 = (value: string) => {
      const binary = window.atob(value);
      return Uint8Array.from(binary, (character) => character.charCodeAt(0));
    };
    const envelope = JSON.parse(stored) as {
      encrypted?: boolean;
      iv?: string;
      payload?: string;
    };
    if (!envelope.encrypted) return envelope as T;
    if (!envelope.iv || !envelope.payload) return null;

    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      decodeBase64(rawKey),
      "AES-GCM",
      false,
      ["decrypt"],
    );
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decodeBase64(envelope.iv) },
      cryptoKey,
      decodeBase64(envelope.payload),
    );
    return JSON.parse(new TextDecoder().decode(decrypted)) as T;
  }, storageKey);
}
