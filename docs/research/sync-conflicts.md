# Research: sqlite-in-vault sync conflicts and merge strategies for review state

Scope: single sql.js-backed sqlite file at `.obsidian/plugins/<id>/data.db`, vault synced across desktop + mobile, two devices reviewing before sync. Legend: **[CONFIRMED]** = primary source fetched; **[INFERRED]** = reasoned from source, not explicitly stated.

---

## 1. Conflict behavior per provider (binary file, concurrent divergent edits)

| Provider | Syncs `.obsidian/plugins/` files? | Binary conflict behavior | Corruption risk |
|---|---|---|---|
| Obsidian Sync | Opt-in, **undocumented for arbitrary files like `data.db`** | Silent last-modified-wins | Low (version history recoverable) |
| iCloud Drive | Yes (full tree) | Silent winner; loser hidden as NSFileVersion | Eviction + Windows corruption documented |
| Syncthing | Yes (needs no config; `.stignore` opt-out) | Newer mtime wins; **older kept as visible `*.sync-conflict-*` file** | Low (atomic temp-rename on write) |
| Dropbox | Yes (desktop; not natively usable on iOS) | **Both kept**; loser renamed "conflicted copy" | Open-file sync stalls |
| obsidian-livesync | Opt-in (Hidden File Sync) | Silent newer-mtime-wins; losing revision deleted | Low (CouchDB keeps ~100 revisions) |

### Obsidian Sync
- Hidden dot-folders are excluded from sync **except** `.obsidian`; community-plugin sync requires manually enabling "Installed community plugin list" / "Active community plugin list" toggles. Source: https://github.com/obsidianmd/obsidian-help/blob/master/en/Obsidian%20Sync/Sync%20settings%20and%20selective%20syncing.md (published: https://obsidian.md/help/sync/settings) **[CONFIRMED]**
- Plugin folder files do transfer when enabled: `main.js` syncs and is subject to the per-file cap — a >5 MB `main.js` produced a "corrupt plugin install, silently" (https://forum.obsidian.md/t/ability-to-repair-community-plugin-installations-when-sync-fails-to-copy-some-portion-due-to-file-size-limits/108441). `data.json` sync is confirmed by the official API hook `Plugin.onExternalSettingsChange` ("Called when the data.json file is modified on disk externally... when a Sync service... has modified the plugin settings", https://docs.obsidian.md/Reference/TypeScript+API/Plugin/onExternalSettingsChange). **[CONFIRMED]**
- But Obsidian Sync whitelists rather than blindly mirroring `.obsidian`: staff confirmed `.obsidian/icons` is NOT synced (https://forum.obsidian.md/t/obsidian-icons-folder-is-not-syncing-using-obsidian-sync/68658). **Whether an arbitrary `data.db` inside a plugin folder syncs is undocumented — treat as unreliable.** **[INFERRED]**
- Conflict rules (https://obsidian.md/help/sync/troubleshoot, source: https://github.com/obsidianmd/obsidian-help/blob/master/en/Obsidian%20Sync/Troubleshoot%20Obsidian%20Sync.md): markdown is merged via diff-match-patch; settings JSON merged key-wise; "For all other files... Obsidian uses a 'last modified wins' approach. The most recently modified version replaces earlier versions." → **binary = silent LWW**; older versions recoverable via version history (1 month Standard / 12 months Plus). Since 1.9.7 a per-device "Create conflict file" option exists, documented for notes; binary applicability unstated. **[CONFIRMED]**
- Limits: **5 MB/file Standard, 200 MB/file Plus** (https://obsidian.md/help/sync/plans). A growing sqlite DB crossing 5 MB **silently stops syncing** on Standard. **[CONFIRMED]**

### iCloud Drive
- Official Obsidian mobile setup path syncs the whole vault tree including `.obsidian` (https://github.com/obsidianmd/obsidian-help/blob/master/en/Getting%20started/Sync%20your%20notes%20across%20devices.md). **[CONFIRMED]**
- Apple's documented model: on divergent edits iCloud picks a winner ("chosen by iCloud on some basis") and losers become NSFileVersion "unresolved conflict versions" that **the app must resolve** (https://developer.apple.com/library/archive/documentation/DataManagement/Conceptual/DocumentBasedAppPGiOS/ResolveVersionConflicts/ResolveVersionConflicts.html). Obsidian implements no NSFileVersion handling → net effect: **silent LWW; loser invisible**. **[CONFIRMED model / INFERRED net effect]**
- Obsidian's own help warns: "iCloud Drive on Windows may lead to file duplication or corruption"; disable "Optimize Mac Storage" to prevent offloading — eviction of the DB between reads is a real failure mode. **[CONFIRMED]**

### Syncthing
- Syncs everything except its own internals; dotfolders included unless the user writes `.stignore` patterns (https://docs.syncthing.net/users/faq.html, https://docs.syncthing.net/users/ignoring.html). **[CONFIRMED]**
- Conflicts: newer mtime wins; older renamed **`<filename>.sync-conflict-<date>-<time>-<modifiedBy>.<ext>`** (→ `data.sync-conflict-20260716-101112-ABCDEFG.db`) and propagated to all devices. Writes are temp-file-then-atomic-rename, so readers never see a torn destination file (https://docs.syncthing.net/users/syncing.html). **[CONFIRMED]**
- Sender may scan/upload a file mid-write; plugin-side write-temp-then-rename eliminates this. **[INFERRED]**

### Dropbox
- Conflicts: "The last version saved will always appear as the conflicted copy" — named `data (John's conflicted copy 2026-07-16).db`; **both versions preserved, no merge, no silent loss** (https://help.dropbox.com/organize/conflicted-copy). Open files can stall sync (https://help.dropbox.com/sync/files-not-syncing). Not natively usable on iOS per Obsidian help. **[CONFIRMED]**

### obsidian-livesync (vrtmrz, CouchDB)
- Hidden File Sync (opt-in) carries `.obsidian` contents including plugin folders (https://github.com/vrtmrz/obsidian-livesync, https://github.com/vrtmrz/obsidian-livesync/blob/main/docs/settings.md). **[CONFIRMED]**
- Conflict resolution from source: binary files skip the merge dialog — `if (isSame || isBinary || alwaysNewer) { compareMTime(...); resolveByDeletingRevision(path, loser.rev, ...) }` (https://github.com/vrtmrz/obsidian-livesync/blob/main/src/modules/coreFeatures/ModuleConflictResolver.ts). Hidden-file path: "When not JSON file, resolve conflicts by choosing a newer one" (https://github.com/vrtmrz/obsidian-livesync/blob/main/src/features/HiddenFileSync/CmdHiddenFileSync.ts). → **`data.db` = silent newer-mtime-wins**; CouchDB retains ~100 revisions (https://github.com/vrtmrz/obsidian-livesync/blob/main/docs/troubleshooting.md). **[CONFIRMED]**
- Its "Customization Sync" deliberately treats plugin configs as **per-device named documents** with manual copy-between-devices — an existing precedent of refusing to auto-merge plugin data (https://github.com/vrtmrz/obsidian-livesync/discussions/394). **[CONFIRMED]**

### Live sqlite + sync in general
- SQLite's own corruption doc: copying a DB mid-transaction, or copying/renaming `-wal`/`-journal` sidecars independently of the main file, corrupts (https://www.sqlite.org/howtocorrupt.html §1.2–1.4). File-sync services copy `data.db`/`-wal`/`-shm` as independent files at independent moments — exactly that mispairing. **[CONFIRMED mechanism / INFERRED application]**
- **sql.js sidesteps the sidecar class entirely**: in-memory VFS, persistence is explicit `db.export()` → one `Uint8Array` written as a single file; no `-wal`/`-shm` ever on disk (https://github.com/sql-js/sql.js). Remaining risks: torn reads if the plugin writes in place (fix: write-temp-then-rename), and divergent-edit conflicts per the table above. **[CONFIRMED]**

---

## 2. Prior art for merging review state

### Anki — incremental object merge + revlog union; full sync = pick a winner
- Normal sync is per-object diff driven by USNs (update sequence numbers); chunks carry exactly three object types: **revlog entries, cards, notes** (https://github.com/ankitects/anki/blob/main/rslib/src/sync/collection/protocol.rs, https://github.com/ankitects/anki/blob/main/rslib/src/sync/collection/chunks.rs). **[CONFIRMED]**
- **Revlog entries are inserted unconditionally on receive** (no mtime comparison — union), while cards/notes go through mtime/USN-conditional merge. Manual: "If the same card has been reviewed in two different locations, both reviews will be marked in the revision history, and the card will be kept in the state it was when it was most recently answered." → **revlog union + LWW on card scheduling state** (https://docs.ankiweb.net/syncing.html). **[CONFIRMED]**
- Full sync is forced when schema modification times diverge (note-type/field/template changes); user must choose Upload or Download — "only changes on one end can be preserved" (https://github.com/ankitects/anki/blob/main/rslib/src/sync/collection/meta.rs, https://docs.ankiweb.net/syncing.html). AnkiDroid speaks the same protocol (https://docs.ankiweb.net/sync-server.html). **[CONFIRMED]**

### Orbit (Andy Matuschak) — event-sourced review state
- "Events are the central data type in our system. Entities are created and updated over time through a series of events" — event types include `TaskRepetition` (a review), `TaskReschedule`, etc.; current state = fold via `eventReducer.ts` (https://github.com/andymatuschak/orbit/blob/master/packages/core/src/event.ts). Sync = bidirectional store/event exchange (https://github.com/andymatuschak/orbit/tree/master/packages/sync). Concurrent reviews are immutable log entries that commute through the reducer — the log-union answer for SRS. **[CONFIRMED architecture / INFERRED conflict property]**

### Actual Budget — per-message CRDT (the "sqlite + local-first" reference implementation)
- Every mutation is a message timestamped with a Hybrid Unique Logical Clock (system time + counter + node ID), LWW per record; a base-3 merkle trie over timestamps finds the divergence window cheaply (https://github.com/actualbudget/actual/blob/master/packages/crdt/src/crdt/timestamp.ts, https://github.com/actualbudget/actual/blob/master/packages/crdt/src/crdt/merkle.ts; lineage: James Long's https://github.com/jlongster/crdt-example-app). **[CONFIRMED]**

### Obsidian SRS plugins
- **st3v3nmw/obsidian-spaced-repetition**: scheduling state inline in notes (`<!--SR:!2024-08-16,51,230-->` comments, frontmatter) — merge semantics delegated to the note-sync layer; long-standing user complaints about VCS/sync churn (https://stephenmwangi.com/obsidian-spaced-repetition/data-storage/, https://github.com/st3v3nmw/obsidian-spaced-repetition/issues/162). **[CONFIRMED]**
- Its PR #1471 (move scheduling out of notes) is directly on point: a reviewer stated "we can't store any other file in the plugin folder inside of the .obsidian folder for compatibility reasons with obsidian's sync service," and the proposal was to store schedule data as a **markdown file inside the vault** (`/Spaced Repetition/card-schedule-data.sr.md`) so it syncs like a note (https://github.com/st3v3nmw/obsidian-spaced-repetition/pull/1471). **[CONFIRMED]**
- No sqlite-backed Obsidian SRS plugin with a documented conflict strategy was found. **[CONFIRMED absence]**

---

## 3. Evaluation against our design (append-only revlog = source of truth; card state = replay)

Ground truth from §1: **no provider merges a binary file; two providers silently destroy the losing side (Obsidian Sync, livesync — and effectively iCloud); two preserve it as a renamed sibling (Syncthing, Dropbox)**. Under Obsidian Sync the file may not sync at all, and >5 MB silently stops on Standard.

**(a) Single sqlite DB, accept LWW.** Simplest. But per §1, on the three most common mobile setups (Obsidian Sync, iCloud, livesync) the losing device's reviews are silently discarded — for an SRS this is not cosmetic: lost reviews resurrect due cards and corrupt FSRS parameter fitting. Also inherits the 5 MB Obsidian Sync cliff and the "does Obsidian Sync even carry data.db" uncertainty.

**(b) Conflict-copy detection + revlog union.** Watch the plugin folder for `*.sync-conflict-*` / `* (…conflicted copy…).db` siblings, open both, union revlogs, rewrite canonical, delete sibling. Only works where a sibling is created — **Syncthing and Dropbox only**; contributes nothing under Obsidian Sync, iCloud, or livesync, i.e. exactly the silent-loss providers. Useful as a cheap supplementary recovery layer, not a primary strategy.

**(c) Per-device append-only revlog files, merged on load.** Each device writes only `revlog.<deviceId>.jsonl` (or per-device sqlite); derived card state lives in a device-local cache (IndexedDB / `app.saveLocalStorage`) or a rebuildable file. Properties:
- Write-write conflicts on any single file are impossible by construction — every provider's conflict machinery is bypassed; even LWW providers only ever see one writer per file. Reviews commute (Anki revlog union + Orbit event model, §2).
- Append-only JSONL is even line-mergeable if a conflict somehow occurs (device-ID reuse, restore-from-backup) — union + dedupe by event ID, cf. git-sync-zen's append-only union merge (https://github.com/l-wermelinger/git-sync-zen) and plugin-vault-trace's per-device segment files, which exist for precisely this reason (https://github.com/nicabarnimble/plugin-vault-trace). **[CONFIRMED prior art]**
- Costs: device-identity management (Obsidian provides per-device storage via `App.loadLocalStorage`/`saveLocalStorage`, public API, used by obsidian-git for per-device state — https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts, https://github.com/Vinzent03/obsidian-git/blob/master/src/setting/localStorageSettings.ts); replay/compaction cost on load; file proliferation; still subject to "does Obsidian Sync carry arbitrary plugin-folder files" uncertainty unless logs are placed in the vault proper (the PR #1471 route: a visible vault file/folder syncs on every provider, guaranteed).

Non-log mutations (deck config, card edits, FSRS params) are low-frequency; Anki's answer there is LWW-by-mtime per object, Actual's is LWW-per-field by HLC — either is compatible with per-device event files.

---

## 4. How other Obsidian plugins with local DBs handle this

- **Omnisearch**: index cache in **IndexedDB via Dexie**, keyed `'omnisearch/cache/' + appId` (per-vault-per-installation) — never in the vault, so conflicts are structurally impossible; cost is re-indexing per device (https://github.com/scambier/obsidian-omnisearch/blob/master/src/database.ts). **[CONFIRMED]**
- **obsidian-git**: device-local values via `app.saveLocalStorage` wrappers (gitPath, per-device plugin disable, etc.) (https://github.com/Vinzent03/obsidian-git/blob/master/src/setting/localStorageSettings.ts). **[CONFIRMED]**
- **Obsidian core**: `workspace.json` is officially flagged as high-churn, recommend gitignoring (https://help.obsidian.md/data-storage); workspace layout is not among Obsidian Sync's syncable config categories. **[CONFIRMED]**
- **sqlite-in-vault plugins exist but ignore the problem**: windily-cloud/obsidian-sqlite3 creates `obsidian.db` in `.obsidian` with zero sync discussion (https://github.com/windily-cloud/obsidian-sqlite3). No sqlite plugin with a documented conflict strategy found. **[CONFIRMED absence]**
- **Shared data.json demonstrably loses data under sync**: readwise `booksIDsMap` entries vanish, suspected "Obsidian Sync doing weird merges of data.json" (https://github.com/readwiseio/obsidian-readwise/issues/68); remember-cursor-position's single-line JSON is "a constant source of merge conflicts" plus corruption reports (https://github.com/dy-sh/obsidian-remember-cursor-position/issues/17, /issues/28); recent-files maintainer wants per-device data (https://github.com/tgrosinger/recent-files-obsidian/issues/34); livesync has open "unsolvable conflicts of syncing plugin's data.json" issues (https://github.com/vrtmrz/obsidian-livesync/issues/850, /issues/969); notebook-navigator tells users to change sync services (https://github.com/johansan/notebook-navigator/issues/363). **[CONFIRMED]**
- **Per-device append-only files in the vault**: plugin-vault-trace uses per-writer segment files (`0001-2026-07.laptop.md` vs `.phone.md`) merged by timestamp with per-segment sequence order, explicitly to prevent sync conflicts (https://github.com/nicabarnimble/plugin-vault-trace). **[CONFIRMED]**

---

## Candidate strategies (for human decision — not decided here)

**A. Per-device append-only revlog files (JSONL), merged on load; derived state device-local.**
Each device appends only to its own `revlog.<deviceId>.jsonl`; card state rebuilt/cached per device (IndexedDB or `saveLocalStorage`); low-frequency shared config resolved LWW-by-timestamp. Sync-safe on every provider by construction (single writer per file; text file dodges binary-LWW rules; even a freak conflict is line-union-mergeable). Trade-offs: device-ID lifecycle (new device, vault copy, restore-from-backup → ID reuse), replay/compaction design up front, several files instead of one, and the JSONL should probably live in a visible vault folder (or user-configurable path) to guarantee Obsidian Sync carries it — which makes plugin data user-visible.

**B. Single sqlite file, LWW accepted, with opportunistic conflict-copy recovery.**
Keep the one-file design; write via export-blob + temp-then-rename; detect `*.sync-conflict-*` / `*conflicted copy*` siblings and union their revlogs back in. Trade-offs: simplest architecture and keeps sqlite as the on-disk truth, but silently loses reviews under Obsidian Sync, iCloud, and livesync (the majority mobile setups — recovery only works on Syncthing/Dropbox); inherits the undocumented "does Obsidian Sync sync arbitrary plugin-folder files" risk and the 5 MB Standard-plan cliff.

**C. Hybrid: sqlite as device-local derived cache, per-device revlog in the vault as the only synced truth.**
Strategy A's sync model plus sqlite retained for query performance: the DB never syncs (kept out of the vault or explicitly device-scoped), is always rebuildable from the unioned logs, and can be compacted/discarded freely. Trade-offs: most moving parts (log + cache invalidation + replay checkpointing), but cleanly separates "what must survive sync" (tiny append-only text) from "what must be fast" (local DB), and neutralizes every provider finding in §1 including the 5 MB cap. This is essentially the Anki/Orbit model expressed over dumb file sync.
