# Research: Feasible v1 scope for Anki collection import

## 1. File formats: .apkg / .colpkg — and can JS parse them?

### Package structure

Both `.apkg` (deck export) and `.colpkg` (collection export) are ZIP archives. Authoritative layout: `rslib/src/import_export/package/` in the Anki repo ([source tree](https://github.com/ankitects/anki/tree/main/rslib/src/import_export/package)).

Contents by package version ([`meta.rs`](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/import_export/package/meta.rs), [`import_export.proto`](https://raw.githubusercontent.com/ankitects/anki/main/proto/anki/import_export.proto)):

| Version | `meta` file | Collection DB | Schema | Compression | Media manifest |
|---|---|---|---|---|---|
| `LEGACY_1` | absent | `collection.anki2` | 11 | none | JSON `{"0": "cat.jpg", ...}` |
| `LEGACY_2` | absent | `collection.anki21` | 11 | none | JSON |
| `LATEST` (3) | protobuf `PackageMetadata` | `collection.anki21b` | 18 | **zstd** | zstd-compressed protobuf `MediaEntries { name, size, sha1 }` |

- Legacy packages have **no `meta` file**; version is inferred from which collection filename exists.
- Media files are stored at the zip root under numeric names `"0"`, `"1"`, `"2"`, … in both eras. In the new format each media file is **individually zstd-compressed**.
- New-format packages also contain a **dummy** `collection.anki2` with one note saying the package is too new for old clients ([`colpkg/export.rs`](https://github.com/ankitects/anki/blob/main/rslib/src/import_export/package/colpkg/export.rs)) — an importer must not mistake it for the real DB when `meta` says version 3.
- zstd is used at default level (3); zip entries holding zstd data use `Stored` (no double compression). The only pragma Anki's own importer runs is `integrity_check` — no exotic SQLite features needed to read the DB.

Timeline: new format introduced in Anki 2.1.50 ([release notes](https://github.com/ankitects/anki/releases/tag/2.1.50)); `.apkg` exports **default to the new format since Anki 23.10** ([release notes](https://github.com/ankitects/anki/releases/tag/23.10)). The export dialog's "Support older Anki versions" checkbox defaults to **unchecked** ([exporting.ui](https://raw.githubusercontent.com/ankitects/anki/main/qt/aqt/forms/exporting.ui), [manual](https://docs.ankiweb.net/exporting.html)). Conclusion: v1 must handle **both eras** — freshly exported files are zstd/anki21b, but AnkiWeb shared decks are frequently legacy.

### JS feasibility: pure JS/WASM — Node NOT required

The full pipeline is achievable without Node:

1. **Unzip**: [fflate](https://github.com/101arrowz/fflate) — pure JS, ~8 kB, streaming `Unzip` with per-file filters, actively maintained (v0.8.3, May 2026). (Alternative: `@zip.js/zip.js`.)
2. **zstd**: [fzstd](https://github.com/101arrowz/fzstd) — pure JS decompress-only, ~4 kB gzipped, streaming. Its only caveat (max backreference distance 2^25, ultra levels 20+) does not apply since Anki compresses at default level. WASM options ([@oneidentity/zstd-js](https://github.com/OneIdentity/zstd-js), [zstd-codec](https://github.com/yoshihitoh/zstd-codec)) are ~30–40% faster on >100 MB inputs but far heavier.
3. **SQLite**: [sql.js](https://github.com/sql-js/sql.js) opens directly from bytes — `new SQL.Database(uint8Array)` ([API docs](https://sql.js.org/documentation/Database.html)). Already a project dependency.
4. **Protobuf** (`meta` + new media manifest): both messages are tiny; decode with `protobufjs` or hand-rolled.

**Obsidian context**: [Obsidian mobile has no Node/Electron APIs](https://docs.obsidian.md/Plugins/Getting+started/Mobile+development), but nothing above needs them. The real constraint is **memory**: sql.js is fully in-memory, so peak usage during import is roughly zip bytes + decompressed DB + sql.js copy (~2–3× uncompressed DB size transiently). Fine on desktop; potentially tight on mobile webviews for 100k+-card collections. Mitigations: stream-unzip only the collection entry, extract media lazily one zip entry at a time, free the zip buffer before instantiating sql.js. So "desktop-only" would be a **product simplification, not a technical necessity** — mobile could be enabled later with a size guard.

## 2. Anki schema essentials

Primary sources: [schema11.sql](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/storage/schema11.sql), [AnkiDroid Database Structure wiki](https://github.com/ankidroid/Anki-Android/wiki/Database-Structure), [schema15 upgrade](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/storage/upgrades/schema15_upgrade.sql).

**Schema eras.** Schema 11 (legacy `.anki2`/`.anki21`): five tables — `col`, `notes`, `cards`, `revlog`, `graves` — with note types, decks, deck options as **JSON blobs** in `col.models` / `col.decks` / `col.dconf`. Schema 18 (`.anki21b`): separate `notetypes`, `fields`, `templates`, `decks`, `deck_config`, `config`, `tags` tables whose `config`/`common`/`kind` columns are **protobuf blobs, not JSON**. Practical consequence: **parsing schema 11 is much easier in JS** (pure JSON); schema 18 requires decoding Anki's protobuf notetype/deck messages. In the new-schema `decks` table, hierarchy separators are stored as `0x1f` rather than `::` ([decks/name.rs](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/decks/name.rs)); schema-11 JSON uses `::` directly.

**notes**: `id` (epoch ms = creation time), `guid` (stable identity — preserve it for future re-import/dedup), `mid` (note type id), `flds` (field values joined by `0x1f`), `tags` (space-separated), `sfld`, `csum`.

**cards**: `id` (ms), `nid`, `did` (deck), `ord` (template index; for cloze = cloze number − 1), `type` (0 new / 1 learning / 2 review / 3 relearning), `queue` (−1 suspended, −2/−3 buried, 4 preview), `due` (**polymorphic**: position for new, epoch seconds for learning, *days since `col.crt`* for review — due date ≈ `crt + due*86400`), `ivl` (days), `factor` (per-mille ease, 2500 = 250%), `reps`, `lapses`, `odid`/`odue` (filtered-deck originals), and `data` — see FSRS state below.

**cards.data — FSRS memory state is plain JSON** ([card/data.rs](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/storage/card/data.rs)): keys `"s"` (stability), `"d"` (difficulty), `"dr"` (desired retention), `"decay"` (FSRS-6 per-card decay), `"pos"`, `"lrt"` (last review time, seconds), `"cd"` (custom data). Present in Anki 23.10+ collections with FSRS enabled; readable in both schema eras since `data` exists in schema 11 too.

**revlog** ([revlog/mod.rs](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/revlog/mod.rs), [stats.proto](https://raw.githubusercontent.com/ankitects/anki/main/proto/anki/stats.proto)): `id` (epoch ms of review, primary key), `cid`, `ease` (1–4 = Again/Hard/Good/Easy; **0** for manual entries), `ivl`/`lastIvl` (**negative = seconds, positive = days**), `factor`, `time` (ms taken, capped 60 s), `type` = `LEARNING=0, REVIEW=1, RELEARNING=2, FILTERED=3, MANUAL=4, RESCHEDULED=5`. Type 4 = Set Due Date / Forget (Forget distinguished by `ease_factor == 0`); type 5 = automatic reschedule-on-parameter-change. Maps naturally onto our append-only revlog table.

**Note types & cloze** ([template docs](https://docs.ankiweb.net/templates/generation.html), [editing docs](https://docs.ankiweb.net/editing.html)): a note type = fields + N card templates (`qfmt`/`afmt` mustache); each template generates one card per note (`ord` = template index); conditional `{{#Field}}…{{/Field}}` suppresses card generation for blank fronts. Cloze note types have a single template with `{{cloze:Field}}`; deletions are stored **inline in field text** as `{{c1::text}}` / `{{c1::text::hint}}` — one card per cloze index. This is nearly identical to our authoring syntax, which makes cloze the easiest high-value import.

**Template features that complicate rendering** ([field docs](https://docs.ankiweb.net/templates/fields.html)): `{{FrontSide}}`, `{{type:Field}}`, `{{hint:Field}}`, `{{tts …}}`, `{{furigana:}}`/`{{kana:}}`/`{{kanji:}}`, `{{text:}}`, metadata specials (`{{Tags}}`, `{{Deck}}`, …), and JS/CSS in templates.

## 3. Mapping challenges

### 3.1 Multi-template note types → multiple markdown cards

An Anki note with k templates yields k `cards` rows sharing `nid`, distinguished by `ord`. For v1: **Basic** (1 template) → one `Q :: A` line; **Basic (and reversed card)** (2 templates) → either a bidirectional-card syntax if we support one, or two Q::A lines each carrying its own scheduling state; **Cloze** → one markdown block with `{{c1::…}}` → `{{…}}` translation, with per-cloze-index card state. Arbitrary custom multi-template notetypes need template rendering (mustache + conditionals) to produce Q/A text — feasible but a long tail; a pragmatic v1 renders only field-substitution + `{{FrontSide}}` and flags anything using conditionals/special filters.

### 3.2 Media

Copy numbered zip entries to the vault attachment folder under their manifest names (zstd-decompress each in the new format), then rewrite references during HTML→MD conversion: `<img src="foo.jpg">` → `![[foo.jpg]]`, `[sound:foo.mp3]` → `![[foo.mp3]]`. Media references live in field content, never templates ([docs](https://docs.ankiweb.net/templates/fields.html)). Name-collision handling with existing vault files needed.

### 3.3 HTML fields → markdown

Anki fields are HTML (`<br>`, `<div>` wrappers, `&nbsp;`, inline styles). [turndown](https://github.com/mixmark-io/turndown) (v7.2.4, MIT, actively maintained) is the standard converter; add custom rules to protect `[sound:…]` and math delimiters from escaping. Math ([docs](https://docs.ankiweb.net/math.html)): MathJax `\( \)` / `\[ \]` → Obsidian `$…$` / `$$…$$`; legacy `[$]…[/$]` / `[$$]…[/$$]` likewise; `[latex]…[/latex]` blocks have no direct equivalent → wrap in `$$…$$` and flag. One structural caveat for our format: multi-line/HTML-heavy answers may not fit a single `Question :: Answer` line — needs either a multi-line card syntax or flattening with `<br>`-to-space and a report flag.

### 3.4 Scheduling state → ts-fsrs

ts-fsrs implements **FSRS-6** ([repo](https://github.com/open-spaced-repetition/ts-fsrs)); `Rating` enum is `Manual=0, Again=1, Hard=2, Good=3, Easy=4` ([models.ts](https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/models.ts)) — **Anki's ease 1–4 maps 1:1 onto FSRS Rating**, with revlog type/ease-0 filtering below.

Recommended precedence, mirroring Anki's own [`memory_state.rs`](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/scheduler/fsrs/memory_state.rs):

1. **Direct state read** (Anki 23.10+ with FSRS enabled): take `s`/`d` from `cards.data` into `Card.stability`/`difficulty`; map `type`/`queue` → `State`; compute `due` from `col.crt + cards.due*86400` (review) or epoch seconds (learning); `last_review` from newest revlog row. S/D semantics are compatible across FSRS 4.5/5/6 (ts-fsrs's [`migrateParameters`](https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/default.ts) handles parameter-set upgrades).
2. **Revlog replay**: ts-fsrs ships a purpose-built API — `fsrs().reschedule(createEmptyCard(createdAt), history, { skipManual: true })` ([reschedule.ts](https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/reschedule.ts)) replays an `FSRSHistory[]` through `next()` and returns the resulting card. Filtering rules from Anki/fsrs-rs ([params.rs](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/scheduler/fsrs/params.rs), [fsrs-rs convertor tests](https://raw.githubusercontent.com/open-spaced-repetition/fsrs-rs/main/src/convertor_tests.rs)): keep rows with ease 1–4; drop type 4/5 (ease 0); a **reset** row (type 4, `factor == 0`) truncates all prior history; truncate history to start at the most recent initial learning entry.
3. **SM-2 fallback** (no revlog, no FSRS state): Anki estimates memory state from ease/interval via `memory_state_from_sm2` — formula in [fsrs-rs inference.rs](https://raw.githubusercontent.com/open-spaced-repetition/fsrs-rs/main/src/inference.rs). **ts-fsrs has no built-in equivalent**, so this small formula must be hand-ported (inputs: `cards.factor/1000`, `cards.ivl`, assumed historical retention ~0.9).

Since we replay into our own append-only revlog anyway, strategy 2 doubles as the revlog import: insert converted rows (ms timestamp, our card id, mapped rating, elapsed) and let replay produce final FSRS state — with strategy 1 available as a cross-check/override when `cards.data` has `s`/`d`.

## 4. Prior art

| Project | Direction / role | State |
|---|---|---|
| [anki-apkg-parser](https://registry.npmjs.org/anki-apkg-parser) (npm) | apkg reader, **handles anki21b/zstd** | v1.0.1 (Feb 2026), ~650 dl/mo, but Node-native (`sqlite3`) with a heavy, redundant dep set (four zstd libs) — **unusable inside an Obsidian plugin as-is**; useful as reference only |
| [anki-reader](https://github.com/ewei068/anki-reader) | apkg reader, sql.js + zip.js, browser-safe | v0.3.0 (Nov 2023), **no zstd/anki21b support** — legacy files only |
| `@2players/apkg` | (referenced in older discussions) | **Does not exist on npm** (404) — stale reference |
| [anki-apkg-export](https://github.com/ewnd9/anki-apkg-export) / [genanki-js](https://github.com/krmanik/genanki-js) / [mkanki](https://github.com/nornagon/mkanki) | export direction (MD→apkg) | 2018–2022, mostly unmaintained; format reference only |
| [Obsidian_to_Anki](https://github.com/ObsidianToAnki/Obsidian_to_Anki) | Obsidian→Anki via AnkiConnect | ~2k stars, last release Jan 2024, 241 open issues; **no reverse import** |
| [yanki-obsidian](https://github.com/kitschpatrol/yanki-obsidian) / [yanki-connect](https://github.com/kitschpatrol/yanki-connect) | vault→Anki via AnkiConnect | yanki-connect very active (v4.0.7, Jul 2026); doesn't parse apkg |
| [obsidian-spaced-repetition #479](https://github.com/st3v3nmw/obsidian-spaced-repetition/issues/479) | "[FEAT] Import from Anki" | Open since 2022, no implementation — confirms demand |
| [obsidian-importer](https://github.com/obsidianmd/obsidian-importer) | Obsidian's official importer | **No Anki support, no Anki issue on the tracker**; its UX (progress modal, imported/skipped/failed counters, post-import summary) is the convention to mirror |

A GitHub code search for `anki21b` in TypeScript returns [zero repositories](https://github.com/search?q=%22anki21b%22+language%3ATypeScript&type=repositories) — **no established TS library owns the modern format**; we'd build the reader from fflate + fzstd + sql.js + tiny protobuf decode (all pieces verified available, §1). No existing tool imports apkg into Obsidian markdown at all — genuinely open territory.

## 5. What does NOT map — and the import report

Items to degrade-with-flag or skip-with-flag:

- **Image Occlusion** (built-in since 23.10): notetype fields are `Occlusion, Image, Header, Back Extra, Comments`; occlusion shapes are serialized cloze-like data in field 0, rendered onto a canvas ([notetype.rs](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/image_occlusion/notetype.rs), [imagedata.rs](https://raw.githubusercontent.com/ankitects/anki/main/rslib/src/image_occlusion/imagedata.rs)). No markdown representation. Options: skip entirely, or import as plain image+header card. Report: "N Image Occlusion notes imported without occlusion regions / skipped." Classic IO Enhanced add-on notes (SVG masks in media) similar.
- **Template logic**: conditionals controlling card generation, JS in templates (unsupported even by Anki: [styling docs](https://docs.ankiweb.net/templates/styling.html)), per-notetype CSS. Report: "templates flattened; K notes used conditional/scripted templates — review manually."
- **Interaction filters**: `{{type:…}}` → normal card (flag), `{{hint:…}}` → inline "(hint: …)" or drop (flag), `{{tts}}`/furigana → strip filter, keep raw text (flag).
- **Per-deck options** ([deck options docs](https://docs.ankiweb.net/deck-options.html)): learning steps, daily limits, leech actions, sibling burying — no per-folder equivalent; not imported (note in report). **Filtered decks**: import cards at `odid`/`odue` (their home deck/original due), note in report.
- **Card-level state**: suspended (`queue = −1`) / buried / flags. Anki tags are note-level but suspend/flags are card-level. v1: either import suspended cards as suspended if our data model supports it, else import active + flag in report.
- **Deck names → folder names**: `::` segments may contain `/ : \ * ? " < > |` etc.; sanitize per segment, report every rename and post-sanitization collision.
- **Revlog rows dropped**: type 4/5 entries, resets truncating history — count in report.

**Report format**: follow obsidian-importer's convention — progress modal with imported/skipped/failed counts, plus a written `Anki import report.md` in the vault listing every skipped/degraded note (guid, source deck, reason).

## Recommended v1 scope (for human decision — not locked)

**Recommendation: desktop-first (not desktop-*locked*), both package eras, Basic + Basic-reversed + Cloze note types, revlog import with FSRS state, and a written import report.**

Concretely:

1. **Platform**: ship as desktop-only in v1 (`isDesktopOnly` on the import command, not the plugin) purely to sidestep mobile memory limits — the parsing stack (fflate + fzstd + sql.js + minimal protobuf) is pure JS/WASM, so mobile can be unlocked later behind a collection-size guard.
2. **Formats**: support both legacy (`collection.anki2`/`.anki21`, JSON media map) and modern (`meta` + zstd `collection.anki21b`, protobuf media map). Modern is the default export since 23.10, legacy dominates shared decks — supporting only one era would frustrate half of users. If schema-18 protobuf notetype decoding proves painful, an acceptable v1 fallback is reading notetypes/decks from schema-11 JSON when present and telling anki21b users to re-export with "support older Anki versions" checked — but the DB tables themselves (notes/cards/revlog) read identically either way.
3. **Note types**: Basic, Basic (and reversed), Cloze (`{{c1::…}}` → our `{{…}}`), plus any single-template notetype whose templates use only plain field substitution + `{{FrontSide}}`. Everything else (Image Occlusion, conditional/multi-template custom types, type-in/TTS/furigana) → degrade or skip with report entry.
4. **Content**: turndown HTML→MD with custom rules; MathJax/legacy-LaTeX → `$`/`$$`; media copied to attachment folder with reference rewriting.
5. **Scheduling**: import filtered revlog into our append-only revlog (ease 1–4 rows; drop type 4/5; honor reset truncation), derive FSRS state via `ts-fsrs reschedule()` replay; prefer direct `cards.data` `s`/`d` when present (Anki 23.10+ FSRS users); hand-port the small SM-2→FSRS estimator from fsrs-rs as the no-history fallback.
6. **Report**: obsidian-importer-style summary modal + `Anki import report.md` listing renames, skips, and degradations, keyed by note guid (preserve guids for idempotent re-import later).

Main open decisions for a human: (a) desktop-only vs size-guarded mobile; (b) skip vs degrade Image Occlusion; (c) whether suspended cards import as suspended (needs data-model support) or active; (d) whether schema-18 protobuf notetype decoding is in v1 or deferred via the legacy re-export escape hatch.
