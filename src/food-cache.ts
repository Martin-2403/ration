/**
 * Bounds the IndexedDB food store (§13, #172): least recently used first, and
 * never a food the user depends on.
 *
 * Only the resolver's own cache records, `off-<barcode>`, can be evicted. Any
 * other stored food was entered by hand and is user data, and seed foods are
 * never stored at all (§13). Of the cache records, a food named by a log entry
 * or a meal template is pinned: it neither counts against the limit nor goes,
 * so offline history and templates always resolve. Day templates name meals,
 * not foods, so a food a day reaches is pinned through its meal template.
 *
 * Last use lives in the `foodUse` table, not on the food, so a scan never
 * restamps `Food.updatedAt` (db.ts explains why). A food cached before that
 * table existed has no row and counts as last used at its `updatedAt`.
 */
import { SEED_TEMPLATES } from './data/foods'
import { db } from './db'
import type { LogEntry, MealTemplate } from './types'

/** At most this many unpinned cache records are kept (#172). */
export const FOOD_CACHE_LIMIT = 500

/** The resolver keys what it caches as `off-<barcode>` (#171). */
const isCacheRecord = (id: string) => id.startsWith('off-')

/** Every food id a log entry's items or a meal template's slots name. */
export function pinnedFoodIds(
  entries: Iterable<Pick<LogEntry, 'items'>>,
  mealTemplates: Iterable<Pick<MealTemplate, 'slots'>>,
): Set<string> {
  const pinned = new Set<string>()

  for (const entry of entries) {
    for (const item of entry.items) if (item.kind === 'food') pinned.add(item.foodId)
  }

  for (const template of mealTemplates) {
    for (const slot of template.slots) {
      for (const id of slot.options) pinned.add(id)
      // Normally one of the options; named anyway so a slot that drifted keeps its default.
      pinned.add(slot.defaultOptionId)
    }
  }

  return pinned
}

/**
 * Records that the food `id` was just resolved. Only cache records are
 * tracked: nothing else can be evicted, so nothing else needs a last use.
 */
export async function touchFood(id: string, at: number): Promise<void> {
  if (!isCacheRecord(id)) return
  await db.foodUse.put({ id, lastUsedAt: at })
}

/**
 * Evicts the least recently used unpinned cache records until at most `limit`
 * remain, and returns the evicted ids, oldest first. A food goes together with
 * its `foodUse` row.
 *
 * The pin check and the delete share one read-write transaction over the foods,
 * their last use and everything that can pin one. IndexedDB serialises it
 * against any other write to those stores, so a log entry committed before the
 * eviction is always seen, and one written while it runs waits for it. What it
 * cannot do is stop a later entry naming a food that is already gone; the
 * resolver touches every food it returns, so a food being logged is the most
 * recently used and the last to go.
 */
export async function evictFoods({ limit = FOOD_CACHE_LIMIT } = {}): Promise<string[]> {
  return db.transaction('rw', [db.foods, db.foodUse, db.logEntries, db.mealTemplates], async () => {
    const cached = await db.foods.where('id').startsWith('off-').toArray()

    // Pins only lower the count, so at or under the limit there is nothing to
    // evict and no reason to read the whole log.
    if (cached.length <= limit) return []

    const pinned = pinnedFoodIds(await db.logEntries.toArray(), [
      ...(await db.mealTemplates.toArray()),
      // Seed templates name seed foods today; counted so that stays true of any template.
      ...SEED_TEMPLATES,
    ])
    const candidates = cached.filter((food) => !pinned.has(food.id))
    const excess = candidates.length - limit

    if (excess <= 0) return []

    const uses = await db.foodUse.bulkGet(candidates.map((food) => food.id))
    const lastUsed = new Map(
      candidates.map((food, i) => [food.id, uses[i]?.lastUsedAt ?? food.updatedAt]),
    )
    // Ties go by id, so which food goes does not depend on the read order.
    const evicted = candidates
      .map((food) => food.id)
      .sort((a, b) => lastUsed.get(a)! - lastUsed.get(b)! || (a < b ? -1 : 1))
      .slice(0, excess)

    await db.foods.bulkDelete(evicted)
    await db.foodUse.bulkDelete(evicted)

    return evicted
  })
}
