import { describe, expect, it } from "vitest";
import { buildDeckStats } from "../src/deckStats";
import type { QueueItem } from "../src/reviewEngine";
import { FsrsScheduler } from "../src/scheduler";

const scheduler = new FsrsScheduler();
const now = new Date("2026-07-18T12:00:00.000Z");

function item(input: {
  deckPath: string;
  due?: boolean;
  reps?: number;
  buriedUntil?: string;
  suspended?: boolean;
}): QueueItem {
  return {
    card: {
      id: `${input.deckPath}-card`,
      blockId: `${input.deckPath}-card`,
      kind: "basic",
      filePath: input.deckPath === "/" ? "Root.md" : `${input.deckPath}/Note.md`,
      deckPath: input.deckPath,
      startLine: 0,
      endLine: 0,
      question: "Q",
      answer: "A",
      raw: "Q :: A"
    },
    state: {
      ...scheduler.empty(now),
      reps: input.reps ?? 0
    },
    due: input.due ?? true,
    reviewEvents: [],
    buriedUntil: input.buriedUntil,
    suspended: input.suspended ?? false
  };
}

describe("buildDeckStats", () => {
  it("rolls nested folder decks up to ancestors", () => {
    const stats = buildDeckStats({
      cards: [item({ deckPath: "Languages/French" }), item({ deckPath: "Languages/Spanish" })],
      now
    });

    expect(stats).toMatchObject([
      { deckPath: "/", totalCards: 2, dueCards: 2, depth: 0 },
      { deckPath: "Languages", totalCards: 2, directCards: 0, dueCards: 2, depth: 1 },
      { deckPath: "Languages/French", totalCards: 1, directCards: 1, dueCards: 1, depth: 2 },
      { deckPath: "Languages/Spanish", totalCards: 1, directCards: 1, dueCards: 1, depth: 2 }
    ]);
  });

  it("counts new, buried, suspended, and enabled state", () => {
    const stats = buildDeckStats({
      cards: [
        item({ deckPath: "Deck", due: true, reps: 0 }),
        item({
          deckPath: "Deck",
          due: false,
          reps: 2,
          buriedUntil: "2026-07-19T00:00:00.000Z"
        }),
        item({ deckPath: "Deck", due: false, reps: 1, suspended: true })
      ],
      folderSettings: [{ deckPath: "Deck", enabled: false, updatedAt: now.toISOString() }],
      now
    });

    expect(stats.find((deck) => deck.deckPath === "Deck")).toMatchObject({
      enabled: false,
      totalCards: 3,
      dueCards: 1,
      newCards: 1,
      buriedCards: 1,
      suspendedCards: 1
    });
  });

  it("identifies folders excluded by a disabled ancestor", () => {
    const stats = buildDeckStats({
      cards: [item({ deckPath: "Languages/Spanish" })],
      folderSettings: [
        { deckPath: "Languages", enabled: false, updatedAt: now.toISOString() },
        { deckPath: "Languages/Spanish", enabled: true, updatedAt: now.toISOString() }
      ],
      now
    });

    expect(stats.find((deck) => deck.deckPath === "Languages")).toMatchObject({
      enabled: false,
      explicitEnabled: false,
      disabledBy: null
    });
    expect(stats.find((deck) => deck.deckPath === "Languages/Spanish")).toMatchObject({
      enabled: false,
      explicitEnabled: true,
      disabledBy: "Languages"
    });
  });
});
