import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import type { MarkdownReviewFile } from "../src/reviewEngine";
import { makeBuryCardEvent, makeReviewEvent, makeSuspendCardEvent, makeUndoReviewEvent } from "../src/revlog";
import { FsrsScheduler } from "../src/scheduler";
import { SqliteCache } from "../src/sqliteCache";

class MemoryFile implements Pick<MarkdownReviewFile, "path" | "read"> {
  constructor(
    readonly path: string,
    private readonly markdown: string
  ) {}

  async read(): Promise<string> {
    return this.markdown;
  }
}

async function createCache(): Promise<SqliteCache> {
  const SQL = await initSqlJs({
    locateFile: (file) => `node_modules/sql.js/dist/${file}`
  });
  return SqliteCache.create(SQL);
}

describe("SqliteCache", () => {
  it("rebuilds cards and returns due rows in due order", async () => {
    const cache = await createCache();
    const scheduler = new FsrsScheduler();
    const now = new Date("2026-07-18T12:00:00.000Z");

    await cache.rebuild({
      files: [
        new MemoryFile("B.md", "Beta :: Answer"),
        new MemoryFile("A.md", "Alpha :: Answer")
      ],
      events: [],
      scheduler,
      now
    });

    expect(cache.dueCards(now).map((row) => row.question)).toEqual(["Alpha", "Beta"]);
    cache.close();
  });

  it("stores reviewed cards with FSRS state and review rows", async () => {
    const cache = await createCache();
    const scheduler = new FsrsScheduler();
    const reviewedAt = new Date("2026-07-18T12:00:00.000Z");
    const now = new Date("2026-07-18T12:01:00.000Z");
    const event = makeReviewEvent({
      deviceId: "dev-a",
      cardId: "srs-known",
      reviewedAt,
      rating: "good",
      elapsedMs: 900
    });

    await cache.rebuild({
      files: [new MemoryFile("Deck.md", "Known :: Answer ^srs-known")],
      events: [event],
      scheduler,
      now
    });

    const rows = cache.dueCards(new Date("9999-01-01T00:00:00.000Z"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "srs-known",
      filePath: "Deck.md",
      reps: 1,
      state: "learning"
    });
    expect(rows[0].dueMs).toBeGreaterThan(reviewedAt.getTime());
    cache.close();
  });

  it("keeps identified cards with no reviews due now", async () => {
    const cache = await createCache();
    const now = new Date("2026-07-18T12:00:00.000Z");

    await cache.rebuild({
      files: [new MemoryFile("Deck.md", "Identified :: New ^srs-existing")],
      events: [],
      scheduler: new FsrsScheduler(),
      now
    });

    expect(cache.dueCards(now)).toMatchObject([
      {
        id: "srs-existing",
        question: "Identified",
        reps: 0,
        state: "new"
      }
    ]);
    cache.close();
  });

  it("can export and reopen the sqlite image", async () => {
    const SQL = await initSqlJs({
      locateFile: (file) => `node_modules/sql.js/dist/${file}`
    });
    const cache = SqliteCache.create(SQL);
    const now = new Date("2026-07-18T12:00:00.000Z");

    await cache.rebuild({
      files: [new MemoryFile("Deck.md", "Q :: A")],
      events: [],
      scheduler: new FsrsScheduler(),
      now
    });
    const bytes = cache.export();
    cache.close();

    const reopened = SqliteCache.create(SQL, bytes);
    expect(reopened.dueCards(now).map((row) => row.question)).toEqual(["Q"]);
    reopened.close();
  });

  it("filters due cards by disabled folder settings", async () => {
    const cache = await createCache();
    const now = new Date("2026-07-18T12:00:00.000Z");

    await cache.rebuild({
      files: [
        new MemoryFile("Languages/French.md", "bonjour :: hello"),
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
      scheduler: new FsrsScheduler(),
      now
    });

    expect(cache.dueCards(now).map((row) => row.filePath)).toEqual(["Math.md"]);
    cache.close();
  });

  it("filters suspended and currently buried cards", async () => {
    const cache = await createCache();
    const now = new Date("2026-07-18T12:00:00.000Z");

    await cache.rebuild({
      files: [
        new MemoryFile("Deck.md", [
          "Buried :: A ^srs-buried",
          "Suspended :: A ^srs-suspended",
          "Active :: A ^srs-active"
        ].join("\n"))
      ],
      events: [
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
      ],
      scheduler: new FsrsScheduler(),
      now
    });

    expect(cache.dueCards(now).map((row) => row.id)).toEqual(["srs-active"]);
    cache.close();
  });

  it("rebuilds reviewed state without undone review events", async () => {
    const cache = await createCache();
    const reviewedAt = new Date("2026-07-18T12:00:00.000Z");
    const review = makeReviewEvent({
      deviceId: "dev-a",
      cardId: "srs-known",
      reviewedAt,
      rating: "good",
      elapsedMs: 100
    });

    await cache.rebuild({
      files: [new MemoryFile("Deck.md", "Known :: Answer ^srs-known")],
      events: [
        review,
        makeUndoReviewEvent({
          deviceId: "dev-a",
          cardId: "srs-known",
          createdAt: new Date("2026-07-18T12:01:00.000Z"),
          reviewEventId: review.id
        })
      ],
      scheduler: new FsrsScheduler(),
      now: new Date("2026-07-18T12:02:00.000Z")
    });

    expect(cache.dueCards(new Date("2026-07-18T12:02:00.000Z"))).toMatchObject([
      { id: "srs-known", reps: 0, state: "new" }
    ]);
    cache.close();
  });

  it("tracks review history whose card id is no longer present in markdown", async () => {
    const cache = await createCache();
    const reviewedAt = new Date("2026-07-18T12:00:00.000Z");
    const buriedUntil = new Date("2026-07-19T00:00:00.000Z");
    const review = makeReviewEvent({
      deviceId: "dev-a",
      cardId: "srs-missing",
      reviewedAt,
      rating: "good",
      elapsedMs: 100
    });

    await cache.rebuild({
      files: [new MemoryFile("Deck.md", "Present :: Answer ^srs-present")],
      events: [
        review,
        makeBuryCardEvent({
          deviceId: "dev-a",
          cardId: "srs-missing",
          createdAt: new Date("2026-07-18T12:01:00.000Z"),
          buriedUntil
        }),
        makeSuspendCardEvent({
          deviceId: "dev-a",
          cardId: "srs-missing",
          createdAt: new Date("2026-07-18T12:02:00.000Z"),
          suspended: true
        })
      ],
      scheduler: new FsrsScheduler(),
      now: new Date("2026-07-18T12:03:00.000Z")
    });

    expect(cache.orphanCards()).toEqual([
      {
        cardId: "srs-missing",
        reviewCount: 1,
        latestReviewedAtMs: reviewedAt.getTime(),
        buriedUntilMs: buriedUntil.getTime(),
        suspended: true
      }
    ]);
    cache.close();
  });

  it("does not mark present reviewed cards as orphans", async () => {
    const cache = await createCache();
    const review = makeReviewEvent({
      deviceId: "dev-a",
      cardId: "srs-present",
      reviewedAt: new Date("2026-07-18T12:00:00.000Z"),
      rating: "good",
      elapsedMs: 100
    });

    await cache.rebuild({
      files: [new MemoryFile("Deck.md", "Present :: Answer ^srs-present")],
      events: [review],
      scheduler: new FsrsScheduler(),
      now: new Date("2026-07-18T12:01:00.000Z")
    });

    expect(cache.orphanCards()).toEqual([]);
    cache.close();
  });
});
