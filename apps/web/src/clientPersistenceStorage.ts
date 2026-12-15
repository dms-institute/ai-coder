import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

/**
 * AI Coder changed two sidebar defaults (Working section off, chat groups on). Settings saved by an
 * older build still hold the old values, so flip each one once per browser; later changes stick.
 */
const SIDEBAR_DEFAULT_MIGRATIONS = [
  { marker: "aicoder:working-section-default-off:v1", key: "sidebarWorkingShelfEnabled", from: true },
  { marker: "aicoder:chat-groups-on:v1", key: "sidebarChatGroupsEnabled", from: false },
] as const;

function migrateSidebarDefaults(): void {
  try {
    for (const { marker, key, from } of SIDEBAR_DEFAULT_MIGRATIONS) {
      if (window.localStorage.getItem(marker) !== null) continue;
      const saved = JSON.parse(window.localStorage.getItem(CLIENT_SETTINGS_STORAGE_KEY) ?? "null");
      if (saved !== null && typeof saved === "object" && saved[key] === from) {
        saved[key] = !from;
        window.localStorage.setItem(CLIENT_SETTINGS_STORAGE_KEY, JSON.stringify(saved));
      }
      window.localStorage.setItem(marker, "1");
    }
  } catch {
    // Storage can be unavailable (private mode); the defaults still apply to new settings.
  }
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  migrateSidebarDefaults();
  return getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, ClientSettingsSchema);
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
