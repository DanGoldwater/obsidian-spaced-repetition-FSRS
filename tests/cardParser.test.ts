import { describe, expect, it } from "vitest";
import { parseCards } from "../src/cardParser";

describe("parseCards", () => {
  it("parses single-line cards and preserves folder deck path", () => {
    const cards = parseCards("Capital of France :: Paris ^srs-abc", {
      filePath: "Geography/Europe.md"
    });

    expect(cards).toMatchObject([
      {
        id: "srs-abc",
        kind: "basic",
        deckPath: "Geography",
        question: "Capital of France",
        answer: "Paris",
        startLine: 0,
        endLine: 0
      }
    ]);
  });

  it("parses multiline cards using a delimiter line", () => {
    const cards = parseCards(
      ["What does FSRS store?", "::", "Stability", "Difficulty ^srs-state"].join("\n"),
      { filePath: "SRS.md" }
    );

    expect(cards).toMatchObject([
      {
        id: "srs-state",
        question: "What does FSRS store?",
        answer: "Stability\nDifficulty",
        startLine: 0,
        endLine: 3
      }
    ]);
  });

  it("creates one cloze card per cloze", () => {
    const cards = parseCards("FSRS tracks {{stability}} and {{difficulty}} :: memory state", {
      filePath: "SRS.md"
    });

    expect(cards).toHaveLength(2);
    expect(cards.map((card) => card.answer)).toEqual(["stability", "difficulty"]);
    expect(cards[0].question).toBe("FSRS tracks {{...}} and difficulty");
    expect(cards[1].question).toBe("FSRS tracks stability and {{...}}");
  });

  it("supports cloze hints", () => {
    const cards = parseCards("The capital is {{Paris::city}} :: geography", {
      filePath: "SRS.md"
    });

    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      kind: "cloze",
      question: "The capital is {{city}}",
      answer: "Paris"
    });
  });

  it("does not create cloze cards from escaped cloze openers", () => {
    const cards = parseCards("Use \\{{braces}} literally :: answer", {
      filePath: "Syntax.md"
    });

    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      kind: "basic",
      question: "Use {{braces}} literally",
      answer: "answer"
    });
  });

  it("derives distinct ids for multiple cards from one block id", () => {
    const reversed = parseCards("front ::: back ^srs-two-way", {
      filePath: "Deck.md"
    });
    const clozes = parseCards("{{one}} then {{one}} :: repeated ^srs-repeat", {
      filePath: "Deck.md"
    });

    expect(reversed.map((card) => card.id)).toEqual(["srs-two-way", "srs-two-way#reverse"]);
    expect(clozes.map((card) => card.id)).toEqual(["srs-repeat#cloze-1", "srs-repeat#cloze-2"]);
    expect(clozes.map((card) => card.question)).toEqual(["{{...}} then one", "one then {{...}}"]);
  });

  it("does not split escaped delimiters", () => {
    const cards = parseCards("Use \\:: literally :: answer", {
      filePath: "Syntax.md"
    });

    expect(cards[0].question).toBe("Use :: literally");
  });

  it("parses reversed cards with triple-colon delimiters", () => {
    const cards = parseCards("front ::: back", {
      filePath: "Deck.md"
    });

    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ kind: "basic", question: "front", answer: "back" });
    expect(cards[1]).toMatchObject({ kind: "reversed", question: "back", answer: "front" });
  });

  it("ignores delimiters inside fenced code blocks", () => {
    const cards = parseCards(["```", "not :: a card", "```", "real :: card"].join("\n"), {
      filePath: "Deck.md"
    });

    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ question: "real", answer: "card" });
  });

  it("parses multiline reversed cards as forward and reverse cards", () => {
    const cards = parseCards(["front", ":::", "back ^srs-both"].join("\n"), {
      filePath: "Deck.md"
    });

    expect(cards).toHaveLength(2);
    expect(cards.map((card) => card.id)).toEqual(["srs-both", "srs-both#reverse"]);
    expect(cards[0]).toMatchObject({ kind: "basic", question: "front", answer: "back" });
    expect(cards[1]).toMatchObject({ kind: "reversed", question: "back", answer: "front" });
  });

  it("keeps blank lines inside fenced code answers for multiline cards", () => {
    const cards = parseCards(
      ["What prints a blank line?", "::", "```ts", "console.log();", "", "console.log(1);", "```", "^srs-code"].join("\n"),
      { filePath: "Code.md" }
    );

    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: "srs-code",
      answer: ["```ts", "console.log();", "", "console.log(1);", "```"].join("\n")
    });
  });
});
