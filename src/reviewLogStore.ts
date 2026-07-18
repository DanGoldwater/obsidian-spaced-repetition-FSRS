import type { RevlogEvent } from "./domain";
import { mergeEvents, parseJsonlEventsTolerant, serializeEvent } from "./revlog";

export interface ListedFiles {
  files: string[];
  folders: string[];
}

export interface ReviewLogAdapter {
  exists(path: string): Promise<boolean>;
  list(path: string): Promise<ListedFiles>;
  mkdir(path: string): Promise<void>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
}

export class ReviewLogStore {
  constructor(
    private readonly adapter: ReviewLogAdapter,
    private readonly folder: string,
    private readonly deviceId: string
  ) {}

  async ensureReady(): Promise<void> {
    if (!(await this.adapter.exists(this.folder))) {
      await this.adapter.mkdir(this.folder);
    }
  }

  async append(event: RevlogEvent): Promise<void> {
    await this.appendMany([event]);
  }

  async appendMany(events: readonly RevlogEvent[]): Promise<void> {
    for (const event of events) {
      if (event.deviceId !== this.deviceId) {
        throw new Error(`Cannot append event for foreign device ${event.deviceId}`);
      }
    }
    if (events.length === 0) return;
    await this.ensureReady();
    const path = this.deviceLogPath();
    const existing = (await this.adapter.exists(path)) ? await this.adapter.read(path) : "";
    this.assertWritableDeviceLog(existing, path);
    await this.adapter.write(path, `${existing}${events.map(serializeEvent).join("")}`);
  }

  async readMerged(): Promise<RevlogEvent[]> {
    await this.ensureReady();
    const listed = await this.adapter.list(this.folder);
    const logs: RevlogEvent[][] = [];

    for (const file of listed.files) {
      if (!isReviewLogFile(file)) continue;
      logs.push(parseJsonlEventsTolerant(await this.adapter.read(file)).events);
    }

    return mergeEvents(logs);
  }

  deviceLogPath(): string {
    return `${this.folder}/revlog.${this.deviceId}.jsonl`;
  }

  private assertWritableDeviceLog(jsonl: string, path: string): void {
    const parsed = parseJsonlEventsTolerant(jsonl);
    const foreignEvent = parsed.events.find((event) => event.deviceId !== this.deviceId);
    if (foreignEvent) {
      throw new Error(
        `Refusing to append to ${path}: found event for foreign device ${foreignEvent.deviceId}`
      );
    }
  }
}

function isReviewLogFile(path: string): boolean {
  return /(?:^|\/)revlog\.[A-Za-z0-9_-]+\.jsonl$/.test(path);
}
