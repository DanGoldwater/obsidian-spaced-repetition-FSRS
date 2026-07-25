import type { FolderSetting } from "./domain";
import type { QueueItem } from "./reviewEngine";

export interface DeckStats {
  deckPath: string;
  depth: number;
  enabled: boolean;
  explicitEnabled: boolean | null;
  disabledBy: string | null;
  directCards: number;
  totalCards: number;
  dueCards: number;
  newCards: number;
  buriedCards: number;
  suspendedCards: number;
}

export function buildDeckStats(input: {
  cards: readonly QueueItem[];
  folderSettings?: readonly FolderSetting[];
  now: Date;
}): DeckStats[] {
  const explicitSettings = new Map(
    (input.folderSettings ?? []).map((setting) => [setting.deckPath, setting.enabled])
  );
  const byDeck = new Map<string, DeckStats>();

  for (const item of input.cards) {
    for (const deckPath of deckPathAndAncestors(item.card.deckPath)) {
      const stats = ensureDeckStats(byDeck, deckPath, explicitSettings);
      stats.totalCards += 1;
      if (deckPath === item.card.deckPath) stats.directCards += 1;
      if (item.state.reps === 0) stats.newCards += 1;
      if (item.suspended) stats.suspendedCards += 1;
      if (item.buriedUntil && new Date(item.buriedUntil).getTime() > input.now.getTime()) {
        stats.buriedCards += 1;
      }
      if (item.due) stats.dueCards += 1;
    }
  }

  for (const setting of input.folderSettings ?? []) {
    ensureDeckStats(byDeck, setting.deckPath, explicitSettings);
  }

  return [...byDeck.values()].sort((left, right) => {
    if (left.deckPath === "/") return -1;
    if (right.deckPath === "/") return 1;
    return left.deckPath.localeCompare(right.deckPath);
  });
}

function ensureDeckStats(
  byDeck: Map<string, DeckStats>,
  deckPath: string,
  explicitSettings: Map<string, boolean>
): DeckStats {
  const existing = byDeck.get(deckPath);
  if (existing) return existing;

  const stats: DeckStats = {
    deckPath,
    depth: deckDepth(deckPath),
    enabled: isDeckEnabled(deckPath, explicitSettings),
    explicitEnabled: explicitSettings.get(deckPath) ?? null,
    disabledBy: disabledAncestor(deckPath, explicitSettings),
    directCards: 0,
    totalCards: 0,
    dueCards: 0,
    newCards: 0,
    buriedCards: 0,
    suspendedCards: 0
  };
  byDeck.set(deckPath, stats);
  return stats;
}

function disabledAncestor(deckPath: string, settings: Map<string, boolean>): string | null {
  for (const path of deckPathAndAncestors(deckPath)) {
    if (path !== deckPath && settings.get(path) === false) return path;
  }
  return null;
}

function deckPathAndAncestors(deckPath: string): string[] {
  if (deckPath === "/") return ["/"];
  const parts = deckPath.split("/");
  const paths = ["/"];
  for (let index = 0; index < parts.length; index += 1) {
    paths.push(parts.slice(0, index + 1).join("/"));
  }
  return paths;
}

function deckDepth(deckPath: string): number {
  return deckPath === "/" ? 0 : deckPath.split("/").length;
}

function isDeckEnabled(deckPath: string, settings: Map<string, boolean>): boolean {
  for (const path of deckPathAndAncestors(deckPath)) {
    if (settings.get(path) === false) return false;
  }
  return true;
}
