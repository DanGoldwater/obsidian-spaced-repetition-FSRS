import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card,
  type Grade
} from "ts-fsrs";
import type { ReviewEvent, ReviewRating, SchedulerCard } from "./domain";

export interface Scheduler {
  empty(now: Date): SchedulerCard;
  review(card: SchedulerCard, event: ReviewEvent): SchedulerCard;
  replay(createdAt: Date, events: readonly ReviewEvent[]): SchedulerCard;
}

export interface FsrsSchedulerOptions {
  requestRetention?: number;
}

const ratingMap: Record<ReviewRating, Grade> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy
};

const stateToFsrs: Record<SchedulerCard["state"], State> = {
  new: State.New,
  learning: State.Learning,
  review: State.Review,
  relearning: State.Relearning
};

const stateFromFsrs: Record<State, SchedulerCard["state"]> = {
  [State.New]: "new",
  [State.Learning]: "learning",
  [State.Review]: "review",
  [State.Relearning]: "relearning"
};

export class FsrsScheduler implements Scheduler {
  private readonly engine;

  constructor(options: FsrsSchedulerOptions = {}) {
    this.engine = fsrs(generatorParameters({
      enable_fuzz: false,
      request_retention: options.requestRetention
    }));
  }

  empty(now: Date): SchedulerCard {
    return fromFsrsCard(createEmptyCard(now));
  }

  review(card: SchedulerCard, event: ReviewEvent): SchedulerCard {
    const result = this.engine.next(toFsrsCard(card), new Date(event.reviewedAt), ratingMap[event.rating]);
    return fromFsrsCard(result.card);
  }

  replay(createdAt: Date, events: readonly ReviewEvent[]): SchedulerCard {
    return events.reduce(
      (card, event) => this.review(card, event),
      this.empty(createdAt)
    );
  }
}

export function toFsrsCard(card: SchedulerCard): Card {
  return {
    due: new Date(card.due),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: card.elapsedDays,
    scheduled_days: card.scheduledDays,
    learning_steps: card.learningSteps,
    reps: card.reps,
    lapses: card.lapses,
    state: stateToFsrs[card.state],
    last_review: card.lastReview ? new Date(card.lastReview) : undefined
  };
}

export function fromFsrsCard(card: Card): SchedulerCard {
  return {
    due: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsedDays: card.elapsed_days,
    scheduledDays: card.scheduled_days,
    learningSteps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: stateFromFsrs[card.state],
    lastReview: card.last_review?.toISOString()
  };
}
