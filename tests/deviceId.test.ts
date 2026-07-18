import { describe, expect, it } from "vitest";
import { loadOrCreateDeviceId, makeDeviceId, type LocalStorageHost } from "../src/deviceId";

class MemoryHost implements LocalStorageHost {
  value: unknown | null = null;

  loadLocalStorage(): unknown | null {
    return this.value;
  }

  saveLocalStorage(_key: string, data: unknown | null): void {
    this.value = data;
  }
}

describe("device id", () => {
  it("loads an existing valid device id", () => {
    const host = new MemoryHost();
    host.value = "dev-existing1";

    expect(loadOrCreateDeviceId(host, () => "dev-newvalue")).toBe("dev-existing1");
  });

  it("creates and stores a device id when missing", () => {
    const host = new MemoryHost();

    expect(loadOrCreateDeviceId(host, () => "dev-newvalue")).toBe("dev-newvalue");
    expect(host.value).toBe("dev-newvalue");
  });

  it("generates stable-format ids", () => {
    expect(makeDeviceId(() => new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]))).toBe("dev-01234567");
  });
});
