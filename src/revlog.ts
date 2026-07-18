import type {
  BuryCardEvent,
  ReviewEvent,
  ReviewRating,
  RevlogEvent,
  SuspendCardEvent,
  UndoReviewEvent
} from "./domain";

const RATINGS: readonly ReviewRating[] = ["again", "hard", "good", "easy"];

export function serializeEvent(event: RevlogEvent): string {
  return `${JSON.stringify(event)}\n`;
}

export function parseJsonlEvents(jsonl: string): RevlogEvent[] {
  return jsonl
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => validateEvent(JSON.parse(line) as unknown));
}

export interface ParsedJsonlEventsResult {
  events: RevlogEvent[];
  invalidLines: { lineNumber: number; line: string; reason: string }[];
}

export function parseJsonlEventsTolerant(jsonl: string): ParsedJsonlEventsResult {
  const events: RevlogEvent[] = [];
  const invalidLines: ParsedJsonlEventsResult["invalidLines"] = [];
  const lines = jsonl.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    try {
      events.push(validateEvent(JSON.parse(line) as unknown));
    } catch (error) {
      invalidLines.push({
        lineNumber: index + 1,
        line,
        reason: error instanceof Error ? error.message : String(error)
      });
    }
  }

  return { events, invalidLines };
}

export function mergeEvents(logs: readonly RevlogEvent[][]): RevlogEvent[] {
  const byId = new Map<string, RevlogEvent>();
  for (const log of logs) {
    for (const event of log) {
      byId.set(event.id, event);
    }
  }
  return [...byId.values()].sort((left, right) => {
    const byTime = eventTime(left).localeCompare(eventTime(right));
    return byTime === 0 ? left.id.localeCompare(right.id) : byTime;
  });
}

export function makeReviewEvent(input: {
  deviceId: string;
  cardId: string;
  reviewedAt: Date;
  rating: ReviewRating;
  elapsedMs: number;
  nonce?: string;
}): ReviewEvent {
  const stamp = input.reviewedAt.toISOString();
  return {
    id: `${input.deviceId}:${stamp}:${input.cardId}:${input.nonce ?? "0"}`,
    type: "review",
    version: 1,
    deviceId: input.deviceId,
    cardId: input.cardId,
    createdAt: stamp,
    reviewedAt: stamp,
    rating: input.rating,
    elapsedMs: input.elapsedMs
  };
}

export function makeUndoReviewEvent(input: {
  deviceId: string;
  cardId: string;
  createdAt: Date;
  reviewEventId: string;
  nonce?: string;
}): UndoReviewEvent {
  const stamp = input.createdAt.toISOString();
  return {
    id: `${input.deviceId}:${stamp}:${input.cardId}:undo:${input.nonce ?? "0"}`,
    type: "undo-review",
    version: 1,
    deviceId: input.deviceId,
    cardId: input.cardId,
    createdAt: stamp,
    reviewEventId: input.reviewEventId
  };
}

export function makeBuryCardEvent(input: {
  deviceId: string;
  cardId: string;
  createdAt: Date;
  buriedUntil: Date;
  nonce?: string;
}): BuryCardEvent {
  const stamp = input.createdAt.toISOString();
  return {
    id: `${input.deviceId}:${stamp}:${input.cardId}:bury:${input.nonce ?? "0"}`,
    type: "bury-card",
    version: 1,
    deviceId: input.deviceId,
    cardId: input.cardId,
    createdAt: stamp,
    buriedUntil: input.buriedUntil.toISOString()
  };
}

export function makeSuspendCardEvent(input: {
  deviceId: string;
  cardId: string;
  createdAt: Date;
  suspended: boolean;
  nonce?: string;
}): SuspendCardEvent {
  const stamp = input.createdAt.toISOString();
  return {
    id: `${input.deviceId}:${stamp}:${input.cardId}:suspend:${input.nonce ?? "0"}`,
    type: "suspend-card",
    version: 1,
    deviceId: input.deviceId,
    cardId: input.cardId,
    createdAt: stamp,
    suspended: input.suspended
  };
}

function validateEvent(value: unknown): RevlogEvent {
  if (!isRecord(value)) throw new Error("Review event must be an object");
  if (
    value.type !== "review" &&
    value.type !== "undo-review" &&
    value.type !== "bury-card" &&
    value.type !== "suspend-card"
  ) {
    throw new Error("Unsupported event type");
  }
  if (value.version !== 1) throw new Error("Unsupported event version");
  if (typeof value.id !== "string" || value.id.length === 0) throw new Error("Missing event id");
  if (typeof value.deviceId !== "string" || value.deviceId.length === 0) throw new Error("Missing device id");
  if (typeof value.cardId !== "string" || value.cardId.length === 0) throw new Error("Missing card id");
  const createdAt = typeof value.createdAt === "string" ? value.createdAt : value.reviewedAt;
  if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) {
    throw new Error("Invalid event timestamp");
  }

  if (value.type === "review") {
    const reviewedAt = typeof value.reviewedAt === "string" ? value.reviewedAt : createdAt;
    if (Number.isNaN(Date.parse(reviewedAt))) throw new Error("Invalid review timestamp");
    if (!RATINGS.includes(value.rating as ReviewRating)) throw new Error("Invalid review rating");
    if (typeof value.elapsedMs !== "number" || value.elapsedMs < 0) throw new Error("Invalid elapsed time");
    return {
      id: value.id,
      type: "review",
      version: 1,
      deviceId: value.deviceId,
      cardId: value.cardId,
      createdAt,
      reviewedAt,
      rating: value.rating as ReviewRating,
      elapsedMs: value.elapsedMs
    };
  }

  if (value.type === "undo-review") {
    if (typeof value.reviewEventId !== "string" || value.reviewEventId.length === 0) {
      throw new Error("Missing review event id");
    }
    return {
      id: value.id,
      type: "undo-review",
      version: 1,
      deviceId: value.deviceId,
      cardId: value.cardId,
      createdAt,
      reviewEventId: value.reviewEventId
    };
  }

  if (value.type === "bury-card") {
    if (typeof value.buriedUntil !== "string" || Number.isNaN(Date.parse(value.buriedUntil))) {
      throw new Error("Invalid buried-until timestamp");
    }
    return {
      id: value.id,
      type: "bury-card",
      version: 1,
      deviceId: value.deviceId,
      cardId: value.cardId,
      createdAt,
      buriedUntil: value.buriedUntil
    };
  }

  if (typeof value.suspended !== "boolean") throw new Error("Invalid suspended state");
  return {
    id: value.id,
    type: "suspend-card",
    version: 1,
    deviceId: value.deviceId,
    cardId: value.cardId,
    createdAt,
    suspended: value.suspended
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function eventTime(event: RevlogEvent): string {
  return event.type === "review" ? event.reviewedAt : event.createdAt;
}
