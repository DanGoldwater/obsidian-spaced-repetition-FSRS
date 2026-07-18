import type { ParsedCard } from "./domain";

export function makeBlockId(randomBytes: () => Uint8Array = defaultRandomBytes): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  const bytes = randomBytes();
  let body = "";
  for (const byte of bytes) {
    body += alphabet[byte % alphabet.length];
  }
  return `srs-${body}`;
}

export function ensureCardBlockId(
  markdown: string,
  card: ParsedCard,
  id: string = makeBlockId()
): { markdown: string; id: string; changed: boolean } {
  if (card.blockId) return { markdown, id: card.blockId, changed: false };

  const lines = markdown.split(/\r?\n/);
  if (!lines[card.endLine]) {
    throw new Error(`Cannot attach block id at missing line ${card.endLine}`);
  }

  lines[card.endLine] = `${lines[card.endLine].trimEnd()} ^${id}`;
  return {
    markdown: lines.join("\n"),
    id,
    changed: true
  };
}

export function schedulableCardId(card: ParsedCard, blockId: string): string {
  if (card.kind === "cloze") {
    return `${blockId}#cloze-${card.clozeIndex ?? 1}`;
  }
  if (card.kind === "reversed") {
    return `${blockId}#reverse`;
  }
  return blockId;
}

function defaultRandomBytes(): Uint8Array {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return bytes;
}
