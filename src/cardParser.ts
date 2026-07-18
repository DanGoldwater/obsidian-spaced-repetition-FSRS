import type { ParsedCard } from "./domain";

const BLOCK_ID = /\s+\^([A-Za-z0-9-]+)\s*$/;

export interface ParseOptions {
  filePath: string;
}

export function deckPathForFile(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  return slash === -1 ? "/" : filePath.slice(0, slash);
}

export function parseCards(markdown: string, options: ParseOptions): ParsedCard[] {
  const lines = markdown.split(/\r?\n/);
  const cards: ParsedCard[] = [];
  let inFence = false;

  for (let index = 0; index < lines.length; index += 1) {
    if (isFence(lines[index])) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const single = parseSingleLine(lines[index], index, options.filePath);
    if (single) {
      cards.push(...expandClozes(single));
      continue;
    }

    const block = parseBlock(lines, index, options.filePath);
    if (block) {
      cards.push(...expandClozes(block.cards));
      index = block.endLine;
    }
  }

  return cards;
}

function parseSingleLine(
  line: string,
  index: number,
  filePath: string
): ParsedCard[] | null {
  const cardDelimiter = findCardDelimiter(line);
  const isReversed = cardDelimiter?.delimiter === ":::";
  const delimiter = cardDelimiter?.index ?? -1;
  if (delimiter === -1) return null;

  const question = line.slice(0, delimiter).trim();
  const answerWithId = line.slice(delimiter + (isReversed ? 3 : 2)).trim();
  const { text: answer, id } = stripBlockId(answerWithId);
  if (!question || !answer) return null;
  const blockId = id;

  const base = makeCard({
    id: blockId,
    blockId,
    filePath,
    startLine: index,
    endLine: index,
    question,
    answer: unescapeMarkup(answer),
    raw: line,
    kind: "basic"
  });

  if (!isReversed) return [base];

  return [
    base,
    makeCard({
      id: blockId ? `${blockId}#reverse` : undefined,
      blockId,
      filePath,
      startLine: index,
      endLine: index,
      question: unescapeMarkup(answer),
      answer: unescapeMarkup(question),
      raw: line,
      kind: "reversed"
    })
  ];
}

function parseBlock(
  lines: string[],
  startLine: number,
  filePath: string
): { cards: ParsedCard[]; endLine: number } | null {
  const delimiterLine = lines[startLine].trim();
  if (delimiterLine !== "::" && delimiterLine !== ":::") return null;

  let questionStart = startLine - 1;
  while (questionStart >= 0 && lines[questionStart].trim() !== "") {
    questionStart -= 1;
  }
  questionStart += 1;
  if (questionStart >= startLine) return null;

  let endLine = startLine + 1;
  let inAnswerFence = false;
  while (endLine < lines.length) {
    if (isFence(lines[endLine])) inAnswerFence = !inAnswerFence;
    if (!inAnswerFence && lines[endLine].trim() === "") break;
    endLine += 1;
  }
  const answerEnd = endLine - 1;
  if (answerEnd < startLine + 1) return null;

  const question = lines.slice(questionStart, startLine).join("\n").trim();
  const rawAnswer = lines.slice(startLine + 1, answerEnd + 1).join("\n").trim();
  const { text: answer, id } = stripBlockId(rawAnswer);
  const blockId = id;
  const raw = lines.slice(questionStart, answerEnd + 1).join("\n");
  const forward = makeCard({
    id: blockId,
    blockId,
    filePath,
    startLine: questionStart,
    endLine: answerEnd,
    question,
    answer: unescapeMarkup(answer),
    raw,
    kind: "basic"
  });

  const cards = delimiterLine === ":::"
    ? [
        forward,
        makeCard({
          id: blockId ? `${blockId}#reverse` : undefined,
          blockId,
          filePath,
          startLine: questionStart,
          endLine: answerEnd,
          question: unescapeMarkup(answer),
          answer: unescapeMarkup(question),
          raw,
          kind: "reversed"
        })
      ]
    : [forward];

  return {
    endLine: answerEnd,
    cards
  };
}

function expandClozes(cards: ParsedCard[]): ParsedCard[] {
  return cards.flatMap(expandCloze);
}

function expandCloze(card: ParsedCard): ParsedCard[] {
  const matches = findClozes(card.question);
  if (matches.length === 0) return [{ ...card, question: unescapeMarkup(card.question) }];

  return matches.map((match, index) => {
    const clozeText = unescapeMarkup(match.answer.trim());
    const question = renderClozeQuestion(card.question, index);
    return {
      ...card,
      id: card.blockId ? `${card.blockId}#cloze-${index + 1}` : undefined,
      kind: "cloze",
      clozeIndex: index + 1,
      question,
      answer: clozeText
    };
  });
}

function makeCard(input: Omit<ParsedCard, "deckPath">): ParsedCard {
  return {
    ...input,
    deckPath: deckPathForFile(input.filePath)
  };
}

function stripBlockId(text: string): { text: string; id?: string } {
  const match = text.match(BLOCK_ID);
  if (!match) return { text: text.trim() };
  return {
    text: text.slice(0, match.index).trim(),
    id: match[1]
  };
}

function findUnescapedDelimiter(text: string, delimiter: string): number {
  return findUnescapedDelimiterFrom(text, delimiter, 0);
}

function findCardDelimiter(text: string): { index: number; delimiter: "::" | ":::" } | null {
  let inCloze = false;
  for (let index = 0; index < text.length; index += 1) {
    if (!inCloze && text.startsWith("{{", index) && text[index - 1] !== "\\") {
      inCloze = true;
      index += 1;
      continue;
    }
    if (inCloze && text.startsWith("}}", index) && text[index - 1] !== "\\") {
      inCloze = false;
      index += 1;
      continue;
    }
    if (inCloze) continue;
    if (text.startsWith(":::", index) && text[index - 1] !== "\\") return { index, delimiter: ":::" };
    if (text.startsWith("::", index) && text[index - 1] !== "\\") return { index, delimiter: "::" };
  }
  return null;
}

function findUnescapedDelimiterFrom(text: string, delimiter: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    if (text.startsWith(delimiter, index) && text[index - 1] !== "\\") {
      return index;
    }
  }
  return -1;
}

function unescapeMarkup(text: string): string {
  return text.replaceAll("\\::", "::").replaceAll("\\{{", "{{");
}

function isFence(line: string): boolean {
  return line.trimStart().startsWith("```");
}

interface ClozeMatch {
  start: number;
  end: number;
  answer: string;
  hint?: string;
}

function findClozes(source: string): ClozeMatch[] {
  const matches: ClozeMatch[] = [];
  let searchFrom = 0;

  while (searchFrom < source.length) {
    const start = findUnescapedDelimiterFrom(source, "{{", searchFrom);
    if (start === -1) break;
    const endStart = findUnescapedDelimiterFrom(source, "}}", start + 2);
    if (endStart === -1) break;

    const content = source.slice(start + 2, endStart);
    const hintDelimiter = findUnescapedDelimiter(content, "::");
    matches.push({
      start,
      end: endStart + 2,
      answer: hintDelimiter === -1 ? content : content.slice(0, hintDelimiter),
      hint: hintDelimiter === -1 ? undefined : unescapeMarkup(content.slice(hintDelimiter + 2).trim())
    });
    searchFrom = endStart + 2;
  }

  return matches;
}

function renderClozeQuestion(source: string, hiddenIndex: number): string {
  const matches = findClozes(source);
  let output = "";
  let cursor = 0;

  matches.forEach((match, index) => {
    output += source.slice(cursor, match.start);
    output += index === hiddenIndex ? `{{${match.hint ?? "..."}}}` : unescapeMarkup(match.answer.trim());
    cursor = match.end;
  });

  return unescapeMarkup(output + source.slice(cursor));
}
