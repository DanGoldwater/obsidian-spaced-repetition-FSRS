import type { SqlJsStatic } from "sql.js";
import { SqliteCache } from "./sqliteCache";

const CACHE_STORAGE_KEY = "spaced-repetition-fsrs-sqlite-cache-v1";
const SQLITE_MAGIC = "SQLite format 3\0";

export interface CacheStorageHost {
  loadLocalStorage(key: string): unknown | null;
  saveLocalStorage(key: string, data: unknown | null): void;
}

export interface PersistedCachePayload {
  version: 1;
  savedAt: string;
  data: string;
}

export function loadPersistedCache(
  host: CacheStorageHost,
  SQL: SqlJsStatic
): SqliteCache | null {
  const payload = host.loadLocalStorage(CACHE_STORAGE_KEY);
  if (!isPersistedCachePayload(payload)) return null;

  const bytes = base64ToBytes(payload.data);
  if (!hasSqliteMagic(bytes)) return null;

  const cache = SqliteCache.create(SQL, bytes);
  if (!cache.integrityCheck() || !cache.isCurrentSchema()) {
    cache.close();
    return null;
  }
  return cache;
}

export function savePersistedCache(host: CacheStorageHost, cache: SqliteCache): void {
  const payload: PersistedCachePayload = {
    version: 1,
    savedAt: new Date().toISOString(),
    data: bytesToBase64(cache.export())
  };
  host.saveLocalStorage(CACHE_STORAGE_KEY, payload);
}

export function clearPersistedCache(host: CacheStorageHost): void {
  host.saveLocalStorage(CACHE_STORAGE_KEY, null);
}

export function hasSqliteMagic(bytes: Uint8Array): boolean {
  if (bytes.length < SQLITE_MAGIC.length) return false;
  for (let index = 0; index < SQLITE_MAGIC.length; index += 1) {
    if (bytes[index] !== SQLITE_MAGIC.charCodeAt(index)) return false;
  }
  return true;
}

function isPersistedCachePayload(value: unknown): value is PersistedCachePayload {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.version === 1 && typeof record.savedAt === "string" && typeof record.data === "string";
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
