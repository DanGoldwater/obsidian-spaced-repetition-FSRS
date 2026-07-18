import { unzipSync } from "fflate";
import { decompress as decompressZstd } from "fzstd";
import TurndownService from "turndown";
import type { ReviewEvent, RevlogEvent, ReviewRating } from "./domain";
import type { SqlJsStatic, Database, SqlValue } from "sql.js";

const FIELD_SEPARATOR = "\x1f";
const IMPORT_ROOT = "Imported from Anki";
const REPORT_PATH = `${IMPORT_ROOT}/Anki import report.md`;

export interface ImportedAnkiFile {
  path: string;
  content?: string;
  data?: Uint8Array;
}

export interface AnkiImportResult {
  files: ImportedAnkiFile[];
  events: RevlogEvent[];
  reportPath: string;
  report: string;
  importedCards: number;
  importedReviewEvents: number;
  skippedCards: number;
  warnings: string[];
}

interface AnkiDeck {
  id: number;
  name: string;
}

interface AnkiModel {
  id: number;
  name: string;
  type: number;
  fields: string[];
  templates: AnkiTemplate[];
}

interface AnkiTemplate {
  name: string;
  questionFormat: string;
  answerFormat: string;
}

interface AnkiNote {
  id: number;
  guid: string;
  modelId: number;
  fields: string[];
  tags: string;
}

interface AnkiCard {
  id: number;
  noteId: number;
  deckId: number;
  ord: number;
  queue: number;
}

interface AnkiReviewRow {
  id: number;
  cardId: number;
  ease: number;
  time: number;
  type: number;
  factor: number;
}

interface ImportWarning {
  guid?: string;
  deck?: string;
  reason: string;
}

interface ImportMedia {
  files: ImportedAnkiFile[];
  byOriginalName: Map<string, string>;
  warnings: ImportWarning[];
}

interface CollectionMetadata {
  models: Map<number, AnkiModel>;
  decks: Map<number, AnkiDeck>;
}

export async function importAnkiPackage(input: {
  packageBytes: Uint8Array;
  SQL: SqlJsStatic;
  deviceId: string;
  now?: Date;
  decompress?: (bytes: Uint8Array) => Uint8Array;
}): Promise<AnkiImportResult> {
  const now = input.now ?? new Date();
  const decompress = input.decompress ?? decompressZstd;
  const zip = unzipSync(input.packageBytes);
  const collectionBytes = collectionFromPackage(zip, decompress);
  const media = mediaFromPackage(zip, decompress);
  const db = new input.SQL.Database(collectionBytes);
  const warnings: ImportWarning[] = [];
  warnings.push(...media.warnings);

  try {
    const collection = getCollectionMetadata(db);
    const models = collection.models;
    const decks = collection.decks;
    const notes = new Map(queryNotes(db).map((note) => [note.id, note]));
    const reviewsByCard = groupReviewRows(queryReviewRows(db));
    const filesByPath = new Map<string, string[]>();
    const events: RevlogEvent[] = [];
    let importedCards = 0;
    let skippedCards = 0;

    for (const card of queryCards(db)) {
      const note = notes.get(card.noteId);
      const model = note ? models.get(note.modelId) : undefined;
      const deck = decks.get(card.deckId) ?? decks.get(1);

      if (!note || !model || !deck) {
        skippedCards += 1;
        warnings.push({ reason: `Skipped card ${card.id}: missing note, note type, or deck metadata.` });
        continue;
      }

      const rendered = renderImportedCard({ card, note, model, mediaNames: media.byOriginalName });
      if (!rendered) {
        skippedCards += 1;
        warnings.push({
          guid: note.guid,
          deck: deck.name,
          reason: `Skipped unsupported note type '${model.name}' template ${card.ord}.`
        });
        continue;
      }

      const deckPath = `${IMPORT_ROOT}/${sanitizeDeckName(deck.name)}.md`;
      const lines = filesByPath.get(deckPath) ?? [`# ${deck.name}`, ""];
      lines.push(rendered.markdown, "");
      filesByPath.set(deckPath, lines);
      importedCards += 1;

      for (const row of reviewsByCard.get(card.id) ?? []) {
        const event = reviewRowToEvent(row, rendered.cardId, input.deviceId);
        if (event) events.push(event);
      }

      if (card.queue === -1) {
        events.push({
          id: `anki-suspend-${card.id}`,
          version: 1,
          type: "suspend-card",
          deviceId: input.deviceId,
          cardId: rendered.cardId,
          createdAt: now.toISOString(),
          suspended: true
        });
      } else if (card.queue === -2 || card.queue === -3) {
        const buriedUntil = new Date(now);
        buriedUntil.setDate(buriedUntil.getDate() + 1);
        buriedUntil.setHours(0, 0, 0, 0);
        events.push({
          id: `anki-bury-${card.id}`,
          version: 1,
          type: "bury-card",
          deviceId: input.deviceId,
          cardId: rendered.cardId,
          createdAt: now.toISOString(),
          buriedUntil: buriedUntil.toISOString()
        });
      }
    }

    const files = [...filesByPath.entries()].map(([path, lines]) => ({
      path,
      content: lines.join("\n")
    }));
    const warningText = warnings.map((warning) => formatWarning(warning));
    const report = buildReport({
      importedCards,
      importedReviewEvents: events.filter((event) => event.type === "review").length,
      skippedCards,
      warnings: warningText
    });

    return {
      files: [...files, ...media.files, { path: REPORT_PATH, content: report }],
      events: sortEvents(events),
      reportPath: REPORT_PATH,
      report,
      importedCards,
      importedReviewEvents: events.filter((event) => event.type === "review").length,
      skippedCards,
      warnings: warningText
    };
  } finally {
    db.close();
  }
}

function collectionFromPackage(zip: Record<string, Uint8Array>, decompress: (bytes: Uint8Array) => Uint8Array): Uint8Array {
  if (zip.meta && zip["collection.anki21b"]) return decompress(zip["collection.anki21b"]);
  if (zip["collection.anki21"]) return zip["collection.anki21"];
  if (zip["collection.anki2"]) return zip["collection.anki2"];
  throw new Error("Anki package does not contain collection.anki2, collection.anki21, or collection.anki21b.");
}

function mediaFromPackage(zip: Record<string, Uint8Array>, decompress: (bytes: Uint8Array) => Uint8Array): ImportMedia {
  if (!zip.media) return { files: [], byOriginalName: new Map(), warnings: [] };

  if (zip.meta) {
    return modernMediaFromPackage(zip, decompress);
  }

  const files: ImportedAnkiFile[] = [];
  const byOriginalName = new Map<string, string>();
  const warnings: ImportWarning[] = [];
  const allocatedPaths = new Set<string>();
  let manifest: Record<string, string>;

  try {
    manifest = JSON.parse(new TextDecoder().decode(zip.media)) as Record<string, string>;
  } catch (_error) {
    return {
      files,
      byOriginalName,
      warnings: [{ reason: "Skipped Anki media: legacy media manifest is not valid JSON." }]
    };
  }

  for (const [entryName, originalName] of Object.entries(manifest)) {
    const data = zip[entryName];
    if (!data) {
      warnings.push({ reason: `Skipped missing Anki media entry ${entryName} (${originalName}).` });
      continue;
    }
    const path = uniqueImportPath(`${IMPORT_ROOT}/Media/${sanitizeAttachmentName(originalName)}`, allocatedPaths);
    allocatedPaths.add(path);
    files.push({ path, data });
    byOriginalName.set(originalName, path);
  }

  return { files, byOriginalName, warnings };
}

function modernMediaFromPackage(zip: Record<string, Uint8Array>, decompress: (bytes: Uint8Array) => Uint8Array): ImportMedia {
  const files: ImportedAnkiFile[] = [];
  const byOriginalName = new Map<string, string>();
  const warnings: ImportWarning[] = [];
  const allocatedPaths = new Set<string>();
  let entries: MediaEntry[];

  try {
    entries = decodeMediaEntries(decompress(zip.media));
  } catch (_error) {
    return {
      files,
      byOriginalName,
      warnings: [{ reason: "Skipped Anki media: modern media manifest could not be decoded." }]
    };
  }

  entries.forEach((entry, index) => {
    const entryName = String(entry.legacyZipFilename ?? index);
    const compressed = zip[entryName];
    if (!compressed) {
      warnings.push({ reason: `Skipped missing Anki media entry ${entryName} (${entry.name}).` });
      return;
    }
    let data: Uint8Array;
    try {
      data = decompress(compressed);
    } catch (_error) {
      warnings.push({ reason: `Skipped Anki media entry ${entryName} (${entry.name}): zstd decompression failed.` });
      return;
    }
    const path = uniqueImportPath(`${IMPORT_ROOT}/Media/${sanitizeAttachmentName(entry.name)}`, allocatedPaths);
    allocatedPaths.add(path);
    files.push({ path, data });
    byOriginalName.set(entry.name, path);
  });

  return { files, byOriginalName, warnings };
}

function hasTable(db: Database, table: string): boolean {
  const statement = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  statement.bind([table]);
  try {
    return statement.step();
  } finally {
    statement.free();
  }
}

function getCollectionMetadata(db: Database): CollectionMetadata {
  if (hasTable(db, "notetypes") && hasTable(db, "fields") && hasTable(db, "templates") && hasTable(db, "decks")) {
    return {
      models: queryModernModels(db),
      decks: queryModernDecks(db)
    };
  }
  if (!hasTable(db, "col")) {
    throw new Error("Unsupported Anki collection schema: missing legacy col table and modern notetype/deck tables.");
  }
  const result = db.exec("SELECT models, decks FROM col LIMIT 1");
  const row = result[0]?.values[0];
  if (!row) throw new Error("Anki collection has no collection metadata row.");
  return {
    models: parseModels(String(row[0] ?? "{}")),
    decks: parseDecks(String(row[1] ?? "{}"))
  };
}

function queryModernModels(db: Database): Map<number, AnkiModel> {
  const fieldsByModel = new Map<number, string[]>();
  for (const row of query(db, "SELECT ntid, ord, name FROM fields ORDER BY ntid, ord")) {
    const id = Number(row.ntid);
    const fields = fieldsByModel.get(id) ?? [];
    fields[Number(row.ord)] = String(row.name ?? "");
    fieldsByModel.set(id, fields);
  }

  const templatesByModel = new Map<number, AnkiTemplate[]>();
  for (const row of query(db, "SELECT ntid, ord, name, config FROM templates ORDER BY ntid, ord")) {
    const id = Number(row.ntid);
    const templates = templatesByModel.get(id) ?? [];
    const config = decodeTemplateConfig(asBytes(row.config));
    templates[Number(row.ord)] = {
      name: String(row.name ?? ""),
      questionFormat: config.questionFormat,
      answerFormat: config.answerFormat
    };
    templatesByModel.set(id, templates);
  }

  return new Map(
    query(db, "SELECT id, name, config FROM notetypes ORDER BY id").map((row) => {
      const id = Number(row.id);
      return [
        id,
        {
          id,
          name: String(row.name ?? "Unknown"),
          type: decodeNotetypeKind(asBytes(row.config)),
          fields: fieldsByModel.get(id) ?? [],
          templates: templatesByModel.get(id) ?? []
        }
      ];
    })
  );
}

function queryModernDecks(db: Database): Map<number, AnkiDeck> {
  return new Map(
    query(db, "SELECT id, name FROM decks ORDER BY id").map((row) => [
      Number(row.id),
      {
        id: Number(row.id),
        name: String(row.name ?? "Default").replaceAll(FIELD_SEPARATOR, "::")
      }
    ])
  );
}

function parseModels(json: string): Map<number, AnkiModel> {
  const parsed = JSON.parse(json) as Record<string, any>;
  return new Map(
    Object.values(parsed).map((model) => [
      Number(model.id),
      {
        id: Number(model.id),
        name: String(model.name ?? "Unknown"),
        type: Number(model.type ?? 0),
        fields: (model.flds ?? []).map((field: any) => String(field.name ?? "")),
        templates: (model.tmpls ?? []).map((template: any) => ({
          name: String(template.name ?? ""),
          questionFormat: String(template.qfmt ?? ""),
          answerFormat: String(template.afmt ?? "")
        }))
      }
    ])
  );
}

function parseDecks(json: string): Map<number, AnkiDeck> {
  const parsed = JSON.parse(json) as Record<string, any>;
  return new Map(
    Object.values(parsed).map((deck) => [
      Number(deck.id),
      {
        id: Number(deck.id),
        name: String(deck.name ?? "Default")
      }
    ])
  );
}

function queryNotes(db: Database): AnkiNote[] {
  return query(db, "SELECT id, guid, mid, flds, tags FROM notes").map((row) => ({
    id: Number(row.id),
    guid: String(row.guid),
    modelId: Number(row.mid),
    fields: String(row.flds ?? "").split(FIELD_SEPARATOR),
    tags: String(row.tags ?? "")
  }));
}

function queryCards(db: Database): AnkiCard[] {
  return query(db, "SELECT id, nid, did, ord, queue FROM cards ORDER BY nid, ord").map((row) => ({
    id: Number(row.id),
    noteId: Number(row.nid),
    deckId: Number(row.did),
    ord: Number(row.ord),
    queue: Number(row.queue)
  }));
}

function queryReviewRows(db: Database): AnkiReviewRow[] {
  if (!hasTable(db, "revlog")) return [];
  return query(db, "SELECT id, cid, ease, time, type, factor FROM revlog ORDER BY id").map((row) => ({
    id: Number(row.id),
    cardId: Number(row.cid),
    ease: Number(row.ease),
    time: Number(row.time),
    type: Number(row.type),
    factor: Number(row.factor)
  }));
}

function query(db: Database, sql: string): Record<string, unknown>[] {
  const statement = db.prepare(sql);
  const rows: Record<string, unknown>[] = [];
  try {
    while (statement.step()) rows.push(statement.getAsObject());
    return rows;
  } finally {
    statement.free();
  }
}

function asBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") return new TextEncoder().encode(value);
  return new Uint8Array();
}

function groupReviewRows(rows: AnkiReviewRow[]): Map<number, AnkiReviewRow[]> {
  const byCard = new Map<number, AnkiReviewRow[]>();
  for (const row of rows) {
    const current = byCard.get(row.cardId) ?? [];
    current.push(row);
    byCard.set(row.cardId, current);
  }
  return byCard;
}

function renderImportedCard(input: {
  card: AnkiCard;
  note: AnkiNote;
  model: AnkiModel;
  mediaNames: Map<string, string>;
}): { markdown: string; cardId: string } | null {
  const baseId = `srs-anki-${sanitizeId(input.note.guid)}-${input.card.ord}`;

  if (input.model.type === 1 || input.model.templates.some((template) => template.questionFormat.includes("{{cloze:"))) {
    const body = renderClozeFields(input.note, input.model, input.card.ord, input.mediaNames);
    if (!body) return null;
    return {
      markdown: `${body} ::  ^${baseId}`,
      cardId: `${baseId}#cloze-${input.card.ord + 1}`
    };
  }

  const template = input.model.templates[input.card.ord];
  if (!template) return null;
  if (hasUnsupportedTemplateSyntax(template.questionFormat) || hasUnsupportedTemplateSyntax(template.answerFormat)) return null;

  const question = normalizeInlineMarkdown(renderTemplate(template.questionFormat, input.note, input.model, input.mediaNames));
  const answer = normalizeInlineMarkdown(
    renderTemplate(stripFrontSide(template.answerFormat), input.note, input.model, input.mediaNames, question)
  );
  if (!question || !answer) return null;

  return {
    markdown: `${escapeCardDelimiter(question)} :: ${escapeCardDelimiter(answer)} ^${baseId}`,
    cardId: baseId
  };
}

function renderTemplate(
  template: string,
  note: AnkiNote,
  model: AnkiModel,
  mediaNames: Map<string, string>,
  frontSide = ""
): string {
  const byName = new Map(model.fields.map((name, index) => [name, note.fields[index] ?? ""]));
  const html = template.replace(/\{\{([^{}]+)}}/g, (_match, token: string) => {
    const fieldName = token.trim();
    if (fieldName === "FrontSide") return frontSide;
    const normalized = fieldName.replace(/^(text|hint|furigana|kana|kanji|type):/, "");
    return byName.get(normalized) ?? "";
  });
  return htmlToMarkdown(html, mediaNames);
}

function stripFrontSide(template: string): string {
  return template
    .replace(/\{\{FrontSide}}\s*<hr\b[^>]*>/gi, "")
    .replace(/\{\{FrontSide}}/g, "");
}

function renderClozeFields(note: AnkiNote, model: AnkiModel, ord: number, mediaNames: Map<string, string>): string {
  const clozeNumber = ord + 1;
  const markdown = note.fields
    .map((field) => htmlToMarkdown(field, mediaNames))
    .map((field) => convertAnkiClozes(field, clozeNumber))
    .filter(Boolean)
    .join(" ");
  return normalizeInlineMarkdown(markdown);
}

function convertAnkiClozes(markdown: string, clozeNumber: number): string {
  return markdown.replace(/\{\{c(\d+)::(.*?)(?:::.*?)?}}/g, (_match, number: string, text: string) => {
    return Number(number) === clozeNumber ? `{{${text}}}` : text;
  });
}

function htmlToMarkdown(html: string, mediaNames: Map<string, string>): string {
  return turndown.turndown(rewriteAnkiMedia(rewriteAnkiMath(html), mediaNames));
}

const turndown = new TurndownService({
  headingStyle: "atx",
  bulletListMarker: "-"
});

function rewriteAnkiMath(html: string): string {
  return html
    .replace(/\[\$\]([\s\S]*?)\[\/\$]/g, "\\($1\\)")
    .replace(/\[\$\$]([\s\S]*?)\[\/\$\$]/g, "\\[$1\\]")
    .replace(/\[latex]([\s\S]*?)\[\/latex]/g, "\\[$1\\]");
}

function rewriteAnkiMedia(html: string, mediaNames: Map<string, string>): string {
  return html
    .replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, (_match, src: string) => `![[${mediaPath(src, mediaNames)}]]`)
    .replace(/\[sound:([^\]]+)]/g, (_match, src: string) => `![[${mediaPath(src, mediaNames)}]]`);
}

function hasUnsupportedTemplateSyntax(template: string): boolean {
  return /\{\{[#/^]|<script\b/i.test(template);
}

function reviewRowToEvent(row: AnkiReviewRow, cardId: string, deviceId: string): ReviewEvent | null {
  if (row.ease < 1 || row.ease > 4) return null;
  if (row.type === 4 || row.type === 5) return null;
  return {
    id: `anki-review-${row.id}-${row.cardId}`,
    version: 1,
    type: "review",
    deviceId,
    cardId,
    createdAt: new Date(row.id).toISOString(),
    reviewedAt: new Date(row.id).toISOString(),
    rating: ratingFromAnkiEase(row.ease),
    elapsedMs: Math.max(0, row.time)
  };
}

function ratingFromAnkiEase(ease: number): ReviewRating {
  if (ease === 1) return "again";
  if (ease === 2) return "hard";
  if (ease === 3) return "good";
  return "easy";
}

function sortEvents(events: RevlogEvent[]): RevlogEvent[] {
  return [...events].sort((left, right) => {
    const byTime = left.createdAt.localeCompare(right.createdAt);
    return byTime === 0 ? left.id.localeCompare(right.id) : byTime;
  });
}

function sanitizeDeckName(name: string): string {
  return name
    .split(/::|\x1f/)
    .map((segment) => sanitizePathSegment(segment))
    .filter(Boolean)
    .join("/");
}

function sanitizeAttachmentName(name: string): string {
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  return sanitizePathSegment(slash === -1 ? name : name.slice(slash + 1));
}

function mediaPath(name: string, mediaNames: Map<string, string>): string {
  const decoded = decodeURIComponentSafe(name);
  return mediaNames.get(decoded) ?? mediaNames.get(name) ?? sanitizeAttachmentName(decoded);
}

function uniqueImportPath(path: string, allocatedPaths: Set<string>): string {
  if (!allocatedPaths.has(path)) return path;
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  const hasExtension = dot > slash;
  const base = hasExtension ? path.slice(0, dot) : path;
  const extension = hasExtension ? path.slice(dot) : "";
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base} ${index}${extension}`;
    if (!allocatedPaths.has(candidate)) return candidate;
  }
  throw new Error(`Cannot find available media path for ${path}`);
}

function sanitizePathSegment(segment: string): string {
  return segment.trim().replace(/[\\/:*?"<>|#^[\]]+/g, "-").replace(/\s+/g, " ") || "Deck";
}

function sanitizeId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "card";
}

function normalizeInlineMarkdown(markdown: string): string {
  return markdown.replace(/\s+/g, " ").trim();
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (_error) {
    return value;
  }
}

function escapeCardDelimiter(markdown: string): string {
  return markdown.replace(/::/g, "\\::");
}

function buildReport(input: {
  importedCards: number;
  importedReviewEvents: number;
  skippedCards: number;
  warnings: string[];
}): string {
  return [
    "# Anki import report",
    "",
    `Imported cards: ${input.importedCards}`,
    `Imported review events: ${input.importedReviewEvents}`,
    `Skipped cards: ${input.skippedCards}`,
    "",
    "## Warnings",
    "",
    input.warnings.length === 0 ? "None." : input.warnings.map((warning) => `- ${warning}`).join("\n"),
    ""
  ].join("\n");
}

function formatWarning(warning: ImportWarning): string {
  const parts = [];
  if (warning.guid) parts.push(`guid=${warning.guid}`);
  if (warning.deck) parts.push(`deck=${warning.deck}`);
  parts.push(warning.reason);
  return parts.join(" ");
}

interface MediaEntry {
  name: string;
  legacyZipFilename?: number;
}

function decodeNotetypeKind(bytes: Uint8Array): number {
  for (const field of readProtoFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 0) return Number(field.value);
  }
  return 0;
}

function decodeTemplateConfig(bytes: Uint8Array): { questionFormat: string; answerFormat: string } {
  let questionFormat = "";
  let answerFormat = "";
  for (const field of readProtoFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 2) questionFormat = decodeUtf8(field.value);
    if (field.fieldNumber === 2 && field.wireType === 2) answerFormat = decodeUtf8(field.value);
  }
  return { questionFormat, answerFormat };
}

function decodeMediaEntries(bytes: Uint8Array): MediaEntry[] {
  const entries: MediaEntry[] = [];
  for (const field of readProtoFields(bytes)) {
    if (field.fieldNumber !== 1 || field.wireType !== 2) continue;
    let name = "";
    let legacyZipFilename: number | undefined;
    for (const nested of readProtoFields(field.value)) {
      if (nested.fieldNumber === 1 && nested.wireType === 2) name = decodeUtf8(nested.value);
      if (nested.fieldNumber === 255 && nested.wireType === 0) legacyZipFilename = Number(nested.value);
    }
    if (name) entries.push({ name, legacyZipFilename });
  }
  return entries;
}

type ProtoField =
  | { fieldNumber: number; wireType: 0; value: bigint }
  | { fieldNumber: number; wireType: 2; value: Uint8Array };

function readProtoFields(bytes: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const key = readVarint(bytes, offset);
    offset = key.offset;
    const fieldNumber = Number(key.value >> 3n);
    const wireType = Number(key.value & 7n);

    if (wireType === 0) {
      const value = readVarint(bytes, offset);
      offset = value.offset;
      fields.push({ fieldNumber, wireType, value: value.value });
    } else if (wireType === 2) {
      const length = readVarint(bytes, offset);
      offset = length.offset;
      const end = offset + Number(length.value);
      fields.push({ fieldNumber, wireType, value: bytes.slice(offset, end) });
      offset = end;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType}`);
    }
  }
  return fields;
}

function readVarint(bytes: Uint8Array, start: number): { value: bigint; offset: number } {
  let value = 0n;
  let shift = 0n;
  let offset = start;
  while (offset < bytes.length) {
    const byte = bytes[offset];
    value |= BigInt(byte & 0x7f) << shift;
    offset += 1;
    if ((byte & 0x80) === 0) return { value, offset };
    shift += 7n;
  }
  throw new Error("Unexpected end of protobuf varint");
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}
