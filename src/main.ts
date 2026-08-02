import {
  ItemView,
  MarkdownRenderer,
  Notice,
  Platform,
  Plugin,
  PluginSettingTab,
  Setting,
  WorkspaceLeaf,
  normalizePath,
  type App,
  type TAbstractFile,
  type TFile
} from "obsidian";
import { importAnkiPackage, type ImportedAnkiFile } from "./ankiImporter";
import { loadPersistedCache } from "./cachePersistence";
import { DebouncedCacheSaver } from "./cacheSavePolicy";
import { buildDeckStats, type DeckStats } from "./deckStats";
import { loadOrCreateDeviceId, makeDeviceId } from "./deviceId";
import type { FolderSetting, ReviewEvent, ReviewRating } from "./domain";
import type { ReviewLogAdapter } from "./reviewLogStore";
import { ReviewLogStore } from "./reviewLogStore";
import type { MarkdownReviewFile, QueueItem, ReviewResult } from "./reviewEngine";
import {
  buildQueueItems,
  buildReviewQueue,
  buryQueueItem,
  isDeckEnabledBySettings,
  latestActiveReviewEvent,
  reviewQueueItem,
  suspendQueueItem,
  undoReview,
  undoReviewEvent
} from "./reviewEngine";
import { FsrsScheduler } from "./scheduler";
import { loadSqlJs } from "./sqlJsLoader";
import { SqliteCache } from "./sqliteCache";
import { shouldHandleReviewKeydown } from "./reviewKeyboard";
import { isMarkdownReviewPath, shouldInvalidateReviewCache } from "./vaultIndex";

export const REVIEW_VIEW_TYPE = "sr-fsrs-review";

interface PluginSettings {
  reviewLogFolder: string;
  requestRetention: number;
  folderSettings: FolderSetting[];
  keymap: {
    again: string;
    hard: string;
    good: string;
    easy: string;
    reveal: string;
    undo: string;
    bury: string;
    suspend: string;
  };
}

const DEFAULT_SETTINGS: PluginSettings = {
  reviewLogFolder: "Spaced Repetition",
  requestRetention: 0.9,
  folderSettings: [],
  keymap: {
    again: "h",
    hard: "j",
    good: "k",
    easy: "l",
    reveal: " ",
    undo: "u",
    bury: "b",
    suspend: "x"
  }
};

export default class SpacedRepetitionFsrsPlugin extends Plugin {
  settings: PluginSettings = DEFAULT_SETTINGS;
  deviceId = "";
  scheduler = new FsrsScheduler({ requestRetention: DEFAULT_SETTINGS.requestRetention });
  reviewLogStore!: ReviewLogStore;
  private cachePromise: Promise<SqliteCache> | null = null;
  private cache: SqliteCache | null = null;
  private cacheSaver = new DebouncedCacheSaver(this.app, () => this.cache);

  async onload(): Promise<void> {
    this.settings = normalizeSettings(await this.loadData());
    this.scheduler = new FsrsScheduler({ requestRetention: this.settings.requestRetention });
    this.deviceId = loadOrCreateDeviceId(this.app, makeDeviceId);
    this.reviewLogStore = new ReviewLogStore(
      new ObsidianReviewLogAdapter(this.app.vault.adapter),
      this.settings.reviewLogFolder,
      this.deviceId
    );
    await this.reviewLogStore.ensureReady();
    this.registerDomEvent(window, "blur", () => {
      this.cacheSaver.flush();
    });
    this.registerDomEvent(window, "pagehide", () => {
      this.cacheSaver.flush();
    });
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "hidden") this.cacheSaver.flush();
    });
    this.registerEvent(this.app.vault.on("create", (file) => this.handleVaultChange(file)));
    this.registerEvent(this.app.vault.on("modify", (file) => this.handleVaultChange(file)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.handleVaultChange(file)));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        this.handleVaultPathChange(oldPath);
        this.handleVaultChange(file);
      })
    );
    this.addSettingTab(new SpacedRepetitionSettingTab(this.app, this));

    this.registerView(
      REVIEW_VIEW_TYPE,
      (leaf) => new ReviewView(leaf, this)
    );

    this.addCommand({
      id: "open-review",
      name: "Open review",
      callback: () => {
        void this.openReviewView();
      }
    });

    this.addCommand({
      id: "index-vault-cards",
      name: "Index vault cards",
      callback: () => {
        void this.indexVaultCards();
      }
    });

    this.addCommand({
      id: "import-anki-package",
      name: "Import Anki package",
      checkCallback: (checking) => {
        if (!Platform.isDesktopApp) return false;
        if (!checking) void this.importAnkiPackageFromPicker();
        return true;
      }
    });
  }

  async saveSettings(settings: PluginSettings): Promise<void> {
    const reviewLogFolderChanged = settings.reviewLogFolder !== this.settings.reviewLogFolder;
    const schedulerSettingsChanged = settings.requestRetention !== this.settings.requestRetention;
    this.settings = settings;
    await this.saveData(settings);
    if (schedulerSettingsChanged) {
      this.scheduler = new FsrsScheduler({ requestRetention: settings.requestRetention });
      this.invalidateCache();
    }
    if (reviewLogFolderChanged) {
      this.reviewLogStore = new ReviewLogStore(
        new ObsidianReviewLogAdapter(this.app.vault.adapter),
        this.settings.reviewLogFolder,
        this.deviceId
      );
      await this.reviewLogStore.ensureReady();
      this.invalidateCache();
    }
  }

  onunload(): void {
    this.cacheSaver.flush();
    this.cacheSaver.cancel();
    this.cache?.close();
    this.cache = null;
    this.cachePromise = null;
  }

  async openReviewView(): Promise<void> {
    const leaf = this.app.workspace.getLeaf(false);
    await leaf.setViewState({ type: REVIEW_VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  async indexVaultCards(): Promise<void> {
    const now = new Date();
    await this.rebuildCache(now);
    const due = (await this.ensureCache()).dueCards(now);
    new Notice(`Found ${due.length} due spaced-repetition cards`);
  }

  async importAnkiPackageFromPicker(): Promise<void> {
    const selected = await pickAnkiPackageFile();
    if (!selected) return;

    const result = await this.importAnkiPackageBytes(new Uint8Array(await selected.arrayBuffer()));
    new Notice(
      `Imported ${result.importedCards} Anki cards and ${result.importedReviewEvents} reviews. Report: ${result.reportPath}`
    );
  }

  async importAnkiPackageBytes(packageBytes: Uint8Array, now = new Date()): Promise<Awaited<ReturnType<typeof importAnkiPackage>>> {
    const SQL = await loadSqlJs();
    const result = await importAnkiPackage({
      packageBytes,
      SQL,
      deviceId: this.deviceId,
      now
    });

    await this.writeImportedFiles(result.files);
    await this.reviewLogStore.appendMany(result.events);
    this.invalidateCache();
    await this.rebuildCache(now);
    return result;
  }

  async loadDueQueue(now: Date): Promise<QueueItem[]> {
    await this.rebuildCache(now);
    return buildReviewQueue({
      files: this.getReviewFiles(),
      events: await this.reviewLogStore.readMerged(),
      folderSettings: this.settings.folderSettings,
      scheduler: this.scheduler,
      now
    });
  }

  async loadDeckStats(now: Date): Promise<DeckStats[]> {
    await this.rebuildCache(now);
    const items = await buildQueueItems({
      files: this.getReviewFiles(),
      events: await this.reviewLogStore.readMerged(),
      folderSettings: this.settings.folderSettings,
      scheduler: this.scheduler,
      now,
      includeDisabledDecks: true
    });
    return buildDeckStats({
      cards: items,
      folderSettings: this.settings.folderSettings,
      now
    });
  }

  async loadReviewSnapshot(now: Date): Promise<{
    queue: QueueItem[];
    deckStats: DeckStats[];
    latestUndoableReview: ReviewEvent | null;
  }> {
    await this.rebuildCache(now);
    const events = await this.reviewLogStore.readMerged();
    const items = await buildQueueItems({
      files: this.getReviewFiles(),
      events,
      folderSettings: this.settings.folderSettings,
      scheduler: this.scheduler,
      now,
      includeDisabledDecks: true
    });
    return {
      queue: items
        .filter((item) => item.due && isDeckEnabledBySettings(item.card.deckPath, this.settings.folderSettings))
        .sort(compareQueueItems),
      deckStats: buildDeckStats({
        cards: items,
        folderSettings: this.settings.folderSettings,
        now
      }),
      latestUndoableReview: latestActiveReviewEvent(events)
    };
  }

  async setDeckEnabled(deckPath: string, enabled: boolean): Promise<void> {
    const next = this.settings.folderSettings.filter((setting) => setting.deckPath !== deckPath);
    next.push({ deckPath, enabled, updatedAt: new Date().toISOString() });
    await this.saveSettings({ ...this.settings, folderSettings: next });
    this.invalidateCache();
  }

  private async rebuildCache(now: Date): Promise<void> {
    const cache = await this.ensureCache();
    await cache.rebuild({
      files: this.getReviewFiles(),
      events: await this.reviewLogStore.readMerged(),
      folderSettings: this.settings.folderSettings,
      scheduler: this.scheduler,
      now
    });
    this.cacheSaver.markDirty();
  }

  private async ensureCache(): Promise<SqliteCache> {
    this.cachePromise ??= loadSqlJs().then((SQL) => {
      this.cache = loadPersistedCache(this.app, SQL) ?? SqliteCache.create(SQL);
      return this.cache;
    });
    return this.cachePromise;
  }

  getReviewFile(path: string): MarkdownReviewFile {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !("extension" in file) || file.extension !== "md") {
      throw new Error(`Cannot find markdown file ${path}`);
    }
    return this.toReviewFile(file as TFile);
  }

  private getReviewFiles(): MarkdownReviewFile[] {
    return this.app.vault
      .getMarkdownFiles()
      .filter((file) => isMarkdownReviewPath(file.path, this.settings.reviewLogFolder))
      .map((file) => this.toReviewFile(file));
  }

  private handleVaultChange(file: TAbstractFile): void {
    this.handleVaultPathChange(file.path);
  }

  private handleVaultPathChange(path: string): void {
    if (shouldInvalidateReviewCache(path, this.settings.reviewLogFolder)) {
      this.invalidateCache();
    }
  }

  private invalidateCache(): void {
    this.cacheSaver.cancel();
    this.cache = null;
    this.cachePromise = null;
  }

  private toReviewFile(file: TFile): MarkdownReviewFile {
    return {
      path: file.path,
      read: () => this.app.vault.read(file),
      write: (markdown) => this.app.vault.modify(file, markdown)
    };
  }

  private async writeImportedFiles(files: readonly ImportedAnkiFile[]): Promise<void> {
    for (const file of files) {
      const path = normalizePath(file.path);
      await ensureParentFolders(this.app.vault.adapter, path);
      const target = path.endsWith("Anki import report.md")
        ? path
        : await uniqueVaultPath(this.app.vault.adapter, path);
      if (file.data) {
        const buffer = new ArrayBuffer(file.data.byteLength);
        new Uint8Array(buffer).set(file.data);
        await this.app.vault.adapter.writeBinary(target, buffer);
      } else {
        await this.app.vault.adapter.write(target, file.content ?? "");
      }
    }
  }
}

class SpacedRepetitionSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: SpacedRepetitionFsrsPlugin
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Review log folder")
      .setDesc("Vault folder used for per-device append-only JSONL review logs.")
      .addText((text) => {
        text
          .setPlaceholder("Spaced Repetition")
          .setValue(this.plugin.settings.reviewLogFolder)
          .onChange((value) => {
            void this.plugin.saveSettings({
              ...this.plugin.settings,
              reviewLogFolder: value.trim() || DEFAULT_SETTINGS.reviewLogFolder
            });
          });
      });

    new Setting(containerEl)
      .setName("Desired retention")
      .setDesc("Global FSRS target recall rate. Higher values schedule more reviews.")
      .addText((text) => {
        text
          .setPlaceholder("90")
          .setValue(String(Math.round(this.plugin.settings.requestRetention * 100)))
          .onChange((value) => {
            const retention = normalizeRetentionPercent(value);
            void this.plugin.saveSettings({
              ...this.plugin.settings,
              requestRetention: retention
            });
          });
      });

    for (const rating of ["again", "hard", "good", "easy"] as const) {
      new Setting(containerEl)
        .setName(`${capitalize(rating)} key`)
        .addText((text) => {
          text
            .setValue(this.plugin.settings.keymap[rating])
            .onChange((value) => {
              void this.plugin.saveSettings({
                ...this.plugin.settings,
                keymap: {
                  ...this.plugin.settings.keymap,
                  [rating]: value.trim() || DEFAULT_SETTINGS.keymap[rating]
                }
              });
            });
        });
    }

    new Setting(containerEl)
      .setName("Reveal key")
      .addText((text) => {
        text
          .setValue(this.plugin.settings.keymap.reveal)
          .onChange((value) => {
            void this.plugin.saveSettings({
              ...this.plugin.settings,
              keymap: {
                ...this.plugin.settings.keymap,
                reveal: value || DEFAULT_SETTINGS.keymap.reveal
              }
            });
          });
      });

    for (const [key, label] of [
      ["undo", "Undo key"],
      ["bury", "Bury key"],
      ["suspend", "Suspend key"]
    ] as const) {
      new Setting(containerEl)
        .setName(label)
        .addText((text) => {
          text
            .setValue(this.plugin.settings.keymap[key])
            .onChange((value) => {
              void this.plugin.saveSettings({
                ...this.plugin.settings,
                keymap: {
                  ...this.plugin.settings.keymap,
                  [key]: value.trim() || DEFAULT_SETTINGS.keymap[key]
                }
              });
            });
        });
    }
  }
}

class ReviewView extends ItemView {
  private queue: QueueItem[] = [];
  private deckStats: DeckStats[] = [];
  private currentIndex = 0;
  private revealed = false;
  private shownAt = new Date();
  private reviewHistory: ReviewResult[] = [];
  private latestUndoableReview: ReviewEvent | null = null;
  private deckPaneOpen = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: SpacedRepetitionFsrsPlugin
  ) {
    super(leaf);
  }

  getViewType(): string {
    return REVIEW_VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Spaced repetition";
  }

  async onOpen(): Promise<void> {
    this.registerDomEvent(document, "keydown", (event) => {
      void this.handleKeydown(event);
    });
    await this.reloadQueue();
  }

  private render(): void {
    const root = this.containerEl.children[1];
    root.empty();
    root.addClass("sr-fsrs-view");

    const toolbar = root.createDiv({ cls: "sr-fsrs-toolbar" });
    toolbar.createEl("h2", { text: "Review" });
    const toolbarActions = toolbar.createDiv({ cls: "sr-fsrs-toolbar-actions" });
    const reindex = toolbarActions.createEl("button", { text: "Refresh" });
    reindex.setAttr("data-sr-fsrs-action", "index");
    reindex.addEventListener("click", () => {
      void this.reloadQueue();
    });
    const undo = this.createActionButton(toolbarActions, "Undo", this.plugin.settings.keymap.undo, "undo");
    undo.disabled = this.reviewHistory.length === 0 && !this.latestUndoableReview;
    undo.addEventListener("click", () => {
      void this.undoLastReview();
    });

    this.renderDeckPane(root);

    const item = this.queue[this.currentIndex];
    const card = root.createDiv({ cls: "sr-fsrs-card" });
    if (!item) {
      card.createEl("h3", { text: "No due cards" });
      card.createEl("p", { text: "The current folder decks have no due cards." });
      return;
    }

    card.createEl("div", {
      cls: "sr-fsrs-card-meta",
      text: `${this.currentIndex + 1} / ${this.queue.length} - ${item.card.deckPath}`
    });
    const question = card.createDiv({ cls: "sr-fsrs-card-question" });
    void this.renderMarkdown(item.card.question, question, item.card.filePath);

    if (this.revealed) {
      const answer = card.createDiv({ cls: "sr-fsrs-card-answer" });
      void this.renderMarkdown(item.card.answer, answer, item.card.filePath);
    } else {
      const reveal = this.createActionButton(card, "Reveal", this.plugin.settings.keymap.reveal, "reveal");
      reveal.addEventListener("click", () => {
        this.revealed = true;
        this.render();
      });
    }

    const controls = root.createDiv({ cls: "sr-fsrs-control-row" });
    const bury = this.createActionButton(controls, "Bury", this.plugin.settings.keymap.bury, "bury");
    bury.addEventListener("click", () => {
      void this.buryCurrent();
    });
    const suspend = this.createActionButton(controls, "Suspend", this.plugin.settings.keymap.suspend, "suspend");
    suspend.addEventListener("click", () => {
      void this.suspendCurrent();
    });

    const ratings = root.createDiv({ cls: "sr-fsrs-rating-row" });
    for (const [rating, label] of [
      ["again", "Again"],
      ["hard", "Hard"],
      ["good", "Good"],
      ["easy", "Easy"]
    ] satisfies [ReviewRating, string][]) {
      const button = this.createActionButton(
        ratings,
        label,
        this.plugin.settings.keymap[rating],
        `rate-${rating}`
      );
      button.disabled = !this.revealed;
      button.addEventListener("click", () => {
        void this.rate(rating);
      });
    }
  }

  private async reloadQueue(): Promise<void> {
    const now = new Date();
    const snapshot = await this.plugin.loadReviewSnapshot(now);
    this.queue = snapshot.queue;
    this.deckStats = snapshot.deckStats;
    this.latestUndoableReview = snapshot.latestUndoableReview;
    this.currentIndex = 0;
    this.revealed = false;
    this.shownAt = new Date();
    this.render();
  }

  private async renderMarkdown(markdown: string, element: HTMLElement, sourcePath: string): Promise<void> {
    await MarkdownRenderer.render(this.plugin.app, markdown, element, sourcePath, this);
  }

  private createActionButton(parent: Element, label: string, key: string, action: string): HTMLButtonElement {
    const button = parent.createEl("button");
    button.setAttr("data-sr-fsrs-action", action);
    button.setAttr("data-sr-fsrs-key", key);
    button.createSpan({ text: label });
    button.createEl("kbd", {
      cls: "sr-fsrs-shortcut",
      text: keyLabel(key)
    });
    return button;
  }

  private renderDeckPane(root: Element): void {
    const pane = root.createEl("details", { cls: "sr-fsrs-deck-pane" });
    pane.open = this.deckPaneOpen;
    pane.addEventListener("toggle", () => {
      this.deckPaneOpen = pane.open;
    });

    const enabledDecks = this.deckStats.filter((deck) => deck.enabled);
    const summary = pane.createEl("summary", { cls: "sr-fsrs-deck-summary" });
    const summaryText = summary.createSpan({ cls: "sr-fsrs-deck-summary-text" });
    summaryText.createSpan({ cls: "sr-fsrs-deck-summary-title", text: "Review folders" });
    summaryText.createSpan({
      cls: "sr-fsrs-deck-summary-status",
      text:
        enabledDecks.length === this.deckStats.length
          ? "All folders included"
          : `${enabledDecks.length} of ${this.deckStats.length} folders included`
    });
    summary.createSpan({
      cls: "sr-fsrs-deck-summary-count",
      text: `${this.queue.length} due`
    });

    const content = pane.createDiv({ cls: "sr-fsrs-deck-content" });
    content.createEl("p", {
      cls: "sr-fsrs-deck-help",
      text: "Checked folders supply cards to this review. Unchecking a folder also excludes all folders inside it."
    });
    for (const deck of this.deckStats) {
      const row = content.createEl("label", { cls: "sr-fsrs-deck-row" });
      row.setAttr("data-sr-fsrs-deck-path", deck.deckPath);
      row.style.setProperty("--sr-fsrs-depth", String(deck.depth));
      const toggle = row.createEl("input", { type: "checkbox" });
      toggle.setAttr("data-sr-fsrs-action", "toggle-deck");
      toggle.setAttr("data-sr-fsrs-deck-path", deck.deckPath);
      toggle.checked = deck.enabled;
      toggle.disabled = deck.disabledBy !== null;
      toggle.setAttr(
        "aria-label",
        deck.enabled ? `Include ${deck.deckPath} in reviews` : `Exclude ${deck.deckPath} from reviews`
      );
      toggle.addEventListener("change", () => {
        void this.toggleDeck(deck.deckPath, toggle.checked);
      });
      const name = row.createSpan({ cls: "sr-fsrs-deck-label" });
      name.createSpan({
        cls: "sr-fsrs-deck-name",
        text: deck.deckPath === "/" ? "Vault root" : deck.deckPath.split("/").at(-1)
      });
      if (deck.disabledBy) {
        name.createSpan({
          cls: "sr-fsrs-deck-state",
          text: `Excluded by ${deck.disabledBy === "/" ? "Vault root" : deck.disabledBy.split("/").at(-1)}`
        });
      }
      row.createEl("span", {
        cls: "sr-fsrs-deck-counts",
        text: `${deck.dueCards} due, ${deck.totalCards} cards`
      });
    }
  }

  private async toggleDeck(deckPath: string, enabled: boolean): Promise<void> {
    await this.plugin.setDeckEnabled(deckPath, enabled);
    await this.reloadQueue();
  }

  private async rate(rating: ReviewRating): Promise<void> {
    const item = this.queue[this.currentIndex];
    if (!item) return;

    const now = new Date();
    const result = await reviewQueueItem({
      file: this.plugin.getReviewFile(item.card.filePath),
      item,
      rating,
      scheduler: this.plugin.scheduler,
      logStore: this.plugin.reviewLogStore,
      deviceId: this.plugin.deviceId,
      now,
      elapsedMs: Math.max(0, now.getTime() - this.shownAt.getTime())
    });
    this.reviewHistory.push(result);
    this.latestUndoableReview = result.event;

    this.currentIndex += 1;
    this.revealed = false;
    this.shownAt = new Date();
    this.render();
  }

  private async handleKeydown(event: KeyboardEvent): Promise<void> {
    if (
      !shouldHandleReviewKeydown({
        reviewViewIsActive: this.plugin.app.workspace.getActiveViewOfType(ReviewView) === this,
        activeElement: document.activeElement
      })
    ) {
      return;
    }

    if (event.key === this.plugin.settings.keymap.reveal && !this.revealed) {
      event.preventDefault();
      this.revealed = true;
      this.render();
      return;
    }

    if (event.key === this.plugin.settings.keymap.undo) {
      event.preventDefault();
      await this.undoLastReview();
      return;
    }

    if (event.key === this.plugin.settings.keymap.bury) {
      event.preventDefault();
      await this.buryCurrent();
      return;
    }

    if (event.key === this.plugin.settings.keymap.suspend) {
      event.preventDefault();
      await this.suspendCurrent();
      return;
    }

    if (!this.revealed) return;

    const rating = ratingForKey(event.key, this.plugin.settings.keymap);
    if (!rating) return;
    event.preventDefault();
    await this.rate(rating);
  }

  private async buryCurrent(): Promise<void> {
    const item = this.queue[this.currentIndex];
    if (!item) return;

    const now = new Date();
    const buriedUntil = new Date(now);
    buriedUntil.setDate(buriedUntil.getDate() + 1);
    buriedUntil.setHours(0, 0, 0, 0);

    await buryQueueItem({
      file: this.plugin.getReviewFile(item.card.filePath),
      item,
      logStore: this.plugin.reviewLogStore,
      deviceId: this.plugin.deviceId,
      now,
      buriedUntil
    });
    this.currentIndex += 1;
    this.revealed = false;
    this.shownAt = new Date();
    this.render();
  }

  private async suspendCurrent(): Promise<void> {
    const item = this.queue[this.currentIndex];
    if (!item) return;

    await suspendQueueItem({
      file: this.plugin.getReviewFile(item.card.filePath),
      item,
      logStore: this.plugin.reviewLogStore,
      deviceId: this.plugin.deviceId,
      now: new Date(),
      suspended: true
    });
    this.currentIndex += 1;
    this.revealed = false;
    this.shownAt = new Date();
    this.render();
  }

  private async undoLastReview(): Promise<void> {
    const review = this.reviewHistory.pop();
    if (review) {
      await undoReview({
        review,
        logStore: this.plugin.reviewLogStore,
        deviceId: this.plugin.deviceId,
        now: new Date()
      });
      await this.reloadQueue();
      return;
    }

    if (!this.latestUndoableReview) return;
    const reviewEvent = this.latestUndoableReview;
    this.latestUndoableReview = null;
    await undoReviewEvent({
      reviewEvent,
      logStore: this.plugin.reviewLogStore,
      deviceId: this.plugin.deviceId,
      now: new Date()
    });
    await this.reloadQueue();
  }
}

function ratingForKey(
  key: string,
  keymap: PluginSettings["keymap"]
): ReviewRating | null {
  if (key === keymap.again) return "again";
  if (key === keymap.hard) return "hard";
  if (key === keymap.good) return "good";
  if (key === keymap.easy) return "easy";
  return null;
}

function capitalize(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

function keyLabel(key: string): string {
  if (key === " ") return "Space";
  return key.length === 1 ? key.toUpperCase() : key;
}

function compareQueueItems(left: QueueItem, right: QueueItem): number {
  const due = new Date(left.state.due).getTime() - new Date(right.state.due).getTime();
  if (due !== 0) return due;
  const byPath = left.card.filePath.localeCompare(right.card.filePath);
  return byPath === 0 ? left.card.startLine - right.card.startLine : byPath;
}

function normalizeSettings(data: unknown): PluginSettings {
  const partial = isRecord(data) ? data : {};
  const keymap = isRecord(partial.keymap) ? partial.keymap : {};
  return {
    reviewLogFolder:
      typeof partial.reviewLogFolder === "string" && partial.reviewLogFolder.trim()
        ? partial.reviewLogFolder
        : DEFAULT_SETTINGS.reviewLogFolder,
    requestRetention: normalizeRetentionValue(partial.requestRetention),
    folderSettings: Array.isArray(partial.folderSettings)
      ? partial.folderSettings.filter(isFolderSetting)
      : DEFAULT_SETTINGS.folderSettings,
    keymap: {
      again: typeof keymap.again === "string" ? keymap.again : DEFAULT_SETTINGS.keymap.again,
      hard: typeof keymap.hard === "string" ? keymap.hard : DEFAULT_SETTINGS.keymap.hard,
      good: typeof keymap.good === "string" ? keymap.good : DEFAULT_SETTINGS.keymap.good,
      easy: typeof keymap.easy === "string" ? keymap.easy : DEFAULT_SETTINGS.keymap.easy,
      reveal: typeof keymap.reveal === "string" ? keymap.reveal : DEFAULT_SETTINGS.keymap.reveal,
      undo: typeof keymap.undo === "string" ? keymap.undo : DEFAULT_SETTINGS.keymap.undo,
      bury: typeof keymap.bury === "string" ? keymap.bury : DEFAULT_SETTINGS.keymap.bury,
      suspend: typeof keymap.suspend === "string" ? keymap.suspend : DEFAULT_SETTINGS.keymap.suspend
    }
  };
}

function normalizeRetentionPercent(value: string): number {
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed)) return DEFAULT_SETTINGS.requestRetention;
  return normalizeRetentionValue(parsed / 100);
}

function normalizeRetentionValue(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_SETTINGS.requestRetention;
  return Math.min(0.99, Math.max(0.7, value));
}

function isFolderSetting(value: unknown): value is FolderSetting {
  if (!isRecord(value)) return false;
  return (
    typeof value.deckPath === "string" &&
    typeof value.enabled === "boolean" &&
    typeof value.updatedAt === "string" &&
    !Number.isNaN(Date.parse(value.updatedAt))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function pickAnkiPackageFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".apkg,.colpkg";
    input.addEventListener("change", () => {
      resolve(input.files?.[0] ?? null);
      input.remove();
    });
    input.addEventListener("cancel", () => {
      resolve(null);
      input.remove();
    });
    input.click();
  });
}

async function ensureParentFolders(adapter: ReviewLogAdapter, filePath: string): Promise<void> {
  const parts = filePath.split("/");
  parts.pop();
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    if (!(await adapter.exists(current))) await adapter.mkdir(current);
  }
}

async function uniqueVaultPath(adapter: ReviewLogAdapter, path: string): Promise<string> {
  if (!(await adapter.exists(path))) return path;
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  const hasExtension = dot > slash;
  const base = hasExtension ? path.slice(0, dot) : path;
  const extension = hasExtension ? path.slice(dot) : "";

  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base} ${index}${extension}`;
    if (!(await adapter.exists(candidate))) return candidate;
  }
  throw new Error(`Cannot find available import path for ${path}`);
}

class ObsidianReviewLogAdapter implements ReviewLogAdapter {
  constructor(
    private readonly adapter: ReviewLogAdapter
  ) {}

  exists(path: string): Promise<boolean> {
    return this.adapter.exists(path);
  }

  list(path: string): Promise<{ files: string[]; folders: string[] }> {
    return this.adapter.list(path);
  }

  mkdir(path: string): Promise<void> {
    return this.adapter.mkdir(path);
  }

  read(path: string): Promise<string> {
    return this.adapter.read(path);
  }

  write(path: string, data: string): Promise<void> {
    return this.adapter.write(path, data);
  }
}
