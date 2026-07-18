import { schedulableCardId } from "./cardIdentity";
import { CACHE_SCHEMA_SQL } from "./cacheSchema";
import { CACHE_SCHEMA_VERSION } from "./cacheSchema";
import { parseCards } from "./cardParser";
import type { FolderSetting, ParsedCard, ReviewEvent, RevlogEvent, SchedulerCard } from "./domain";
import type { MarkdownReviewFile } from "./reviewEngine";
import { activeReviewEvents, eventStateByCard, type CardEventState } from "./reviewEngine";
import type { Scheduler } from "./scheduler";
import type { Database, SqlJsStatic, SqlValue } from "sql.js";

export interface DueCardRow {
  id: string;
  filePath: string;
  deckPath: string;
  startLine: number;
  endLine: number;
  kind: string;
  question: string;
  answer: string;
  dueMs: number;
  reps: number;
  state: string;
  buriedUntilMs: number | null;
  suspended: boolean;
}

export interface OrphanCardRow {
  cardId: string;
  reviewCount: number;
  latestReviewedAtMs: number | null;
  buriedUntilMs: number | null;
  suspended: boolean;
}

export class SqliteCache {
  private constructor(
    private readonly db: Database,
    initialize: boolean
  ) {
    if (initialize) this.db.exec(CACHE_SCHEMA_SQL);
  }

  static create(SQL: SqlJsStatic, data?: Uint8Array): SqliteCache {
    return new SqliteCache(new SQL.Database(data), data === undefined);
  }

  async rebuild(input: {
    files: readonly Pick<MarkdownReviewFile, "path" | "read">[];
    events: readonly RevlogEvent[];
    folderSettings?: readonly FolderSetting[];
    scheduler: Scheduler;
    now: Date;
  }): Promise<void> {
    const allCards = await cardsWithState(input.files, input.events, input.scheduler, input.now);

    this.transaction(() => {
      this.db.run("DELETE FROM cards");
      this.db.run("DELETE FROM review_events");
      this.db.run("DELETE FROM folder_settings");
      this.db.run("DELETE FROM orphan_cards");
      for (const row of allCards) {
        this.insertCard(row.card, row.state, input.now, row.status);
      }
      for (const event of input.events) {
        if (event.type !== "review") continue;
        this.insertReviewEvent(event);
      }
      for (const setting of input.folderSettings ?? []) {
        this.insertFolderSetting(setting);
      }
      for (const orphan of orphanCards(input.events, allCards.map((row) => row.card))) {
        this.insertOrphanCard(orphan);
      }
    });
  }

  dueCards(now: Date, limit = 100): DueCardRow[] {
    const statement = this.db.prepare(
      `SELECT id, file_path, deck_path, start_line, end_line, kind, question, answer, due_ms, reps, state,
              buried_until_ms, suspended
       FROM cards
       WHERE due_ms <= :now
       AND suspended = 0
       AND (buried_until_ms IS NULL OR buried_until_ms <= :now)
       AND NOT EXISTS (
         SELECT 1
         FROM folder_settings
         WHERE enabled = 0
         AND (
           folder_settings.deck_path = cards.deck_path
           OR cards.deck_path LIKE folder_settings.deck_path || '/%'
         )
       )
       ORDER BY due_ms ASC, file_path ASC, start_line ASC
       LIMIT :limit`
    );
    statement.bind({ ":now": now.getTime(), ":limit": limit });

    try {
      const rows: DueCardRow[] = [];
      while (statement.step()) {
        const row = statement.getAsObject();
        rows.push({
          id: asString(row.id),
          filePath: asString(row.file_path),
          deckPath: asString(row.deck_path),
          startLine: asNumber(row.start_line),
          endLine: asNumber(row.end_line),
          kind: asString(row.kind),
          question: asString(row.question),
          answer: asString(row.answer),
          dueMs: asNumber(row.due_ms),
          reps: asNumber(row.reps),
          state: asString(row.state),
          buriedUntilMs: row.buried_until_ms === null ? null : asNumber(row.buried_until_ms),
          suspended: asNumber(row.suspended) === 1
        });
      }
      return rows;
    } finally {
      statement.free();
    }
  }

  orphanCards(): OrphanCardRow[] {
    const statement = this.db.prepare(
      `SELECT card_id, review_count, latest_reviewed_at_ms, buried_until_ms, suspended
       FROM orphan_cards
       ORDER BY latest_reviewed_at_ms DESC, card_id ASC`
    );

    try {
      const rows: OrphanCardRow[] = [];
      while (statement.step()) {
        const row = statement.getAsObject();
        rows.push({
          cardId: asString(row.card_id),
          reviewCount: asNumber(row.review_count),
          latestReviewedAtMs:
            row.latest_reviewed_at_ms === null ? null : asNumber(row.latest_reviewed_at_ms),
          buriedUntilMs: row.buried_until_ms === null ? null : asNumber(row.buried_until_ms),
          suspended: asNumber(row.suspended) === 1
        });
      }
      return rows;
    } finally {
      statement.free();
    }
  }

  export(): Uint8Array {
    return this.db.export();
  }

  integrityCheck(): boolean {
    const result = this.db.exec("PRAGMA integrity_check");
    return result[0]?.values[0]?.[0] === "ok";
  }

  userVersion(): number {
    const result = this.db.exec("PRAGMA user_version");
    return Number(result[0]?.values[0]?.[0] ?? 0);
  }

  isCurrentSchema(): boolean {
    return this.userVersion() === CACHE_SCHEMA_VERSION;
  }

  close(): void {
    this.db.close();
  }

  private insertCard(card: ParsedCard, state: SchedulerCard, now: Date, status?: CardEventState): void {
    const blockId = card.blockId ?? ephemeralCardId(card);
    const id = card.id ?? schedulableCardId(card, blockId);
    this.db.run(
      `INSERT INTO cards (
        id, file_path, deck_path, start_line, end_line, kind, question, answer, cloze_index,
        due_ms, stability, difficulty, elapsed_days, scheduled_days, learning_steps, reps,
        lapses, state, buried_until_ms, suspended, last_review_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        card.filePath,
        card.deckPath,
        card.startLine,
        card.endLine,
        card.kind,
        card.question,
        card.answer,
        card.clozeIndex ?? null,
        card.id ? new Date(state.due).getTime() : now.getTime(),
        state.stability,
        state.difficulty,
        state.elapsedDays,
        state.scheduledDays,
        state.learningSteps,
        state.reps,
        state.lapses,
        state.state,
        status?.buriedUntil ? new Date(status.buriedUntil).getTime() : null,
        status?.suspended ? 1 : 0,
        state.lastReview ? new Date(state.lastReview).getTime() : null
      ]
    );
  }

  private insertReviewEvent(event: ReviewEvent): void {
    this.db.run(
      `INSERT INTO review_events (
        id, card_id, device_id, reviewed_at_ms, rating, elapsed_ms
      ) VALUES (?, ?, ?, ?, ?, ?)`,
      [
        event.id,
        event.cardId,
        event.deviceId,
        new Date(event.reviewedAt).getTime(),
        event.rating,
        event.elapsedMs
      ]
    );
  }

  private insertFolderSetting(setting: FolderSetting): void {
    this.db.run(
      `INSERT INTO folder_settings (
        deck_path, enabled, updated_at_ms
      ) VALUES (?, ?, ?)`,
      [setting.deckPath, setting.enabled ? 1 : 0, new Date(setting.updatedAt).getTime()]
    );
  }

  private insertOrphanCard(row: OrphanCardRow): void {
    this.db.run(
      `INSERT INTO orphan_cards (
        card_id, review_count, latest_reviewed_at_ms, buried_until_ms, suspended
      ) VALUES (?, ?, ?, ?, ?)`,
      [
        row.cardId,
        row.reviewCount,
        row.latestReviewedAtMs,
        row.buriedUntilMs,
        row.suspended ? 1 : 0
      ]
    );
  }

  private transaction(run: () => void): void {
    this.db.run("BEGIN");
    try {
      run();
      this.db.run("COMMIT");
    } catch (error) {
      this.db.run("ROLLBACK");
      throw error;
    }
  }
}

async function cardsWithState(
  files: readonly Pick<MarkdownReviewFile, "path" | "read">[],
  events: readonly RevlogEvent[],
  scheduler: Scheduler,
  now: Date
): Promise<{ card: ParsedCard; state: SchedulerCard; status?: CardEventState }[]> {
  const byCard = eventsByCard(activeReviewEvents(events));
  const statusByCard = eventStateByCard(events);
  const rows: { card: ParsedCard; state: SchedulerCard; status?: CardEventState }[] = [];

  for (const file of files) {
    const cards = parseCards(await file.read(), { filePath: file.path });
    for (const card of cards) {
      const cardEvents = card.id ? byCard.get(card.id) ?? [] : [];
      rows.push({
        card,
        status: card.id ? statusByCard.get(card.id) : undefined,
        state:
          card.id && cardEvents.length > 0
            ? scheduler.replay(new Date(cardEvents[0].reviewedAt), cardEvents)
            : scheduler.empty(now)
      });
    }
  }

  return rows;
}

function ephemeralCardId(card: ParsedCard): string {
  return `new:${card.filePath}:${card.startLine}:${card.kind}:${card.clozeIndex ?? 0}`;
}

function orphanCards(events: readonly RevlogEvent[], cards: readonly ParsedCard[]): OrphanCardRow[] {
  const presentIds = new Set(cards.flatMap((card) => card.id ? [card.id] : []));
  const statusByCard = eventStateByCard(events);
  const activeReviewsByCard = eventsByCard(activeReviewEvents(events));
  const rows: OrphanCardRow[] = [];

  for (const [cardId, status] of statusByCard) {
    if (presentIds.has(cardId)) continue;
    const reviews = activeReviewsByCard.get(cardId) ?? [];
    const latest = reviews[reviews.length - 1] ?? null;
    rows.push({
      cardId,
      reviewCount: reviews.length,
      latestReviewedAtMs: latest ? new Date(latest.reviewedAt).getTime() : null,
      buriedUntilMs: status.buriedUntil ? new Date(status.buriedUntil).getTime() : null,
      suspended: status.suspended
    });
  }

  return rows;
}

function asString(value: SqlValue | undefined): string {
  if (typeof value !== "string") throw new Error(`Expected string, got ${String(value)}`);
  return value;
}

function asNumber(value: SqlValue | undefined): number {
  if (typeof value !== "number") throw new Error(`Expected number, got ${String(value)}`);
  return value;
}

function eventsByCard(events: readonly ReviewEvent[]): Map<string, ReviewEvent[]> {
  const byCard = new Map<string, ReviewEvent[]>();
  for (const event of events) {
    const cardEvents = byCard.get(event.cardId) ?? [];
    cardEvents.push(event);
    byCard.set(event.cardId, cardEvents);
  }
  for (const cardEvents of byCard.values()) {
    cardEvents.sort((left, right) => {
      const byTime = left.reviewedAt.localeCompare(right.reviewedAt);
      return byTime === 0 ? left.id.localeCompare(right.id) : byTime;
    });
  }
  return byCard;
}
