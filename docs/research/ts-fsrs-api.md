# ts-fsrs API Research (primary sources)

Research date: 2026-07. All claims traced to the npm registry, the GitHub repo source (monorepo layout: the published package lives at `packages/fsrs/`), or bundlephobia. Repo tree confirmed via https://api.github.com/repos/open-spaced-repetition/ts-fsrs/git/trees/main?recursive=1

## 1. Version, algorithm, maintenance, license

- **npm latest: `5.4.1`** (dist-tags: `{"beta":"4.0.0-beta","latest":"5.4.1"}`) — https://registry.npmjs.org/-/package/ts-fsrs/dist-tags
- **License: MIT** — https://registry.npmjs.org/ts-fsrs/latest
- **Algorithm: FSRS-6.** Source constant in `packages/fsrs/src/constant.ts`:
  ```ts
  export const FSRSVersion: string = `v${version} using FSRS-6.0`
  ```
  README badge also states FSRS v6. The library auto-migrates FSRS-4.5 (17-param) and FSRS-5 (19-param) weight vectors to FSRS-6 (21 params) — see `migrateParameters` in §4.
  Source: https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/constant.ts
- **Maintenance: active.** GitHub releases: `ts-fsrs@5.4.1` published 2026-05-22, `ts-fsrs@5.4.0` 2026-05-18, `v5.3.3` 2026-05-11 (https://api.github.com/repos/open-spaced-repetition/ts-fsrs/releases). Most recent commit on `main`: 2026-06-25 (https://api.github.com/repos/open-spaced-repetition/ts-fsrs/commits).
- **Engines:** `"node": ">=20.0.0"` (registry `latest` manifest). This is a dev/support statement, not a runtime API dependency — see §6.

## 2. Card state shape, Rating and State enums

Copied verbatim from `packages/fsrs/src/models.ts` (https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/models.ts):

```ts
export type StateType = 'New' | 'Learning' | 'Review' | 'Relearning'

export enum State {
  New = 0,
  Learning = 1,
  Review = 2,
  Relearning = 3,
}

export type RatingType = 'Manual' | 'Again' | 'Hard' | 'Good' | 'Easy'

export enum Rating {
  Manual = 0,
  Again = 1,
  Hard = 2,
  Good = 3,
  Easy = 4,
}

export type GradeType = Exclude<RatingType, 'Manual'>
export type Grade = Exclude<Rating, Rating.Manual>

export interface Card {
  due: Date
  stability: number
  difficulty: number
  elapsed_days: number
  scheduled_days: number
  learning_steps: number
  reps: number
  lapses: number
  state: State
  last_review?: Date
}

export interface ReviewLog {
  rating: Rating
  state: State
  due: Date
  stability: number
  difficulty: number
  elapsed_days: number
  last_elapsed_days: number
  scheduled_days: number
  learning_steps: number
  review: Date
}

export type RecordLogItem = {
  card: Card
  log: ReviewLog
}
export type RecordLog = {
  [key in Grade]: RecordLogItem
}
```

Input-side types (same file) — the library accepts loose date/state/rating encodings:

```ts
export interface CardInput extends Omit<Card, 'state' | 'due' | 'last_review'> {
  state: StateType | State
  due: DateInput
  last_review?: DateInput | null
}

export type DateInput = Date | number | string
export type TimeUnit = 'm' | 'h' | 'd'
export type StepUnit = `${number}${TimeUnit}`
export type Steps = StepUnit[] | readonly StepUnit[]

export interface ReviewLogInput
  extends Omit<ReviewLog, 'rating' | 'state' | 'due' | 'review'> {
  rating: RatingType | Rating
  state: StateType | State
  due: DateInput
  review: DateInput
}
```

## 3. Scheduling API: fsrs(), repeat() vs next(), createEmptyCard()

Signatures copied from `packages/fsrs/src/fsrs.ts` (https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/fsrs.ts):

```ts
export class FSRS extends FSRSAlgorithm implements IFSRS {
  // Preview all four grades at once — returns RecordLog keyed by Grade, iterable:
  repeat(card: CardInput | Card, now: DateInput): IPreview
  repeat<R>(card: CardInput | Card, now: DateInput,
            afterHandler: (recordLog: IPreview) => R): R

  // Apply one specific grade — returns a single { card, log }:
  next(card: CardInput | Card, now: DateInput, grade: Grade): RecordLogItem
  next<R>(card: CardInput | Card, now: DateInput, grade: Grade,
          afterHandler: (recordLog: RecordLogItem) => R): R

  get_retrievability(card: CardInput | Card, now?: DateInput, format?: boolean): string | number
}

export const fsrs = (params?: Partial<FSRSParameters>) => {
  return new FSRS(params || {})
}
```

`IPreview` from `packages/fsrs/src/types.ts` (https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/types.ts):

```ts
export interface IPreview extends RecordLog {
  [Symbol.iterator](): IterableIterator<RecordLogItem>
}
```

- `repeat(card, now)` → `RecordLog` keyed by grade (`recordLog[Rating.Good].card`, etc.), plus iterability.
- `next(card, now, grade)` → one `RecordLogItem { card, log }`. `grade` is `Grade` (Rating minus `Manual` — passing `Rating.Manual` is a type error / runtime throw).
- `Grade` vs `Rating`: `Rating.Manual = 0` exists only for revlog/reschedule bookkeeping; scheduling entry points take `Grade`.

`createEmptyCard` from `packages/fsrs/src/default.ts` (https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/default.ts) — takes an optional `now: DateInput` and an optional mapping fn:

```ts
export function createEmptyCard<R = Card>(
  now?: DateInput,
  afterHandler?: (card: Card) => R
): R {
  const emptyCard: Card = {
    due: now ? TypeConvert.time(now) : new Date(),
    stability: 0,
    difficulty: 0,
    elapsed_days: 0,
    scheduled_days: 0,
    reps: 0,
    lapses: 0,
    learning_steps: 0,
    state: State.New,
    last_review: undefined,
  }
  if (afterHandler && typeof afterHandler === 'function') {
    return afterHandler(emptyCard)
  } else {
    return emptyCard as R
  }
}
```

### Minimal, correct usage example

```ts
import { createEmptyCard, fsrs, generatorParameters, Rating, type Card } from 'ts-fsrs'

const f = fsrs(generatorParameters({ enable_fuzz: false }))

const now = new Date()
const card: Card = createEmptyCard(now)

// Schedule one review with a specific rating:
const { card: nextCard, log } = f.next(card, now, Rating.Good)
// nextCard.due        -> Date of next review
// nextCard.stability  -> number
// nextCard.state      -> State (0..3)
// log                 -> ReviewLog (maps 1:1 to a revlog row)

// Or preview all four outcomes:
const preview = f.repeat(card, now)
const ifGood = preview[Rating.Good].card
```

(README's own quickstart matches this shape: https://github.com/open-spaced-repetition/ts-fsrs/blob/main/packages/fsrs/README.md)

## 4. Parameters

`FSRSParameters` from `models.ts` (URL above):

```ts
export interface FSRSParameters {
  request_retention: number
  maximum_interval: number
  w: number[] | readonly number[]
  enable_fuzz: boolean
  enable_short_term: boolean
  learning_steps: Steps
  relearning_steps: Steps
}
```

Defaults, verbatim from `packages/fsrs/src/constant.ts` (https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/constant.ts):

```ts
export const default_request_retention = 0.9
export const default_maximum_interval = 36500
export const default_enable_fuzz = false
export const default_enable_short_term = true
export const default_learning_steps: readonly StepUnit[] = Object.freeze(['1m', '10m'])
export const default_relearning_steps: readonly StepUnit[] = Object.freeze(['10m'])

export const S_MIN = 0.001
export const S_MAX = 36500.0
export const FSRS5_DEFAULT_DECAY = 0.5
export const FSRS6_DEFAULT_DECAY = 0.1542

export const default_w = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001,
  1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014,
  1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]) satisfies readonly number[]
```

- **`w` has 21 values** (FSRS-6). 17 = FSRS-4.x, 19 = FSRS-5; both are accepted and auto-migrated to 21 by `migrateParameters` in `default.ts`:

```ts
export const migrateParameters = (
  parameters?: number[] | readonly number[],
  numRelearningSteps: number = 0,
  enableShortTerm: boolean = default_enable_short_term
) => {
  if (parameters === undefined) return [...default_w]
  switch (parameters.length) {
    case 21: return clipParameters(Array.from(parameters), numRelearningSteps, enableShortTerm)
    case 19: /* pad with [0.0, FSRS5_DEFAULT_DECAY] */ ...
    case 17: /* recompute w4/w5/w6, pad with [0.0, 0.0, 0.0, FSRS5_DEFAULT_DECAY] */ ...
    default:
      console.warn('[FSRS]Invalid parameters length, using default parameters')
      return [...default_w]
  }
}
```

- `generatorParameters(props?: Partial<FSRSParameters>): FSRSParameters` merges partial overrides with the defaults above and runs `migrateParameters` on `w` (full body in `default.ts`, URL above).
- **Persistence:** `FSRSParameters` is a plain object of numbers/booleans/string-array — `JSON.stringify`/`parse` round-trips cleanly; feed the parsed object back through `generatorParameters()` (which also clips/validates) before constructing `fsrs()`.

## 5. Serialization / Date handling

- `Card.due` and `Card.last_review` are `Date` objects; `ReviewLog.due`/`ReviewLog.review` likewise. `JSON.stringify` turns them into ISO-8601 strings; `JSON.parse` does NOT revive them (they stay strings).
- **The library tolerates that**: every scheduling entry point takes `CardInput` where `due`/`last_review` are `DateInput = Date | number | string`. Conversion is centralized in `TypeConvert.time` in `packages/fsrs/src/convert.ts` (https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/convert.ts):

```ts
static time(value: unknown): Date {
  if (value instanceof Date) return value
  ...
  } else if (typeof value === 'string') {
    const timestamp = Date.parse(value)
    if (!Number.isNaN(timestamp)) return new Date(timestamp)
    else throw new FSRSValidationError(`Invalid date:[${value}]`)
  } else if (typeof value === 'number') {
    return new Date(value)   // epoch milliseconds
  }
  throw new FSRSValidationError(`Invalid date:[${value}]`)
}
```

  `TypeConvert.state`/`TypeConvert.rating` similarly accept the enum number or the string name (`'Review'`, `'Good'`); invalid values throw `FSRSValidationError`.
- There is no built-in card-to-record serializer; the intended pattern (README + `afterHandler` generics) is to pass a mapping function, e.g. `createEmptyCard(now, cardToDb)` or `f.next(card, now, grade, ({ card, log }) => ...)`.
- **SQLite guidance:**
  - Store `due` / `last_review` as ISO-8601 TEXT or epoch-ms INTEGER — both are accepted back verbatim as `DateInput` (epoch ms is safer: no timezone/parse ambiguity, sortable, indexable).
  - Store `state` as INTEGER 0-3 and revlog `rating` as INTEGER 0-4 (enums are stable numerics; `Rating.Manual = 0` appears in revlogs from `forget()`/manual reschedules, never from `next()`).
  - `stability`/`difficulty` as REAL; `elapsed_days`/`scheduled_days`/`learning_steps`/`reps`/`lapses` as INTEGER (note `elapsed_days`/`scheduled_days` are derived and recomputed — persist them anyway to reconstruct `Card` exactly).
  - `last_review` is optional (`undefined` on new cards) — nullable column.

## 6. Bundle size, dependencies, portability

- Bundlephobia for `ts-fsrs@5.4.1` (https://bundlephobia.com/api/size?package=ts-fsrs@5.4.1):
  ```json
  { "size": 22110, "gzip": 7142, "dependencyCount": 0, "hasJSModule": "dist/index.mjs" }
  ```
  → **~22.1 kB minified, ~7.1 kB min+gzip, 0 dependencies.**
- **Zero runtime dependencies**: the registry manifest for 5.4.1 has no `dependencies` field at all (https://registry.npmjs.org/ts-fsrs/5.4.1). `decimal.js` appears only in devDependencies (build/tests). Note: much older versions (e.g. 4.x/early 5.x) depended on `seedrandom`; current source ships its own PRNG (`packages/fsrs/src/alea.ts`).
- **Dual/triple publish**: `main: dist/index.cjs`, `module: dist/index.mjs`, `types: dist/index.d.ts`, plus a UMD build `dist/index.umd.js`; `exports` map covers `require`/`import`/`umd` (https://registry.npmjs.org/ts-fsrs/latest).
- **Pure TypeScript, no Node-specific APIs** in the published package — only `Date`, `Math`, and the bundled alea PRNG. Repo ships browser examples (Vite/Next.js under `examples/`). The `engines: node >=20` field is advisory; the UMD/ESM builds run fine in Electron/browser contexts, so it is **Obsidian-compatible** (Obsidian desktop = Electron, mobile = Capacitor webview; no fs/crypto/process usage). The repo also contains a separate Rust binding package (`@open-spaced-repetition/binding`) for training — that is a different npm package, not pulled in by `ts-fsrs`.

## 7. Rescheduling / revlog replay, rollback, forget

`FSRS` exposes `reschedule`, `rollback`, and `forget` directly (signatures verbatim from `packages/fsrs/src/fsrs.ts`, URL above):

```ts
rollback(card: CardInput | Card, log: ReviewLogInput): Card
rollback<R>(card: CardInput | Card, log: ReviewLogInput,
            afterHandler: (prevCard: Card) => R): R

forget(card: CardInput | Card, now: DateInput, reset_count?: boolean): RecordLogItem
forget<R>(card: CardInput | Card, now: DateInput, reset_count: boolean | undefined,
          afterHandler: (recordLogItem: RecordLogItem) => R): R

reschedule(current_card: CardInput | Card, reviews?: FSRSHistory[],
           options?: Partial<RescheduleOptions<RecordLogItem>>): IReschedule<RecordLogItem>
reschedule<T = RecordLogItem>(current_card: CardInput | Card,
           reviews: FSRSHistory[],
           options: RequireOnly<RescheduleOptions<T>, 'recordLogHandler'>): IReschedule<T>
```

Supporting types from `types.ts` and `models.ts` (URLs above):

```ts
export type RescheduleOptions<T = RecordLogItem> = {
  recordLogHandler: (recordLog: RecordLogItem) => T
  reviewsOrderBy: (a: FSRSHistory, b: FSRSHistory) => number
  skipManual: boolean
  update_memory_state: boolean
  now: DateInput
  first_card?: CardInput
}

export type IReschedule<T = RecordLogItem> = {
  collections: T[]          // full replayed history, one item per review
  reschedule_item: T | null // the item to apply to bring current card up to date (null = no change)
}

export type FSRSHistory = Partial<Omit<ReviewLog, 'rating' | 'review' | 'elapsed_days'>> &
  (
    | { rating: Grade; review: DateInput | Date }
    | { rating: Rating.Manual; due: DateInput | Date; state: State; review: DateInput | Date }
  )
```

Internal helper class in `packages/fsrs/src/reschedule.ts` (https://raw.githubusercontent.com/open-spaced-repetition/ts-fsrs/main/packages/fsrs/src/reschedule.ts):

```ts
export class Reschedule {
  constructor(fsrs: FSRS)
  replay(card: Card, reviewed: Date, rating: Grade): RecordLogItem
  handleManualRating(card: Card, state: State, reviewed: Date, elapsed_days: number,
                     stability?: number, difficulty?: number, due?: Date): RecordLogItem
  reschedule(current_card: CardInput, reviews: FSRSHistory[]): RecordLogItem[]
  calculateManualRecord(current_card: CardInput, now: DateInput,
                        record_log_item?: RecordLogItem, update_memory?: boolean): RecordLogItem | null
}
```

So revlog replay = feed the full review history (an array of `{ rating, review }` at minimum — i.e. straight from a revlog table) into `f.reschedule(startCard, history)`; you get the recomputed card at each step plus a final `reschedule_item` to persist. Manual entries (`Rating.Manual`) are supported for set-due-date/forget events, and `rollback()` inverts a single review using its `ReviewLog`.

## 8. Mapping onto our `Scheduler` design

Target interface: `schedule(cardState, rating, now) -> newCardState` + `initialState()`, per-algorithm state in sqlite, append-only revlog.

| Our design | ts-fsrs |
|---|---|
| `initialState()` | `createEmptyCard(now)` — pure, sync; optionally pass an `afterHandler` to map straight to our row shape |
| `schedule(state, rating, now)` | `fsrs(params).next(cardState, now, rating)` → `RecordLogItem` |
| revlog row | `RecordLogItem.log` (`ReviewLog`) — **maps 1:1 to an append-only revlog row**; `next()` hands it to us for free, no extra bookkeeping |
| replay/repair | `f.reschedule(emptyCard, historyFromRevlog)` — our append-only revlog is exactly the `FSRSHistory[]` input (`rating` + `review` timestamp suffice) |
| undo last review | `f.rollback(card, lastLog)` using the persisted revlog row |
| "forget"/reset card | `f.forget(card, now, reset_count)` — emits a `Rating.Manual` log; keep it in the revlog so replay stays faithful |

Impedance mismatches / things to handle:

1. **Return shape**: `next()` returns `{ card, log }`, not just the new state. That is a feature — destructure, persist `card` into the per-algorithm state column(s) and `log` into the revlog, ideally in one transaction. Our `schedule()` wrapper should return both or the interface loses the log.
2. **Dates**: `Card`/`ReviewLog` carry `Date` objects; sqlite has no Date type. Store epoch ms (INTEGER). No hydration needed on read-back: `CardInput.due: DateInput` accepts the number directly, so the sqlite row can be passed to `next()` as-is (just cast/rename). Only if we hand `Card` objects to UI code do we need to convert.
3. **`rating` domain**: our interface's `rating` must be `Grade` (1-4) for `schedule()`; `Rating.Manual (0)` rows exist in the revlog only via `forget()`/manual reschedule, and the replay path handles them (`skipManual` option). Validate at the boundary.
4. **Parameters versioning**: `w` length identifies the FSRS generation (17/19/21) and `migrateParameters` silently upgrades old vectors — so storing the raw `FSRSParameters` JSON per user/deck is safe across library upgrades. Still, persist `FSRSVersion` (exported constant, currently `"v5.4.1 using FSRS-6.0"`) or at least the ts-fsrs semver alongside the params, since replayed schedules can differ across algorithm generations and we may want to know which engine produced a given revlog row.
5. **Fuzz nondeterminism**: `enable_fuzz: true` makes `next()` output depend on an internal seeded PRNG (seed strategy is card-derived but configurable via strategies). For reproducible replay keep `enable_fuzz: false`, or accept that `reschedule()` output may not byte-match historical intervals.
6. **Extra card fields**: FSRS-6 state is more than `(stability, difficulty)` — `learning_steps`, `reps`, `lapses`, `elapsed_days`, `scheduled_days`, `state` all live on `Card`. The per-algorithm sqlite state must store the whole `Card` (a JSON column or 9 dedicated columns), not just the memory pair.
7. **Timezone/day-cutoff**: ts-fsrs computes `elapsed_days` from raw UTC Date diffs; it has no Anki-style "next day starts at 4am" concept. If we want day-boundary semantics, we normalize `now` before calling `next()`.
