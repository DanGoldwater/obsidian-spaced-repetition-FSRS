import { clearPersistedCache, savePersistedCache, type CacheStorageHost } from "./cachePersistence";
import type { SqliteCache } from "./sqliteCache";

export interface CacheSaveScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export class DebouncedCacheSaver {
  private dirty = false;
  private timer: unknown = null;

  constructor(
    private readonly host: CacheStorageHost,
    private readonly getCache: () => SqliteCache | null,
    private readonly delayMs = 30_000,
    private readonly scheduler: CacheSaveScheduler = globalThis
  ) {}

  markDirty(): void {
    this.dirty = true;
    if (this.timer !== null) return;
    this.timer = this.scheduler.setTimeout(() => {
      this.flush();
    }, this.delayMs);
  }

  flush(): void {
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty) return;

    const cache = this.getCache();
    if (!cache) return;

    try {
      savePersistedCache(this.host, cache);
      this.dirty = false;
    } catch (_error) {
      clearPersistedCache(this.host);
      this.dirty = false;
    }
  }

  cancel(): void {
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
