import { describe, expect, it } from "vitest";
import {
  indexMarkdownFiles,
  isMarkdownReviewPath,
  isReviewLogPath,
  shouldInvalidateReviewCache
} from "../src/vaultIndex";

describe("indexMarkdownFiles", () => {
  it("groups parsed cards by folder deck", async () => {
    const index = await indexMarkdownFiles([
      {
        path: "Languages/French.md",
        read: async () => "bonjour :: hello"
      },
      {
        path: "Languages/Spanish.md",
        read: async () => "hola :: hello"
      },
      {
        path: "Root.md",
        read: async () => "root :: card"
      }
    ]);

    expect(index.cards).toHaveLength(3);
    expect(index.byDeck.get("Languages")).toHaveLength(2);
    expect(index.byDeck.get("/")).toHaveLength(1);
  });
});

describe("vault review path helpers", () => {
  it("includes markdown files outside the review log folder", () => {
    expect(isMarkdownReviewPath("Languages/French.md", "Spaced Repetition")).toBe(true);
    expect(isMarkdownReviewPath("Root.md", "Spaced Repetition")).toBe(true);
  });

  it("excludes markdown files inside the review log folder from card indexing", () => {
    expect(isMarkdownReviewPath("Spaced Repetition/notes.md", "Spaced Repetition")).toBe(false);
    expect(isMarkdownReviewPath("/Spaced Repetition/nested/notes.md", "Spaced Repetition/")).toBe(false);
  });

  it("recognizes review log folder paths with normalized separators", () => {
    expect(isReviewLogPath("Spaced Repetition/revlog.device.jsonl", "Spaced Repetition")).toBe(true);
    expect(isReviewLogPath("Spaced Repetition\\revlog.device.jsonl", "Spaced Repetition")).toBe(true);
    expect(isReviewLogPath("Spaced Repetitions/revlog.device.jsonl", "Spaced Repetition")).toBe(false);
  });

  it("invalidates for markdown content and review logs only", () => {
    expect(shouldInvalidateReviewCache("Languages/French.md", "Spaced Repetition")).toBe(true);
    expect(shouldInvalidateReviewCache("Spaced Repetition/revlog.device.jsonl", "Spaced Repetition")).toBe(true);
    expect(shouldInvalidateReviewCache("Imported from Anki/Media/image.png", "Spaced Repetition")).toBe(false);
  });
});
