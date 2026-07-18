import { describe, expect, it } from "vitest";
import { DebouncedCacheSaver, type CacheSaveScheduler } from "../src/cacheSavePolicy";
import type { CacheStorageHost } from "../src/cachePersistence";
import type { SqliteCache } from "../src/sqliteCache";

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

class ThrowingHost extends MemoryHost {
  saveLocalStorage(key: string, data: unknown | null): void {
    if (data !== null) throw new Error("quota");
    super.saveLocalStorage(key, data);
  }
}

class ManualScheduler implements CacheSaveScheduler {
  callbacks: (() => void)[] = [];
  cleared: unknown[] = [];

  setTimeout(callback: () => void): unknown {
    const handle = { id: this.callbacks.length };
    this.callbacks.push(callback);
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.cleared.push(handle);
  }

  runNext(): void {
    const callback = this.callbacks.shift();
    if (!callback) throw new Error("No scheduled callback");
    callback();
  }
}

describe("DebouncedCacheSaver", () => {
  it("debounces cache persistence until the scheduled flush", () => {
    const host = new MemoryHost();
    const scheduler = new ManualScheduler();
    const cache = fakeCache();
    const saver = new DebouncedCacheSaver(host, () => cache, 1000, scheduler);

    saver.markDirty();
    saver.markDirty();

    expect(host.values.size).toBe(0);
    expect(scheduler.callbacks).toHaveLength(1);

    scheduler.runNext();

    expect(host.values.size).toBe(1);
    expect([...host.values.values()][0]).toMatchObject({ version: 1 });
  });

  it("flushes immediately and cancels a pending timer", () => {
    const host = new MemoryHost();
    const scheduler = new ManualScheduler();
    const saver = new DebouncedCacheSaver(host, () => fakeCache(), 1000, scheduler);

    saver.markDirty();
    saver.flush();

    expect(host.values.size).toBe(1);
    expect(scheduler.cleared).toHaveLength(1);
  });

  it("clears persisted cache when saving fails", () => {
    const host = new ThrowingHost();
    const scheduler = new ManualScheduler();
    const saver = new DebouncedCacheSaver(host, () => fakeCache(), 1000, scheduler);

    saver.markDirty();

    expect(() => saver.flush()).not.toThrow();
  });
});

function fakeCache(): SqliteCache {
  return {
    export: () => new Uint8Array([...new TextEncoder().encode("SQLite format 3\0"), 1, 2, 3])
  } as SqliteCache;
}
