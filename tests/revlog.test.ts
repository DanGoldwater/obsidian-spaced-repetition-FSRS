import { describe, expect, it } from "vitest";
import {
  makeBuryCardEvent,
  makeReviewEvent,
  makeSuspendCardEvent,
  makeUndoReviewEvent,
  mergeEvents,
  parseJsonlEvents,
  parseJsonlEventsTolerant,
  serializeEvent
} from "../src/revlog";

describe("revlog", () => {
  it("round-trips JSONL events", () => {
    const event = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T10:00:00.000Z"),
      rating: "good",
      elapsedMs: 1200
    });

    expect(parseJsonlEvents(serializeEvent(event))).toEqual([event]);
  });

  it("dedupes by event id and sorts by review time", () => {
    const first = makeReviewEvent({
      deviceId: "a",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T09:00:00.000Z"),
      rating: "hard",
      elapsedMs: 100
    });
    const second = makeReviewEvent({
      deviceId: "b",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T10:00:00.000Z"),
      rating: "easy",
      elapsedMs: 100
    });

    expect(mergeEvents([[second], [first, second]])).toEqual([first, second]);
  });

  it("round-trips control events", () => {
    const now = new Date("2026-07-18T12:00:00.000Z");
    const events = [
      makeUndoReviewEvent({
        deviceId: "device-a",
        cardId: "srs-1",
        createdAt: now,
        reviewEventId: "review-1"
      }),
      makeBuryCardEvent({
        deviceId: "device-a",
        cardId: "srs-1",
        createdAt: now,
        buriedUntil: new Date("2026-07-19T00:00:00.000Z")
      }),
      makeSuspendCardEvent({
        deviceId: "device-a",
        cardId: "srs-1",
        createdAt: now,
        suspended: true
      })
    ];

    expect(parseJsonlEvents(events.map(serializeEvent).join(""))).toEqual(events);
  });

  it("can parse valid JSONL lines while reporting invalid lines", () => {
    const event = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-1",
      reviewedAt: new Date("2026-07-18T10:00:00.000Z"),
      rating: "good",
      elapsedMs: 1200
    });

    const result = parseJsonlEventsTolerant(`${serializeEvent(event)}not-json\n`);

    expect(result.events).toEqual([event]);
    expect(result.invalidLines).toMatchObject([{ lineNumber: 2, line: "not-json" }]);
  });
});
