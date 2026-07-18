import { describe, expect, it } from "vitest";
import type { ListedFiles, ReviewLogAdapter } from "../src/reviewLogStore";
import { ReviewLogStore } from "../src/reviewLogStore";
import { makeReviewEvent, serializeEvent } from "../src/revlog";

class MemoryAdapter implements ReviewLogAdapter {
  private readonly files = new Map<string, string>();
  private readonly folders = new Set<string>();

  async exists(path: string): Promise<boolean> {
    return this.files.has(path) || this.folders.has(path);
  }

  async list(path: string): Promise<ListedFiles> {
    const prefix = `${path}/`;
    return {
      files: [...this.files.keys()].filter((file) => file.startsWith(prefix)),
      folders: [...this.folders].filter((folder) => folder.startsWith(prefix))
    };
  }

  async mkdir(path: string): Promise<void> {
    this.folders.add(path);
  }

  async read(path: string): Promise<string> {
    const file = this.files.get(path);
    if (file === undefined) throw new Error(`Missing file ${path}`);
    return file;
  }

  async write(path: string, data: string): Promise<void> {
    this.files.set(path, data);
  }
}

describe("ReviewLogStore", () => {
  it("appends only to the current device log", async () => {
    const adapter = new MemoryAdapter();
    const store = new ReviewLogStore(adapter, "Spaced Repetition", "device-a");
    const event = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "good",
      elapsedMs: 1000
    });

    await store.append(event);

    await expect(adapter.read("Spaced Repetition/revlog.device-a.jsonl")).resolves.toBe(
      serializeEvent(event)
    );
  });

  it("rejects foreign-device appends", async () => {
    const store = new ReviewLogStore(new MemoryAdapter(), "Spaced Repetition", "device-a");
    const event = makeReviewEvent({
      deviceId: "device-b",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "good",
      elapsedMs: 1000
    });

    await expect(store.append(event)).rejects.toThrow("foreign device");
  });

  it("appends multiple events to the current device log in one write", async () => {
    const adapter = new MemoryAdapter();
    const store = new ReviewLogStore(adapter, "Spaced Repetition", "device-a");
    const first = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "good",
      elapsedMs: 1000
    });
    const second = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-2",
      reviewedAt: new Date("2026-07-18T12:01:00.000Z"),
      rating: "again",
      elapsedMs: 500
    });

    await store.appendMany([first, second]);

    await expect(adapter.read("Spaced Repetition/revlog.device-a.jsonl")).resolves.toBe(
      `${serializeEvent(first)}${serializeEvent(second)}`
    );
  });

  it("merges all per-device logs and ignores unrelated files", async () => {
    const adapter = new MemoryAdapter();
    await adapter.mkdir("Spaced Repetition");
    const first = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T11:00:00.000Z"),
      rating: "hard",
      elapsedMs: 100
    });
    const second = makeReviewEvent({
      deviceId: "device-b",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "easy",
      elapsedMs: 100
    });
    await adapter.write("Spaced Repetition/revlog.device-a.jsonl", serializeEvent(first));
    await adapter.write("Spaced Repetition/revlog.device-b.jsonl", serializeEvent(second));
    await adapter.write("Spaced Repetition/report.md", "not a log");

    const store = new ReviewLogStore(adapter, "Spaced Repetition", "device-a");

    expect(await store.readMerged()).toEqual([first, second]);
  });

  it("skips invalid JSONL lines while merging readable events", async () => {
    const adapter = new MemoryAdapter();
    await adapter.mkdir("Spaced Repetition");
    const event = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "good",
      elapsedMs: 100
    });
    await adapter.write("Spaced Repetition/revlog.device-a.jsonl", `${serializeEvent(event)}not-json\n`);

    const store = new ReviewLogStore(adapter, "Spaced Repetition", "device-a");

    expect(await store.readMerged()).toEqual([event]);
  });

  it("refuses to append to the current device log when it contains foreign events", async () => {
    const adapter = new MemoryAdapter();
    await adapter.mkdir("Spaced Repetition");
    const foreign = makeReviewEvent({
      deviceId: "device-b",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "good",
      elapsedMs: 100
    });
    const local = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-2",
      reviewedAt: new Date("2026-07-18T12:01:00.000Z"),
      rating: "hard",
      elapsedMs: 100
    });
    await adapter.write("Spaced Repetition/revlog.device-a.jsonl", serializeEvent(foreign));

    const store = new ReviewLogStore(adapter, "Spaced Repetition", "device-a");

    await expect(store.append(local)).rejects.toThrow("foreign device device-b");
    await expect(adapter.read("Spaced Repetition/revlog.device-a.jsonl")).resolves.toBe(
      serializeEvent(foreign)
    );
  });
});
