import { ensureCardBlockId, makeBlockId, schedulableCardId } from "./cardIdentity";
import { parseCards } from "./cardParser";
import type {
  FolderSetting,
  ParsedCard,
  ReviewEvent,
  ReviewRating,
  RevlogEvent,
  SchedulerCard
} from "./domain";
import type { ReviewLogStore } from "./reviewLogStore";
import { makeBuryCardEvent, makeReviewEvent, makeSuspendCardEvent, makeUndoReviewEvent } from "./revlog";
import type { Scheduler } from "./scheduler";

export interface MarkdownReviewFile {
  path: string;
  read(): Promise<string>;
  write(markdown: string): Promise<void>;
}

export interface QueueItem {
  card: ParsedCard;
  state: SchedulerCard;
  due: boolean;
  reviewEvents: ReviewEvent[];
  buriedUntil?: string;
  suspended: boolean;
}

export interface ReviewResult {
  cardId: string;
  event: ReviewEvent;
  state: SchedulerCard;
  markdownChanged: boolean;
}

export interface ControlResult {
  cardId: string;
  markdownChanged: boolean;
}

export interface CardEventState {
  reviews: ReviewEvent[];
  buriedUntil?: string;
  suspended: boolean;
}

export async function buildReviewQueue(input: {
  files: readonly Pick<MarkdownReviewFile, "path" | "read">[];
  events: readonly RevlogEvent[];
  folderSettings?: readonly FolderSetting[];
  scheduler: Scheduler;
  now: Date;
}): Promise<QueueItem[]> {
  return (await buildQueueItems(input)).filter((item) => item.due).sort(compareQueueItems);
}

export async function buildQueueItems(input: {
  files: readonly Pick<MarkdownReviewFile, "path" | "read">[];
  events: readonly RevlogEvent[];
  folderSettings?: readonly FolderSetting[];
  scheduler: Scheduler;
  now: Date;
  includeDisabledDecks?: boolean;
}): Promise<QueueItem[]> {
  const byCard = eventStateByCard(input.events);
  const enabledFolders = folderSettingsMap(input.folderSettings ?? []);
  const queue: QueueItem[] = [];

  for (const file of input.files) {
    const cards = parseCards(await file.read(), { filePath: file.path });
    for (const card of cards) {
      if (!input.includeDisabledDecks && !isDeckEnabled(card.deckPath, enabledFolders)) continue;
      const cardState = card.id ? byCard.get(card.id) : undefined;
      const reviewEvents = cardState?.reviews ?? [];
      const state = stateForCard(card, reviewEvents, input.scheduler, input.now);
      const buriedUntil = cardState?.buriedUntil;
      const suspended = cardState?.suspended ?? false;
      const isBuried = buriedUntil ? new Date(buriedUntil).getTime() > input.now.getTime() : false;
      queue.push({
        card,
        state,
        due: !suspended && !isBuried && (!card.id || new Date(state.due).getTime() <= input.now.getTime()),
        reviewEvents,
        buriedUntil,
        suspended
      });
    }
  }

  return queue;
}

export function isDeckEnabledBySettings(
  deckPath: string,
  folderSettings: readonly FolderSetting[] = []
): boolean {
  return isDeckEnabled(deckPath, folderSettingsMap(folderSettings));
}

function folderSettingsMap(settings: readonly FolderSetting[]): Map<string, boolean> {
  return new Map(settings.map((setting) => [setting.deckPath, setting.enabled]));
}

function isDeckEnabled(deckPath: string, settings: Map<string, boolean>): boolean {
  const parts = deckPath === "/" ? ["/"] : deckPath.split("/");
  for (let index = 0; index < parts.length; index += 1) {
    const path = deckPath === "/" ? "/" : parts.slice(0, index + 1).join("/");
    if (settings.get(path) === false) return false;
  }
  return true;
}

export async function reviewQueueItem(input: {
  file: MarkdownReviewFile;
  item: QueueItem;
  rating: ReviewRating;
  scheduler: Scheduler;
  logStore: Pick<ReviewLogStore, "append">;
  deviceId: string;
  now: Date;
  elapsedMs: number;
  makeBlockId?: () => string;
  nonce?: string;
}): Promise<ReviewResult> {
  const markdown = await input.file.read();
  const idResult = ensureCardBlockId(
    markdown,
    input.item.card,
    input.makeBlockId ? input.makeBlockId() : makeBlockId()
  );
  if (idResult.changed) {
    await input.file.write(idResult.markdown);
  }

  const cardId = schedulableCardId(input.item.card, idResult.id);
  const event = makeReviewEvent({
    deviceId: input.deviceId,
    cardId,
    reviewedAt: input.now,
    rating: input.rating,
    elapsedMs: input.elapsedMs,
    nonce: input.nonce
  });

  await input.logStore.append(event);
  const state = input.scheduler.review(input.item.state, event);
  return {
    cardId,
    event,
    state,
    markdownChanged: idResult.changed
  };
}

export async function buryQueueItem(input: {
  file: MarkdownReviewFile;
  item: QueueItem;
  logStore: Pick<ReviewLogStore, "append">;
  deviceId: string;
  now: Date;
  buriedUntil: Date;
  makeBlockId?: () => string;
  nonce?: string;
}): Promise<ControlResult> {
  const { cardId, markdownChanged } = await ensureQueueItemCardId(input);
  await input.logStore.append(
    makeBuryCardEvent({
      deviceId: input.deviceId,
      cardId,
      createdAt: input.now,
      buriedUntil: input.buriedUntil,
      nonce: input.nonce
    })
  );
  return { cardId, markdownChanged };
}

export async function suspendQueueItem(input: {
  file: MarkdownReviewFile;
  item: QueueItem;
  logStore: Pick<ReviewLogStore, "append">;
  deviceId: string;
  now: Date;
  suspended: boolean;
  makeBlockId?: () => string;
  nonce?: string;
}): Promise<ControlResult> {
  const { cardId, markdownChanged } = await ensureQueueItemCardId(input);
  await input.logStore.append(
    makeSuspendCardEvent({
      deviceId: input.deviceId,
      cardId,
      createdAt: input.now,
      suspended: input.suspended,
      nonce: input.nonce
    })
  );
  return { cardId, markdownChanged };
}

export async function undoReview(input: {
  review: ReviewResult;
  logStore: Pick<ReviewLogStore, "append">;
  deviceId: string;
  now: Date;
  nonce?: string;
}): Promise<void> {
  await undoReviewEvent({
    reviewEvent: input.review.event,
    logStore: input.logStore,
    deviceId: input.deviceId,
    now: input.now,
    nonce: input.nonce
  });
}

export async function undoReviewEvent(input: {
  reviewEvent: ReviewEvent;
  logStore: Pick<ReviewLogStore, "append">;
  deviceId: string;
  now: Date;
  nonce?: string;
}): Promise<void> {
  await input.logStore.append(
    makeUndoReviewEvent({
      deviceId: input.deviceId,
      cardId: input.reviewEvent.cardId,
      createdAt: input.now,
      reviewEventId: input.reviewEvent.id,
      nonce: input.nonce
    })
  );
}

function stateForCard(
  card: ParsedCard,
  events: readonly ReviewEvent[],
  scheduler: Scheduler,
  now: Date
): SchedulerCard {
  if (!card.id || events.length === 0) return scheduler.empty(now);
  return scheduler.replay(new Date(events[0].reviewedAt), events);
}

async function ensureQueueItemCardId(input: {
  file: MarkdownReviewFile;
  item: QueueItem;
  makeBlockId?: () => string;
}): Promise<{ cardId: string; markdownChanged: boolean }> {
  const markdown = await input.file.read();
  const idResult = ensureCardBlockId(
    markdown,
    input.item.card,
    input.makeBlockId ? input.makeBlockId() : makeBlockId()
  );
  if (idResult.changed) {
    await input.file.write(idResult.markdown);
  }
  return {
    cardId: schedulableCardId(input.item.card, idResult.id),
    markdownChanged: idResult.changed
  };
}

export function activeReviewEvents(events: readonly RevlogEvent[]): ReviewEvent[] {
  const undone = new Set(
    events
      .filter((event) => event.type === "undo-review")
      .map((event) => event.reviewEventId)
  );
  return events
    .filter((event): event is ReviewEvent => event.type === "review" && !undone.has(event.id))
    .sort(compareReviewEvents);
}

export function latestActiveReviewEvent(events: readonly RevlogEvent[]): ReviewEvent | null {
  const active = activeReviewEvents(events);
  return active[active.length - 1] ?? null;
}

export function eventStateByCard(events: readonly RevlogEvent[]): Map<string, CardEventState> {
  const byCard = new Map<string, CardEventState>();
  const sorted = [...events].sort(compareEvents);
  for (const event of events) {
    if (!byCard.has(event.cardId)) byCard.set(event.cardId, { reviews: [], suspended: false });
  }
  const undone = new Set<string>();
  for (const event of sorted) {
    const state = byCard.get(event.cardId) ?? { reviews: [], suspended: false };
    if (event.type === "undo-review") {
      undone.add(event.reviewEventId);
      state.reviews = state.reviews.filter((review) => review.id !== event.reviewEventId);
    } else if (event.type === "review") {
      if (!undone.has(event.id)) state.reviews.push(event);
    } else if (event.type === "bury-card") {
      state.buriedUntil = event.buriedUntil;
    } else if (event.type === "suspend-card") {
      state.suspended = event.suspended;
    }
    byCard.set(event.cardId, state);
  }
  return byCard;
}

function compareEvents(left: RevlogEvent, right: RevlogEvent): number {
  const leftTime = left.type === "review" ? left.reviewedAt : left.createdAt;
  const rightTime = right.type === "review" ? right.reviewedAt : right.createdAt;
  const byTime = leftTime.localeCompare(rightTime);
  return byTime === 0 ? left.id.localeCompare(right.id) : byTime;
}

function compareReviewEvents(left: ReviewEvent, right: ReviewEvent): number {
  const byTime = left.reviewedAt.localeCompare(right.reviewedAt);
  return byTime === 0 ? left.id.localeCompare(right.id) : byTime;
}

function compareQueueItems(left: QueueItem, right: QueueItem): number {
  const due = new Date(left.state.due).getTime() - new Date(right.state.due).getTime();
  if (due !== 0) return due;
  const byPath = left.card.filePath.localeCompare(right.card.filePath);
  return byPath === 0 ? left.card.startLine - right.card.startLine : byPath;
}
