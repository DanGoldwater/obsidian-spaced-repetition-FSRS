import { describe, expect, it } from "vitest";
import { FsrsScheduler } from "../src/scheduler";
import { makeReviewEvent } from "../src/revlog";

describe("FsrsScheduler", () => {
  it("advances a new card through a review event", () => {
    const scheduler = new FsrsScheduler();
    const createdAt = new Date("2026-07-18T10:00:00.000Z");
    const event = makeReviewEvent({
      deviceId: "device-a",
      cardId: "srs-1",
      reviewedAt: createdAt,
      rating: "good",
      elapsedMs: 2500
    });

    const card = scheduler.replay(createdAt, [event]);

    expect(card.reps).toBe(1);
    expect(card.lastReview).toBe(createdAt.toISOString());
    expect(new Date(card.due).getTime()).toBeGreaterThan(createdAt.getTime());
  });

  it("uses desired retention when scheduling review intervals", () => {
    const lowRetention = new FsrsScheduler({ requestRetention: 0.8 });
    const highRetention = new FsrsScheduler({ requestRetention: 0.95 });
    const createdAt = new Date("2026-07-18T10:00:00.000Z");
    const secondReviewAt = new Date("2026-07-19T10:00:00.000Z");
    const events = [
      makeReviewEvent({
        deviceId: "device-a",
        cardId: "srs-1",
        reviewedAt: createdAt,
        rating: "easy",
        elapsedMs: 1000,
        nonce: "first"
      }),
      makeReviewEvent({
        deviceId: "device-a",
        cardId: "srs-1",
        reviewedAt: secondReviewAt,
        rating: "easy",
        elapsedMs: 1000,
        nonce: "second"
      })
    ];

    const lowDue = new Date(lowRetention.replay(createdAt, events).due).getTime();
    const highDue = new Date(highRetention.replay(createdAt, events).due).getTime();

    expect(highDue).toBeLessThanOrEqual(lowDue);
  });
});
