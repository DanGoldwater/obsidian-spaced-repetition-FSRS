# v1 Spec

## Scope

This plugin is a greenfield Obsidian spaced-repetition plugin using FSRS scheduling. It supports flashcards authored directly in Markdown, folder-based decks, a dedicated review view, per-device append-only review logs, and a rebuildable sqlite query cache.

In v1:

- Scheduling uses FSRS through a `Scheduler` interface.
- Synced review truth is vault-visible JSONL under the configured review log folder.
- Sqlite is a device-local derived cache and may be discarded or rebuilt at any time.
- Decks are folders and subfolders. Review is recursive.
- Cards retain identity across file moves by lazily minted Obsidian block IDs.
- Review supports Again, Hard, Good, Easy, undo, bury, suspend, folder toggles, and rebindable vim-flavored keys.
- Anki import is desktop-first and supports Basic, Basic reversed, Cloze, legacy packages, modern `.anki21b` packages, media copying, revlog import, suspend/bury state, and a written import report.

Out of v1:

- FSRS parameter optimization.
- Card browser and bulk operations UI.
- Tag decks and tag filtering.
- Per-deck scheduling settings.
- Image occlusion.
- Migration from other Obsidian spaced-repetition plugins.
- Anki export.

## Card Grammar

Cards are parsed from Markdown outside fenced code blocks.

Single-line cards:

```md
Question :: Answer
Question ::: Answer
```

`::` creates one basic card. `:::` creates a bidirectional pair: one forward card and one reverse card. Delimiters may be escaped with `\::`; escaped delimiters are rendered without the backslash.

Multiline cards:

```md
Question line 1
Question line 2
::
Answer line 1
Answer line 2
```

The delimiter line must be exactly `::` or `:::` after trimming whitespace. The question is the contiguous non-blank block above the delimiter. The answer is the contiguous block below the delimiter and ends at the next blank line. Blank lines inside fenced code blocks are preserved.

Block IDs:

```md
Question :: Answer ^srs-abc123
```

Reviewed cards are identified by Obsidian block IDs in the form `^srs-...`. The plugin mints the ID only when a card is first reviewed, buried, or suspended. For multiline cards, the ID is attached to the last answer line. The block ID is the stable identity; path and line number are locator hints only.

Derived card IDs:

- Basic: `srs-abc123`
- Reverse: `srs-abc123#reverse`
- Cloze: `srs-abc123#cloze-1`, `srs-abc123#cloze-2`, ...

Clozes:

```md
FSRS tracks {{stability}} and {{difficulty}} :: memory state
The answer is {{Paris::city}} :: geography
```

Each cloze in the question creates one schedulable cloze card. The active cloze renders as `{{...}}`; the other clozes render as their revealed text.

Cloze hints use `{{answer::hint}}`. The card answer is `answer`; the hidden question renders as `{{hint}}`. To write literal cloze markup in normal text, escape the opener as `\{{...}}`.

## Revlog

Each device has one append-only file:

```text
<reviewLogFolder>/revlog.<deviceId>.jsonl
```

Each line is a versioned JSON event with a globally unique event ID. The current device may append only events carrying its own `deviceId`. Loading review state reads every `revlog.*.jsonl` file in the folder, parses valid events, unions them by event ID, sorts them deterministically, and folds them into card state.

Malformed JSONL lines are ignored during merged reads so one bad line cannot make the whole review queue unavailable. The writable current-device log remains strict: if it already contains an event for another device, the plugin refuses to append to that file. This detects copied/restored device-log contamination instead of silently turning one per-device file into a multi-writer log.

Review events store card ID, timestamp, rating, elapsed time, and device ID. Control events cover undo, bury, and suspend. Undo appends an `undo-review` event instead of deleting or rewriting the original review event.

## Cache

The sqlite cache is derived from Markdown files plus merged revlogs. It is persisted in Obsidian local storage as a base64 sqlite image and validated before use:

- SQLite magic header must match.
- `PRAGMA integrity_check` must pass.
- `PRAGMA user_version` must match the current schema.

On invalid, stale, or missing cache, the plugin silently rebuilds from Markdown and JSONL revlogs. The Index command is the user-facing force-rebuild path.

Cache saves are debounced after rebuilds and flushed when Obsidian loses focus, the page is hidden, or the plugin unloads. Review JSONL appends are still immediate because the JSONL is the durable source of truth.

The cache also stores derived orphan rows for card IDs that appear in revlog/control events but no longer appear in parsed Markdown. Orphans are not due cards and are never deleted during cache rebuild; they are a queryable cache view over the append-only logs so a later UI can reattach or purge them deliberately.

The loaded cache is invalidated when Markdown card files are created, modified, deleted, or renamed outside the review log folder, and when files under the review log folder change. The next review, deck stats load, import, or Index command rebuilds from Markdown plus merged JSONL revlogs.

## Review UX

The review view is a workspace leaf. It shows deck counts and folder toggles, then the current card. The answer is hidden until Reveal. Rating buttons are disabled before reveal.

Buttons show compact key badges derived from the current keymap so desktop users can learn the keyboard flow from the review pane itself. The same controls remain visible and touch-sized on mobile.

Commands:

- Open review.
- Index vault cards.
- Import Anki package on desktop.

Default keys:

- Reveal: Space.
- Undo: `u`.
- Bury: `b`.
- Suspend: `x`.
- Again, Hard, Good, Easy: `h`, `j`, `k`, `l`.

Undo must work for the most recent persisted active review even after the review view is closed and reopened.

## Settings

V1 settings are global, not per-deck:

- Review log folder.
- Desired retention as a percentage, clamped to 70-99%, passed to FSRS as `request_retention`.
- Keyboard bindings for reveal, undo, bury, suspend, Again, Hard, Good, and Easy.

Changing desired retention rebuilds future scheduling from the append-only revlog through the new scheduler settings. Existing revlog events are not rewritten.

## Anki Import

The importer accepts `.apkg` and `.colpkg` zip packages. Legacy `collection.anki2` and `collection.anki21` packages are read directly. Modern `collection.anki21b` packages are zstd-decompressed before sql.js opens the database.

Supported content:

- Basic notes.
- Basic reversed notes.
- Cloze notes.
- Single-template notes that can be rendered with simple field substitution.
- Media copied into `Imported from Anki/Media`.
- Image and sound references rewritten to Obsidian wikilinks.

Scheduling import:

- Revlog ease 1-4 maps to Again, Hard, Good, Easy.
- Manual and reschedule revlog rows are skipped.
- Suspended and buried Anki cards become suspend/bury control events.

The importer writes converted notes under `Imported from Anki/` and writes `Imported from Anki/Anki import report.md` with counts and degradations.
