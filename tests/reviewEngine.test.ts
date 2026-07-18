import { describe, expect, it } from "vitest";
import type { RevlogEvent } from "../src/domain";
import type { MarkdownReviewFile } from "../src/reviewEngine";
import {
  buildReviewQueue,
  buildQueueItems,
  buryQueueItem,
  isDeckEnabledBySettings,
  latestActiveReviewEvent,
  reviewQueueItem,
  suspendQueueItem,
  undoReview,
  undoReviewEvent
} from "../src/reviewEngine";
import { makeBuryCardEvent, makeReviewEvent, makeSuspendCardEvent, makeUndoReviewEvent } from "../src/revlog";
import { FsrsScheduler } from "../src/scheduler";

class MemoryFile implements MarkdownReviewFile {
  constructor(
    readonly path: string,
    private markdown: string
  ) {}

  async read(): Promise<string> {
    return this.markdown;
  }

  async write(markdown: string): Promise<void> {
    this.markdown = markdown;
  }
}

describe("review engine", () => {
  it("queues new cards as due and excludes future scheduled cards", async () => {
    const scheduler = new FsrsScheduler();
    const now = new Date("2026-07-18T12:00:00.000Z");
    const reviewedAt = new Date("2026-07-18T12:00:00.000Z");
    const futureEvent = makeReviewEvent({
      deviceId: "dev-a",
      cardId: "srs-known",
      reviewedAt,
      rating: "good",
      elapsedMs: 100
    });
    const files = [
      new MemoryFile("Deck.md", ["New :: Card", "Known :: Card ^srs-known"].join("\n"))
    ];

    const queue = await buildReviewQueue({
      files,
      events: [futureEvent],
      scheduler,
      now
    });

    expect(queue.map((item) => item.card.question)).toEqual(["New"]);
  });

  it("writes a block id, appends a review event, and advances state", async () => {
    const scheduler = new FsrsScheduler();
    const file = new MemoryFile("Deck.md", "Q :: A");
    const [item] = await buildReviewQueue({
      files: [file],
      events: [],
      scheduler,
      now: new Date("2026-07-18T12:00:00.000Z")
    });
    const appended: unknown[] = [];

    const result = await reviewQueueItem({
      file,
      item,
      rating: "good",
      scheduler,
      logStore: {
        append: async (event) => {
          appended.push(event);
        }
      },
      deviceId: "dev-a",
      now: new Date("2026-07-18T12:01:00.000Z"),
      elapsedMs: 1200,
      makeBlockId: () => "srs-new",
      nonce: "test"
    });

    await expect(file.read()).resolves.toBe("Q :: A ^srs-new");
    expect(result.markdownChanged).toBe(true);
    expect(result.cardId).toBe("srs-new");
    expect(result.state.reps).toBe(1);
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({
      id: "dev-a:2026-07-18T12:01:00.000Z:srs-new:test",
      rating: "good"
    });
  });

  it("does not rewrite markdown for already identified cards", async () => {
    const scheduler = new FsrsScheduler();
    const file = new MemoryFile("Deck.md", "Q :: A ^srs-existing");
    const [item] = await buildReviewQueue({
      files: [file],
      events: [],
      scheduler,
      now: new Date("2026-07-18T12:00:00.000Z")
    });

    const result = await reviewQueueItem({
      file,
      item,
      rating: "hard",
      scheduler,
      logStore: { append: async () => undefined },
      deviceId: "dev-a",
      now: new Date("2026-07-18T12:01:00.000Z"),
      elapsedMs: 1200,
      makeBlockId: () => "srs-new"
    });

    await expect(file.read()).resolves.toBe("Q :: A ^srs-existing");
    expect(result.markdownChanged).toBe(false);
    expect(result.cardId).toBe("srs-existing");
  });

  it("excludes disabled folder decks recursively", async () => {
    const scheduler = new FsrsScheduler();
    const queue = await buildReviewQueue({
      files: [
        new MemoryFile("Languages/French.md", "bonjour :: hello"),
        new MemoryFile("Languages/Spanish.md", "hola :: hello"),
        new MemoryFile("Math.md", "one :: two")
      ],
      events: [],
      folderSettings: [
        {
          deckPath: "Languages",
          enabled: false,
          updatedAt: "2026-07-18T12:00:00.000Z"
        }
      ],
      scheduler,
      now: new Date("2026-07-18T12:00:00.000Z")
    });

    expect(queue.map((item) => item.card.filePath)).toEqual(["Math.md"]);
  });

  it("can include disabled deck cards for statistics without enabling review", async () => {
    const scheduler = new FsrsScheduler();
    const folderSettings = [
      {
        deckPath: "Languages",
        enabled: false,
        updatedAt: "2026-07-18T12:00:00.000Z"
      }
    ];
    const items = await buildQueueItems({
      files: [
        new MemoryFile("Languages/French.md", "bonjour :: hello"),
        new MemoryFile("Math.md", "one :: two")
      ],
      events: [],
      folderSettings,
      scheduler,
      now: new Date("2026-07-18T12:00:00.000Z"),
      includeDisabledDecks: true
    });

    expect(items.map((item) => item.card.filePath)).toEqual(["Languages/French.md", "Math.md"]);
    expect(isDeckEnabledBySettings("Languages/French", folderSettings)).toBe(false);
  });

  it("excludes buried and suspended cards", async () => {
    const scheduler = new FsrsScheduler();
    const now = new Date("2026-07-18T12:00:00.000Z");
    const events = [
      makeBuryCardEvent({
        deviceId: "dev-a",
        cardId: "srs-buried",
        createdAt: now,
        buriedUntil: new Date("2026-07-19T00:00:00.000Z")
      }),
      makeSuspendCardEvent({
        deviceId: "dev-a",
        cardId: "srs-suspended",
        createdAt: now,
        suspended: true
      })
    ];

    const queue = await buildReviewQueue({
      files: [
        new MemoryFile("Deck.md", [
          "Buried :: A ^srs-buried",
          "Suspended :: A ^srs-suspended",
          "Active :: A ^srs-active"
        ].join("\n"))
      ],
      events,
      scheduler,
      now
    });

    expect(queue.map((item) => item.card.question)).toEqual(["Active"]);
  });

  it("undoes a review by excluding the target event from replay", async () => {
    const scheduler = new FsrsScheduler();
    const file = new MemoryFile("Deck.md", "Q :: A");
    const now = new Date("2026-07-18T12:00:00.000Z");
    const [item] = await buildReviewQueue({ files: [file], events: [], scheduler, now });
    const events: unknown[] = [];
    const review = await reviewQueueItem({
      file,
      item,
      rating: "good",
      scheduler,
      logStore: {
        append: async (event) => {
          events.push(event);
        }
      },
      deviceId: "dev-a",
      now,
      elapsedMs: 100,
      makeBlockId: () => "srs-undo",
      nonce: "review"
    });

    await undoReview({
      review,
      logStore: {
        append: async (event) => {
          events.push(event);
        }
      },
      deviceId: "dev-a",
      now: new Date("2026-07-18T12:01:00.000Z"),
      nonce: "undo"
    });

    const queue = await buildReviewQueue({
      files: [file],
      events: events as never,
      scheduler,
      now: new Date("2026-07-18T12:02:00.000Z")
    });

    expect(queue).toHaveLength(1);
    expect(queue[0].state.reps).toBe(0);
  });

  it("finds the latest active review and ignores undone reviews", () => {
    const first = makeReviewEvent({
      deviceId: "dev-a",
      cardId: "srs-one",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "good",
      elapsedMs: 100,
      nonce: "first"
    });
    const latestUndone = makeReviewEvent({
      deviceId: "dev-a",
      cardId: "srs-two",
      reviewedAt: new Date("2026-07-18T12:05:00.000Z"),
      rating: "easy",
      elapsedMs: 100,
      nonce: "latest"
    });
    const undoLatest = makeUndoReviewEvent({
      deviceId: "dev-a",
      cardId: latestUndone.cardId,
      createdAt: new Date("2026-07-18T12:06:00.000Z"),
      reviewEventId: latestUndone.id,
      nonce: "undo"
    });

    expect(latestActiveReviewEvent([latestUndone, first, undoLatest])).toEqual(first);
  });

  it("undoes a persisted review event without in-memory review history", async () => {
    const scheduler = new FsrsScheduler();
    const file = new MemoryFile("Deck.md", "Q :: A ^srs-persisted");
    const review = makeReviewEvent({
      deviceId: "dev-a",
      cardId: "srs-persisted",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "good",
      elapsedMs: 100,
      nonce: "review"
    });
    const events: RevlogEvent[] = [review];

    await undoReviewEvent({
      reviewEvent: review,
      logStore: {
        append: async (event) => {
          events.push(event);
        }
      },
      deviceId: "dev-a",
      now: new Date("2026-07-18T12:01:00.000Z"),
      nonce: "undo"
    });

    const queue = await buildReviewQueue({
      files: [file],
      events,
      scheduler,
      now: new Date("2026-07-18T12:02:00.000Z")
    });

    expect(queue).toHaveLength(1);
    expect(queue[0].state.reps).toBe(0);
  });

  it("writes block ids before burying and suspending new cards", async () => {
    const scheduler = new FsrsScheduler();
    const file = new MemoryFile("Deck.md", "Q :: A");
    const [item] = await buildReviewQueue({
      files: [file],
      events: [],
      scheduler,
      now: new Date("2026-07-18T12:00:00.000Z")
    });
    const events: unknown[] = [];

    const bury = await buryQueueItem({
      file,
      item,
      logStore: {
        append: async (event) => {
          events.push(event);
        }
      },
      deviceId: "dev-a",
      now: new Date("2026-07-18T12:00:00.000Z"),
      buriedUntil: new Date("2026-07-19T00:00:00.000Z"),
      makeBlockId: () => "srs-control",
      nonce: "bury"
    });
    const identified = (await buildReviewQueue({
      files: [file],
      events: events as never,
      scheduler,
      now: new Date("2026-07-19T00:00:00.000Z")
    }))[0];
    await suspendQueueItem({
      file,
      item: identified,
      logStore: {
        append: async (event) => {
          events.push(event);
        }
      },
      deviceId: "dev-a",
      now: new Date("2026-07-19T00:00:00.000Z"),
      suspended: true,
      nonce: "suspend"
    });

    await expect(file.read()).resolves.toBe("Q :: A ^srs-control");
    expect(bury).toMatchObject({ cardId: "srs-control", markdownChanged: true });
    expect(events).toHaveLength(2);
  });
});
