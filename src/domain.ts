export type CardKind = "basic" | "reversed" | "cloze";

export type CardId = string;

export interface ParsedCard {
  id?: CardId;
  blockId?: string;
  kind: CardKind;
  filePath: string;
  deckPath: string;
  startLine: number;
  endLine: number;
  question: string;
  answer: string;
  clozeIndex?: number;
  raw: string;
}

export type ReviewRating = "again" | "hard" | "good" | "easy";

export interface BaseEvent {
  id: string;
  version: 1;
  deviceId: string;
  cardId: CardId;
  createdAt: string;
}

export interface ReviewEvent extends BaseEvent {
  type: "review";
  reviewedAt: string;
  rating: ReviewRating;
  elapsedMs: number;
}

export interface UndoReviewEvent extends BaseEvent {
  type: "undo-review";
  reviewEventId: string;
}

export interface BuryCardEvent extends BaseEvent {
  type: "bury-card";
  buriedUntil: string;
}

export interface SuspendCardEvent extends BaseEvent {
  type: "suspend-card";
  suspended: boolean;
}

export type RevlogEvent = ReviewEvent | UndoReviewEvent | BuryCardEvent | SuspendCardEvent;

export interface SchedulerCard {
  due: string;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: "new" | "learning" | "review" | "relearning";
  lastReview?: string;
}

export interface ReviewOutcome {
  card: SchedulerCard;
  event: ReviewEvent;
}

export interface FolderSetting {
  deckPath: string;
  enabled: boolean;
  updatedAt: string;
}
