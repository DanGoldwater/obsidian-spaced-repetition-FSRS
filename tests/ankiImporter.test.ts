import { zipSync } from "fflate";
import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import { importAnkiPackage } from "../src/ankiImporter";

describe("importAnkiPackage", () => {
  it("imports legacy Anki basic, reversed, cloze cards and review history", async () => {
    const SQL = await initSqlJs({
      locateFile: (file) => `node_modules/sql.js/dist/${file}`
    });
    const db = new SQL.Database();
    const models = {
      "101": {
        id: 101,
        name: "Basic",
        type: 0,
        flds: [{ name: "Front" }, { name: "Back" }],
        tmpls: [{ name: "Card 1", qfmt: "{{Front}}", afmt: "{{FrontSide}}<hr id=answer>{{Back}}" }]
      },
      "102": {
        id: 102,
        name: "Basic and reversed",
        type: 0,
        flds: [{ name: "Front" }, { name: "Back" }],
        tmpls: [
          { name: "Forward", qfmt: "{{Front}}", afmt: "{{Back}}" },
          { name: "Reverse", qfmt: "{{Back}}", afmt: "{{Front}}" }
        ]
      },
      "103": {
        id: 103,
        name: "Cloze",
        type: 1,
        flds: [{ name: "Text" }, { name: "Extra" }],
        tmpls: [{ name: "Cloze", qfmt: "{{cloze:Text}}", afmt: "{{cloze:Text}}<br>{{Extra}}" }]
      }
    };
    const decks = {
      "1": { id: 1, name: "Default" },
      "7": { id: 7, name: "Languages::French" }
    };

    db.exec(`
      CREATE TABLE col (models TEXT NOT NULL, decks TEXT NOT NULL);
      CREATE TABLE notes (id INTEGER PRIMARY KEY, guid TEXT NOT NULL, mid INTEGER NOT NULL, flds TEXT NOT NULL, tags TEXT NOT NULL);
      CREATE TABLE cards (id INTEGER PRIMARY KEY, nid INTEGER NOT NULL, did INTEGER NOT NULL, ord INTEGER NOT NULL, queue INTEGER NOT NULL);
      CREATE TABLE revlog (id INTEGER PRIMARY KEY, cid INTEGER NOT NULL, ease INTEGER NOT NULL, ivl INTEGER NOT NULL, lastIvl INTEGER NOT NULL, factor INTEGER NOT NULL, time INTEGER NOT NULL, type INTEGER NOT NULL);
    `);
    db.run("INSERT INTO col (models, decks) VALUES (?, ?)", [JSON.stringify(models), JSON.stringify(decks)]);
    db.run("INSERT INTO notes VALUES (?, ?, ?, ?, ?)", [
      1001,
      "abc123",
      101,
      "bonjour <img src=\"cat.png\">\x1fhello [sound:voice.mp3]",
      ""
    ]);
    db.run("INSERT INTO notes VALUES (?, ?, ?, ?, ?)", [1002, "rev456", 102, "chat\x1fcat", ""]);
    db.run("INSERT INTO notes VALUES (?, ?, ?, ?, ?)", [1003, "cloze789", 103, "Paris is {{c1::France}}'s capital\x1fgeo", ""]);
    db.run("INSERT INTO cards VALUES (?, ?, ?, ?, ?)", [2001, 1001, 7, 0, 0]);
    db.run("INSERT INTO cards VALUES (?, ?, ?, ?, ?)", [2002, 1002, 7, 0, -1]);
    db.run("INSERT INTO cards VALUES (?, ?, ?, ?, ?)", [2003, 1002, 7, 1, 0]);
    db.run("INSERT INTO cards VALUES (?, ?, ?, ?, ?)", [2004, 1003, 7, 0, 0]);
    db.run("INSERT INTO revlog VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [1_785_000_000_000, 2001, 3, 1, 0, 2500, 1200, 1]);
    db.run("INSERT INTO revlog VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [1_785_000_010_000, 2001, 0, 1, 0, 0, 0, 4]);
    db.run("INSERT INTO revlog VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [1_785_000_020_000, 2004, 1, 1, 0, 2500, 900, 0]);

    const apkg = zipSync({
      "collection.anki2": db.export(),
      media: new TextEncoder().encode(JSON.stringify({ "0": "cat.png", "1": "voice.mp3" })),
      "0": new Uint8Array([1, 2, 3]),
      "1": new Uint8Array([4, 5])
    });
    const result = await importAnkiPackage({
      packageBytes: apkg,
      SQL,
      deviceId: "dev-test",
      now: new Date("2026-07-18T12:00:00.000Z")
    });

    const deckFile = result.files.find((file) => file.path === "Imported from Anki/Languages/French.md");
    expect(deckFile?.content).toContain("bonjour !\\[\\[Imported from Anki/Media/cat.png\\]\\] :: hello !\\[\\[Imported from Anki/Media/voice.mp3\\]\\] ^srs-anki-abc123-0");
    expect(deckFile?.content).toContain("chat :: cat ^srs-anki-rev456-0");
    expect(deckFile?.content).toContain("cat :: chat ^srs-anki-rev456-1");
    expect(deckFile?.content).toContain("Paris is {{France}}'s capital geo ::  ^srs-anki-cloze789-0");
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "review",
          cardId: "srs-anki-abc123-0",
          rating: "good",
          elapsedMs: 1200
        }),
        expect.objectContaining({
          type: "review",
          cardId: "srs-anki-cloze789-0#cloze-1",
          rating: "again",
          elapsedMs: 900
        }),
        expect.objectContaining({
          type: "suspend-card",
          cardId: "srs-anki-rev456-0",
          suspended: true
        })
      ])
    );
    expect(result.importedCards).toBe(4);
    expect(result.importedReviewEvents).toBe(2);
    expect(result.skippedCards).toBe(0);
    expect(result.report).toContain("Imported cards: 4");
    expect(result.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "Imported from Anki/Media/cat.png", data: new Uint8Array([1, 2, 3]) }),
        expect.objectContaining({ path: "Imported from Anki/Media/voice.mp3", data: new Uint8Array([4, 5]) })
      ])
    );
    db.close();
  });

  it("imports modern schema-18 Anki packages with zstd-compressed collection and media", async () => {
    const SQL = await initSqlJs({
      locateFile: (file) => `node_modules/sql.js/dist/${file}`
    });
    const db = new SQL.Database();
    db.exec(`
      CREATE TABLE notetypes (
        id integer NOT NULL PRIMARY KEY,
        name text NOT NULL,
        mtime_secs integer NOT NULL,
        usn integer NOT NULL,
        config blob NOT NULL
      );
      CREATE TABLE fields (
        ntid integer NOT NULL,
        ord integer NOT NULL,
        name text NOT NULL,
        config blob NOT NULL,
        PRIMARY KEY (ntid, ord)
      );
      CREATE TABLE templates (
        ntid integer NOT NULL,
        ord integer NOT NULL,
        name text NOT NULL,
        mtime_secs integer NOT NULL,
        usn integer NOT NULL,
        config blob NOT NULL,
        PRIMARY KEY (ntid, ord)
      );
      CREATE TABLE decks (
        id integer NOT NULL PRIMARY KEY,
        name text NOT NULL,
        mtime_secs integer NOT NULL,
        usn integer NOT NULL,
        common blob NOT NULL,
        kind blob NOT NULL
      );
      CREATE TABLE notes (id INTEGER PRIMARY KEY, guid TEXT NOT NULL, mid INTEGER NOT NULL, flds TEXT NOT NULL, tags TEXT NOT NULL);
      CREATE TABLE cards (id INTEGER PRIMARY KEY, nid INTEGER NOT NULL, did INTEGER NOT NULL, ord INTEGER NOT NULL, queue INTEGER NOT NULL);
      CREATE TABLE revlog (id INTEGER PRIMARY KEY, cid INTEGER NOT NULL, ease INTEGER NOT NULL, ivl INTEGER NOT NULL, lastIvl INTEGER NOT NULL, factor INTEGER NOT NULL, time INTEGER NOT NULL, type INTEGER NOT NULL);
    `);
    db.run("INSERT INTO notetypes VALUES (?, ?, ?, ?, ?)", [201, "Modern Basic", 0, 0, protoMessage([[1, 0]])]);
    db.run("INSERT INTO fields VALUES (?, ?, ?, ?)", [201, 0, "Front", new Uint8Array()]);
    db.run("INSERT INTO fields VALUES (?, ?, ?, ?)", [201, 1, "Back", new Uint8Array()]);
    db.run("INSERT INTO templates VALUES (?, ?, ?, ?, ?, ?)", [
      201,
      0,
      "Card 1",
      0,
      0,
      protoMessage([
        [1, "{{Front}}"],
        [2, "{{Back}}"]
      ])
    ]);
    db.run("INSERT INTO decks VALUES (?, ?, ?, ?, ?, ?)", [
      77,
      "Modern\x1fDeck",
      0,
      0,
      new Uint8Array(),
      new Uint8Array()
    ]);
    db.run("INSERT INTO notes VALUES (?, ?, ?, ?, ?)", [
      3001,
      "modern-guid",
      201,
      "front <img src=\"modern.png\">\x1fback [sound:modern.mp3]",
      ""
    ]);
    db.run("INSERT INTO cards VALUES (?, ?, ?, ?, ?)", [4001, 3001, 77, 0, 0]);
    db.run("INSERT INTO revlog VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [1_785_100_000_000, 4001, 4, 1, 0, 2500, 700, 1]);

    const apkg = zipSync({
      meta: protoMessage([[1, 3]]),
      "collection.anki21b": db.export(),
      media: protoMessage([
        [1, protoMessage([[1, "modern.png"], [2, 3], [3, new Uint8Array([0])]])],
        [1, protoMessage([[1, "modern.mp3"], [2, 2], [3, new Uint8Array([1])]])]
      ]),
      "0": new Uint8Array([7, 8, 9]),
      "1": new Uint8Array([10, 11]),
      "collection.anki2": new Uint8Array([0])
    });

    const result = await importAnkiPackage({
      packageBytes: apkg,
      SQL,
      deviceId: "dev-test",
      now: new Date("2026-07-18T12:00:00.000Z"),
      decompress: (bytes) => bytes
    });

    const deckFile = result.files.find((file) => file.path === "Imported from Anki/Modern/Deck.md");
    expect(deckFile?.content).toContain("front !\\[\\[Imported from Anki/Media/modern.png\\]\\] :: back !\\[\\[Imported from Anki/Media/modern.mp3\\]\\] ^srs-anki-modern-guid-0");
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "review",
          cardId: "srs-anki-modern-guid-0",
          rating: "easy",
          elapsedMs: 700
        })
      ])
    );
    expect(result.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "Imported from Anki/Media/modern.png", data: new Uint8Array([7, 8, 9]) }),
        expect.objectContaining({ path: "Imported from Anki/Media/modern.mp3", data: new Uint8Array([10, 11]) })
      ])
    );
    expect(result.warnings).toEqual([]);
    db.close();
  });
});

type ProtoValue = number | string | Uint8Array;

function protoMessage(fields: [number, ProtoValue][]): Uint8Array {
  const bytes: number[] = [];
  for (const [fieldNumber, value] of fields) {
    if (typeof value === "number") {
      bytes.push(...varint((fieldNumber << 3) | 0), ...varint(value));
    } else {
      const encoded = typeof value === "string" ? new TextEncoder().encode(value) : value;
      bytes.push(...varint((fieldNumber << 3) | 2), ...varint(encoded.length), ...encoded);
    }
  }
  return new Uint8Array(bytes);
}

function varint(value: number): number[] {
  const bytes: number[] = [];
  let current = value;
  while (current > 0x7f) {
    bytes.push((current & 0x7f) | 0x80);
    current >>>= 7;
  }
  bytes.push(current);
  return bytes;
}
