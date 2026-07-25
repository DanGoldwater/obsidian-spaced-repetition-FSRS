import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import initSqlJs from "sql.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const vault = process.env.SR_FSRS_TEST_VAULT ?? "/tmp/obsidian-sr-fsrs-vault";
const userData = process.env.SR_FSRS_TEST_USER_DATA ?? "/tmp/obsidian-sr-fsrs-userdata";
const home = process.env.SR_FSRS_TEST_HOME ?? "/tmp/obsidian-sr-fsrs-home";
const pluginDir = join(vault, ".obsidian", "plugins", "spaced-repetition-fsrs");

await rm(vault, { recursive: true, force: true });
await rm(userData, { recursive: true, force: true });
await rm(home, { recursive: true, force: true });
await mkdir(pluginDir, { recursive: true });
await mkdir(join(vault, ".obsidian"), { recursive: true });
await mkdir(join(vault, "Languages"), { recursive: true });
await mkdir(join(vault, "Languages", "Spanish"), { recursive: true });
await mkdir(join(vault, "Science", "Biology"), { recursive: true });
await mkdir(join(vault, "Import Fixtures"), { recursive: true });
await mkdir(userData, { recursive: true });
await mkdir(join(home, ".config", "obsidian"), { recursive: true });

await cp(join(root, "main.js"), join(pluginDir, "main.js"));
await cp(join(root, "manifest.json"), join(pluginDir, "manifest.json"));
await cp(join(root, "styles.css"), join(pluginDir, "styles.css"));

await writeFile(
  join(vault, ".obsidian", "community-plugins.json"),
  JSON.stringify(["spaced-repetition-fsrs"], null, 2)
);
await writeFile(
  join(vault, ".obsidian", "app.json"),
  JSON.stringify({ promptDelete: false }, null, 2)
);
await writeFile(
  join(vault, "Languages", "French.md"),
  [
    "# French",
    "",
    "bonjour **mot** :: hello **word**",
    "",
    "Comment ca va?",
    "::",
    "How are you?",
    "",
    "FSRS tracks {{stability}} and {{difficulty}} :: memory state",
    "",
    "The capital is {{Paris::city}} :: geography",
    "",
    "Use \\{{braces}} literally :: answer"
  ].join("\n")
);
await writeFile(
  join(vault, "Languages", "Spanish", "Basics.md"),
  ["# Spanish", "", "hola :: hello", "", "gracias :: thank you"].join("\n")
);
await writeFile(
  join(vault, "Science", "Biology", "Cells.md"),
  ["# Cells", "", "Powerhouse of the cell :: mitochondrion", "", "Cell boundary :: membrane"].join("\n")
);
await writeFile(join(vault, "Import Fixtures", "basic.apkg"), await makeLegacyAnkiFixture(root));
await writeFile(
  join(userData, "obsidian.json"),
  JSON.stringify(vaultRegistry(vault), null, 2)
);
await writeFile(
  join(home, ".config", "obsidian", "obsidian.json"),
  JSON.stringify(vaultRegistry(vault), null, 2)
);

console.log(vault);

function vaultRegistry(path) {
  return {
    vaults: {
      "sr-fsrs-dummy": {
        path,
        open: true
      }
    }
  };
}

async function makeLegacyAnkiFixture(rootPath) {
  const SQL = await initSqlJs({
    locateFile: (file) => join(rootPath, "node_modules", "sql.js", "dist", file)
  });
  const db = new SQL.Database();
  const models = {
    "101": {
      id: 101,
      name: "Basic",
      type: 0,
      flds: [{ name: "Front" }, { name: "Back" }],
      tmpls: [{ name: "Card 1", qfmt: "{{Front}}", afmt: "{{Back}}" }]
    }
  };
  const decks = {
    "1": { id: 1, name: "Default" },
    "7": { id: 7, name: "Imported::Smoke" }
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
    "smoke-guid",
    101,
    "Anki front <img src=\"smoke.png\">\x1fAnki back [sound:smoke.mp3]",
    ""
  ]);
  db.run("INSERT INTO cards VALUES (?, ?, ?, ?, ?)", [2001, 1001, 7, 0, 0]);
  db.run("INSERT INTO revlog VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
    1_785_000_000_000,
    2001,
    4,
    1,
    0,
    2500,
    700,
    1
  ]);

  const packageBytes = zipSync({
    "collection.anki2": db.export(),
    media: new TextEncoder().encode(JSON.stringify({ "0": "smoke.png", "1": "smoke.mp3" })),
    "0": new Uint8Array([1, 2, 3]),
    "1": new Uint8Array([4, 5])
  });
  db.close();
  return packageBytes;
}
