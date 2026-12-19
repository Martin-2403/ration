/**
 * Persistence (§2, §10). The UI never touches Dexie directly — it goes through
 * the repository interfaces below, so the storage layer can change without
 * touching views.
 *
 * Only the entities that exist today get tables. Supplements, schedules and lab
 * results arrive in their own layers behind a version bump; Dexie adds tables
 * and indexes without losing data.
 *
 * Seed foods are NOT stored here. They ship in data/foods.ts and stay in the
 * module (§13): storing them would make them evictable by the LRU and would
 * freeze a wrong value on every install that already copied it.
 */
import Dexie, { type EntityTable } from 'dexie'

import {
  isGoalNutrient,
  type GoalNutrientKey,
  type NewUserGoal,
  type UserGoal,
} from './data/nutrients'
import { requestPersistence } from './storage-persistence'
import type {
  DayTemplate,
  Food,
  LogEntry,
  MealTemplate,
  NewDayTemplate,
  NewFood,
  NewLogEntry,
  NewMealTemplate,
  StoredLogEntry,
} from './types'

/**
 * When a cached food was last resolved (#172), for the food cache's LRU
 * (food-cache.ts). Kept out of the food row on purpose: a scan is not an edit,
 * and bumping `Food.updatedAt` on every scan would let a stale copy win §10's
 * last-write-wins merge. Device-local bookkeeping, so it is never backed up.
 */
export interface FoodUse {
  id: string // the food's id
  lastUsedAt: number // epoch ms
}

const db = new Dexie('ration') as Dexie & {
  foods: EntityTable<Food, 'id'>
  mealTemplates: EntityTable<MealTemplate, 'id'>
  dayTemplates: EntityTable<DayTemplate, 'id'>
  // Typed by the stored shape, where the id is always present. Using LogEntry
  // here would make Dexie infer add() as returning `number | undefined`,
  // because LogEntry.id is optional for entries that have not been saved yet.
  logEntries: EntityTable<StoredLogEntry, 'id'>
  nutrientGoals: EntityTable<UserGoal, 'nutrient'>
  foodUse: EntityTable<FoodUse, 'id'>
}

db.version(1).stores({
  // barcode is indexed for the resolver's cache hit (§4). Not unique: the same
  // barcode can legitimately resolve differently per region (§14).
  foods: 'id, barcode',
  mealTemplates: 'id',
  // timestamp drives day and rolling-window queries (§9); updatedAt drives the
  // last-write-wins merge on restore (§10).
  logEntries: '++id, timestamp, updatedAt',
})

// Only the added table is listed: Dexie carries the earlier version's schema
// forward, so an upgrade adds this store and leaves existing data alone.
db.version(2).stores({
  // Keyed by nutrient id, one row per goal. A single settings row would turn
  // clearing one goal into a read-modify-write over all of them, and two tabs
  // saving at once would drop a write; a delete of one row cannot.
  nutrientGoals: 'nutrient',
})

// Days name their meals by id, so there is nothing here to index but the key:
// the list is read whole and ordered by name in memory, as the food cache is.
db.version(3).stores({
  dayTemplates: 'id',
})

// Foods, meal templates and day templates gain `updatedAt` for §10's
// last-write-wins merge (#142). The rows have no createdAt to inherit it from, so
// every existing row takes the migration time. That is acceptable for a first
// release with one device, but it is not neutral: on a restore from another
// device, a migrated row can beat a real earlier edit made there, because the
// migration time is later than that edit.
//
// No index on `updatedAt`, so no store is re-declared: the merge reads whole
// tables and compares in memory, as the lists here already do. `logEntries`
// indexes it only because nothing else bounds a read there. An index is a later
// version if a query ever wants one.
db.version(4).upgrade(async (tx) => {
  const migratedAt = Date.now()

  for (const store of ['foods', 'mealTemplates', 'dayTemplates']) {
    await tx
      .table(store)
      .toCollection()
      .modify((row: { updatedAt?: number }) => {
        row.updatedAt ??= migratedAt
      })
  }
})

// The food cache's last-use table (#172). Keyed by food id only: eviction reads
// the whole table, because a food cached before this version has no row and is
// ordered by its `updatedAt` instead, so an index on `lastUsedAt` would answer
// no query. Existing stores are untouched.
db.version(5).stores({
  foodUse: 'id',
})

export { db }

/**
 * Strips Vue reactivity before a write.
 *
 * IndexedDB serialises with structured clone, which throws DataCloneError on a
 * Proxy — and anything held in a ref or a store is one. `toRaw` only unwraps the
 * top level, so a nested array like LogEntry.items would still fail. A JSON
 * round-trip is safe here because every stored shape is plain JSON data by
 * design; keep it that way (no Date, no Map, no class instances in §7's types).
 */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * The first user write asks the browser for persistent storage (§10). It is
 * fire-and-forget on purpose: requestPersistence never rejects, and a refusal
 * or a missing API must not hold up or fail the write. The food cache is not
 * a user write — the resolver fills it — so it stays out.
 */
function noteUserWrite(): void {
  void requestPersistence()
}

/** Structural equality for plain JSON data (objects, arrays, primitives). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false

  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)

  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => key in right && sameJson(left[key], right[key]))
  )
}

/**
 * The row to write: `next` stamped with the write time, unless the stored row
 * already holds the same content, in which case it keeps its own stamp.
 *
 * A write that changes nothing must not look like an edit to §10's merge —
 * logging a food re-puts it every time, and a bumped stamp would let a stale
 * copy on another device beat a real correction there.
 */
function stamped<T extends { updatedAt: number }>(
  next: Omit<T, 'updatedAt'>,
  existing: T | undefined,
): T {
  // A stored row passed straight back carries its old stamp; it is not content.
  const row = plain(next) as Omit<T, 'updatedAt'> & { updatedAt?: number }
  delete row.updatedAt

  if (existing) {
    const { updatedAt, ...content } = existing

    if (sameJson(content, row)) return { ...row, updatedAt } as T
  }

  return { ...row, updatedAt: Date.now() } as T
}

export interface FoodRepository {
  get(id: string): Promise<Food | undefined>
  findByBarcode(barcode: string): Promise<Food | undefined>
  /** Upsert, stamping updatedAt when the content is new or changed. The resolver writes back whatever it resolved (§4). */
  put(food: NewFood): Promise<void>
  /**
   * Every stored food, for searching by name (#40).
   *
   * A whole-table read rather than an indexed query: the schema indexes `id`
   * and `barcode` only, and names need substring and diacritic-insensitive
   * matching, which no Dexie index provides. The cache holds what one person
   * has eaten, so the scan is small — but it is a scan, and a name index plus a
   * schema version becomes worth it if that stops being true.
   */
  all(): Promise<Food[]>
}

export interface MealTemplateRepository {
  list(): Promise<MealTemplate[]>
  get(id: string): Promise<MealTemplate | undefined>
  /** Upsert, stamping updatedAt when the content is new or changed. */
  put(template: NewMealTemplate): Promise<void>
  remove(id: string): Promise<void>
}

export interface DayTemplateRepository {
  list(): Promise<DayTemplate[]>
  get(id: string): Promise<DayTemplate | undefined>
  /** Upsert, stamping updatedAt when the content is new or changed. Rejects a day that has no name or names no meals. */
  put(template: NewDayTemplate): Promise<void>
  remove(id: string): Promise<void>
}

export interface LogRepository {
  /** Stamps createdAt and updatedAt, returns the new id. */
  add(entry: NewLogEntry): Promise<number>
  /** Bumps updatedAt, leaves createdAt alone. Used by a user edit (§7). */
  update(entry: StoredLogEntry): Promise<void>
  remove(id: number): Promise<void>
  get(id: number): Promise<LogEntry | undefined>
  /** Inclusive of `from`, exclusive of `to`, sorted oldest first. */
  between(from: number, to: number): Promise<LogEntry[]>
}

export interface NutrientGoalRepository {
  list(): Promise<UserGoal[]>
  get(nutrient: GoalNutrientKey): Promise<UserGoal | undefined>
  /** Upsert. Stamps updatedAt, and rejects anything the app must not store. */
  put(goal: NewUserGoal): Promise<void>
  remove(nutrient: GoalNutrientKey): Promise<void>
}

export const foods: FoodRepository = {
  get: (id) => db.foods.get(id),
  findByBarcode: (barcode) => db.foods.where('barcode').equals(barcode).first(),
  async put(food) {
    await db.foods.put(stamped(food, await db.foods.get(food.id)))
  },
  all: () => db.foods.toArray(),
}

export const mealTemplates: MealTemplateRepository = {
  list: () => db.mealTemplates.toArray(),
  get: (id) => db.mealTemplates.get(id),
  async put(template) {
    noteUserWrite()
    await db.mealTemplates.put(stamped(template, await db.mealTemplates.get(template.id)))
  },
  async remove(id) {
    await db.mealTemplates.delete(id)
  },
}

export const dayTemplates: DayTemplateRepository = {
  list: () => db.dayTemplates.toArray(),

  get: (id) => db.dayTemplates.get(id),

  // Guarded at the write boundary, like a goal target: a day with no meals runs
  // to completion having logged nothing, and an unnamed one cannot be told
  // apart in a list. A restored backup arrives here too (§10).
  async put(template) {
    if (template.name.trim().length === 0) {
      throw new Error('a day template needs a name')
    }

    if (template.mealTemplateIds.length === 0) {
      throw new Error(`day template ${template.id} names no meals`)
    }

    noteUserWrite()
    await db.dayTemplates.put(stamped(template, await db.dayTemplates.get(template.id)))
  },

  async remove(id) {
    await db.dayTemplates.delete(id)
  },
}

export const log: LogRepository = {
  // The repository stamps both timestamps rather than trusting callers: §10's
  // merge is only correct if updatedAt is always the real write time.
  add(entry) {
    noteUserWrite()
    const at = Date.now()
    return db.logEntries.add(plain({ ...entry, createdAt: at, updatedAt: at }))
  },

  async update(entry) {
    noteUserWrite()
    await db.logEntries.put(plain({ ...entry, updatedAt: Date.now() }))
  },

  async remove(id) {
    await db.logEntries.delete(id)
  },

  get: (id) => db.logEntries.get(id),

  between: (from, to) =>
    db.logEntries.where('timestamp').between(from, to, true, false).sortBy('timestamp'),
}

export const nutrientGoals: NutrientGoalRepository = {
  list: () => db.nutrientGoals.toArray(),

  get: (nutrient) => db.nutrientGoals.get(nutrient),

  // Both checks guard the write boundary, which is where a restored backup or an
  // older build's data would arrive (§10). A target of zero or below is not a
  // goal the evaluation can say anything useful about, and a micronutrient goal
  // is deliberately not offered at all (§20).
  async put(goal) {
    if (!isGoalNutrient(goal.nutrient)) {
      throw new Error(`${goal.nutrient} is not a nutrient the user may set a goal for`)
    }

    if (!Number.isFinite(goal.target) || goal.target <= 0) {
      throw new RangeError(`a goal target must be a positive number, got ${goal.target}`)
    }

    noteUserWrite()
    await db.nutrientGoals.put(plain({ ...goal, updatedAt: Date.now() }))
  },

  async remove(nutrient) {
    await db.nutrientGoals.delete(nutrient)
  },
}
