import { describe, expect, it } from "vitest";
import { parseCards } from "../src/cardParser";
import { ensureCardBlockId, makeBlockId, schedulableCardId } from "../src/cardIdentity";

describe("card identity", () => {
  it("generates Obsidian-safe srs block ids", () => {
    const id = makeBlockId(() => new Uint8Array([0, 1, 2, 35]));
    expect(id).toBe("srs-012z");
  });

  it("attaches missing ids to single-line cards", () => {
    const markdown = "Q :: A";
    const card = parseCards(markdown, { filePath: "Deck.md" })[0];
    const result = ensureCardBlockId(markdown, card, "srs-test");

    expect(result).toEqual({
      markdown: "Q :: A ^srs-test",
      id: "srs-test",
      changed: true
    });
  });

  it("attaches missing ids to the last answer line of multiline cards", () => {
    const markdown = ["Q", "::", "A"].join("\n");
    const card = parseCards(markdown, { filePath: "Deck.md" })[0];
    const result = ensureCardBlockId(markdown, card, "srs-block");

    expect(result.markdown).toBe(["Q", "::", "A ^srs-block"].join("\n"));
  });

  it("leaves existing ids intact", () => {
    const markdown = "Q :: A ^srs-old";
    const card = parseCards(markdown, { filePath: "Deck.md" })[0];
    const result = ensureCardBlockId(markdown, card, "srs-new");

    expect(result).toEqual({ markdown, id: "srs-old", changed: false });
  });

  it("derives distinct schedulable ids from one block id", () => {
    const [forward, reverse] = parseCards("Q ::: A ^srs-two-way", { filePath: "Deck.md" });
    const [firstCloze, secondCloze] = parseCards("{{one}} and {{two}} :: A ^srs-cloze", {
      filePath: "Deck.md"
    });

    expect(schedulableCardId(forward, "srs-two-way")).toBe("srs-two-way");
    expect(schedulableCardId(reverse, "srs-two-way")).toBe("srs-two-way#reverse");
    expect(schedulableCardId(firstCloze, "srs-cloze")).toBe("srs-cloze#cloze-1");
    expect(schedulableCardId(secondCloze, "srs-cloze")).toBe("srs-cloze#cloze-2");
  });
});
