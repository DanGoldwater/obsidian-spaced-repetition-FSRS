import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import {
  clearPersistedCache,
  hasSqliteMagic,
  loadPersistedCache,
  savePersistedCache,
  type CacheStorageHost
} from "../src/cachePersistence";
import { SqliteCache } from "../src/sqliteCache";

class MemoryHost implements CacheStorageHost {
  values = new Map<string, unknown>();

  loadLocalStorage(key: string): unknown | null {
    return this.values.get(key) ?? null;
  }

  saveLocalStorage(key: string, data: unknown | null): void {
    if (data === null) {
      this.values.delete(key);
      return;
    }
    this.values.set(key, data);
  }
}

async function createCache(): Promise<SqliteCache> {
  const SQL = await initSqlJs({
    locateFile: (file) => `node_modules/sql.js/dist/${file}`
  });
  return SqliteCache.create(SQL);
}

describe("cache persistence", () => {
  it("recognizes sqlite database images by magic header", async () => {
    const cache = await createCache();
    expect(hasSqliteMagic(cache.export())).toBe(true);
    expect(hasSqliteMagic(new Uint8Array([1, 2, 3]))).toBe(false);
    cache.close();
  });

  it("saves and loads a valid cache from local storage", async () => {
    const host = new MemoryHost();
    const SQL = await initSqlJs({
      locateFile: (file) => `node_modules/sql.js/dist/${file}`
    });
    const cache = SqliteCache.create(SQL);

    savePersistedCache(host, cache);
    const loaded = loadPersistedCache(host, SQL);

    expect(loaded?.integrityCheck()).toBe(true);
    loaded?.close();
    cache.close();
  });

  it("rejects invalid cache payloads and can clear storage", async () => {
    const host = new MemoryHost();
    const SQL = await initSqlJs({
      locateFile: (file) => `node_modules/sql.js/dist/${file}`
    });
    host.saveLocalStorage("spaced-repetition-fsrs-sqlite-cache-v1", {
      version: 1,
      savedAt: "2026-07-18T12:00:00.000Z",
      data: btoa("not sqlite")
    });

    expect(loadPersistedCache(host, SQL)).toBeNull();
    clearPersistedCache(host);
    expect(host.values.size).toBe(0);
  });

  it("rejects sqlite cache images with stale schema versions", async () => {
    const host = new MemoryHost();
    const SQL = await initSqlJs({
      locateFile: (file) => `node_modules/sql.js/dist/${file}`
    });
    const oldDatabase = new SQL.Database();
    oldDatabase.exec(`
      PRAGMA user_version = 1;
      CREATE TABLE cards (id TEXT PRIMARY KEY);
    `);

    host.saveLocalStorage("spaced-repetition-fsrs-sqlite-cache-v1", {
      version: 1,
      savedAt: "2026-07-18T12:00:00.000Z",
      data: bytesToBase64(oldDatabase.export())
    });

    expect(loadPersistedCache(host, SQL)).toBeNull();
    oldDatabase.close();
  });
});

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
