import { parseCards } from "./cardParser";
import type { ParsedCard } from "./domain";

export interface MarkdownFileSource {
  path: string;
  read(): Promise<string>;
}

export interface VaultIndex {
  cards: ParsedCard[];
  byDeck: Map<string, ParsedCard[]>;
}

export function isReviewLogPath(path: string, reviewLogFolder: string): boolean {
  const normalizedPath = normalizeVaultPath(path);
  const normalizedFolder = normalizeVaultPath(reviewLogFolder);
  return normalizedPath === normalizedFolder || normalizedPath.startsWith(`${normalizedFolder}/`);
}

export function isMarkdownReviewPath(path: string, reviewLogFolder: string): boolean {
  return normalizeVaultPath(path).endsWith(".md") && !isReviewLogPath(path, reviewLogFolder);
}

export function shouldInvalidateReviewCache(path: string, reviewLogFolder: string): boolean {
  return isMarkdownReviewPath(path, reviewLogFolder) || isReviewLogPath(path, reviewLogFolder);
}

export async function indexMarkdownFiles(files: readonly MarkdownFileSource[]): Promise<VaultIndex> {
  const cards: ParsedCard[] = [];
  for (const file of files) {
    cards.push(...parseCards(await file.read(), { filePath: file.path }));
  }

  const byDeck = new Map<string, ParsedCard[]>();
  for (const card of cards) {
    const deckCards = byDeck.get(card.deckPath) ?? [];
    deckCards.push(card);
    byDeck.set(card.deckPath, deckCards);
  }

  return { cards, byDeck };
}

function normalizeVaultPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}
