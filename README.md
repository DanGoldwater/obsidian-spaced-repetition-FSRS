# obsidian-spaced-repetition-FSRS

An Obsidian plugin for spaced repetition using the FSRS algorithm. SQLite-backed, folder-based decks, mobile-friendly, vim-friendly.

Planning is tracked as a wayfinder map on this repo's issues — see [the map issue](https://github.com/DanGoldwater/obsidian-spaced-repetition-FSRS/issues/1) (label `wayfinder:map`). Research reports live in [`docs/research/`](docs/research/).

## Architecture (decided)

- **Scheduling:** FSRS-6 via [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs), behind a swappable `Scheduler` interface.
- **Source of truth:** per-device append-only JSONL revlog files stored in the vault — conflict-free under any sync provider by construction (single writer per file).
- **Query layer:** sqlite via sql.js (WASM), as a device-local cache derived by replaying the revlogs; rebuildable at any time, works on mobile.
- **Cards:** RemNote-style markdown (`Question :: Answer`, multiline blocks, `{{cloze}}`), identified by Obsidian block-IDs minted at first review, so moving files/folders never resets history.
- **Decks:** the folder tree itself, reviewed recursively, with per-folder toggles.
- **Review:** dedicated workspace leaf, Again/Hard/Good/Easy, vim-flavored rebindable keys, mobile-friendly.
