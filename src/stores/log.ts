/**
 * The day's log (§16). Reads through Dexie's liveQuery, so a write anywhere —
 * including another tab — refreshes the view without a manual refetch.
 */
import { liveQuery, type Subscription } from 'dexie'
import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref, watch } from 'vue'

import { addLocalDays, nextLocalMidnight, startOfLocalDay } from '../dates'
import { foods, log } from '../db'
import { findFood } from '../food-lookup'
import { requestPersistence } from '../storage-persistence'
import { mergeTotals, nutrientsFor, sumTotals } from '../totals'
import type { LogEntry, NewFood, NewLogEntry, StoredLogEntry } from '../types'

export const useLogStore = defineStore('log', () => {
  /** Local midnight of the day being shown (§9). */
  const day = ref(startOfLocalDay())
  const entries = ref<LogEntry[]>([])
  const loading = ref(true)

  let subscription: Subscription | undefined

  // Resubscribe whenever the day changes: the query bounds are captured per
  // subscription, so a new day needs a new one.
  watch(
    day,
    (from) => {
      subscription?.unsubscribe()
      loading.value = true

      const to = nextLocalMidnight(from)
      subscription = liveQuery(() => log.between(from, to)).subscribe({
        next: (rows) => {
          entries.value = rows
          loading.value = false
        },
      })
    },
    { immediate: true },
  )

  onScopeDispose(() => subscription?.unsubscribe())

  /**
   * Totals for the day, merged from each entry's stored snapshot rather than
   * recomputed from the food cache — history must not shift under later
   * upstream data (§9).
   */
  const dayTotals = computed(() => mergeTotals(entries.value.map((entry) => entry.totals)))

  const isToday = computed(() => day.value === startOfLocalDay())

  function goToDay(at: number) {
    day.value = startOfLocalDay(at)
  }

  function shiftDay(days: number) {
    day.value = addLocalDays(day.value, days)
  }

  async function logMeal(entry: NewLogEntry) {
    return log.add(entry)
  }

  /**
   * Stores a food the user entered or corrected, without logging anything (#93).
   *
   * Asks for persistent storage itself because `foods.put` does not: the repository
   * leaves the food cache out of §10's "every user write", since the resolver
   * fills it. Here the food is the user's own, and when nothing is logged
   * alongside it this is the only write there is to ask on behalf of.
   *
   * Existing log entries are not touched: they snapshot their totals (§9), so a
   * correction changes what future logs resolve to and rewrites no history.
   */
  async function saveFood(food: NewFood) {
    await foods.put(food)
    void requestPersistence()
  }

  /**
   * Quick-log of a single food (§7): no template, one item, no slot. The food is
   * stored first — a log entry referencing an id that resolves to nothing would
   * leave history unreadable, and §13 relies on stored foods to pin what has
   * been logged.
   *
   * A barcode-resolved food goes through `logResolvedFood` instead.
   *
   * `timestamp` is when it was eaten, which is not always now: the log surface
   * can name an earlier day (§7, #61).
   */
  async function logFood(food: NewFood, grams: number, timestamp = Date.now()) {
    await saveFood(food)

    return logResolvedFood(food, grams, timestamp)
  }

  /**
   * Quick-log of a food `resolveBarcode` returned (#174): the entry and nothing
   * else. The totals snapshot the food as shown, unknowns included (§9).
   *
   * The food is not stored again, because the resolver has already stored what
   * it may. What it returns can differ from what it stored: a gap OFF was not
   * heard on is shown as unknown but left absent so the next scan asks again
   * (#171), and re-putting it would make that unknown permanent. A seed food is
   * never copied into the store (§13). Every food it returns is findable by id
   * either way, so the entry is never left pointing at nothing.
   */
  async function logResolvedFood(food: NewFood, grams: number, timestamp = Date.now()) {
    return log.add({
      name: food.name,
      timestamp,
      items: [{ kind: 'food', foodId: food.id, grams }],
      totals: sumTotals([nutrientsFor(food, grams)]),
    })
  }

  /** Writes an entry as given. Callers that changed items should use reviseEntry. */
  async function updateEntry(entry: StoredLogEntry) {
    await log.update(entry)
  }

  /**
   * A user edit (§7): re-resolve each item and re-snapshot totals, rather than
   * patching the stored numbers. Patching would let the totals drift out of
   * agreement with the items they claim to describe.
   *
   * Note this does pull in current food data. §9 forbids *upstream* changes from
   * rewriting history on their own, but an edit is the user asking for a rewrite
   * — so if a food has been corrected since, the revised entry reflects that.
   */
  async function reviseEntry(entry: StoredLogEntry) {
    const maps = await Promise.all(
      entry.items.map(async (item) => {
        // Supplements resolve per dose and arrive with §8; until then a
        // supplement item contributes nothing rather than guessing.
        if (item.kind !== 'food') return {}

        const food = await findFood(item.foodId)

        return food ? nutrientsFor(food, item.grams) : {}
      }),
    )

    await log.update({ ...entry, totals: sumTotals(maps) })
  }

  async function removeEntry(id: number) {
    await log.remove(id)
  }

  return {
    day,
    entries,
    loading,
    dayTotals,
    isToday,
    goToDay,
    shiftDay,
    logMeal,
    saveFood,
    logFood,
    logResolvedFood,
    updateEntry,
    reviseEntry,
    removeEntry,
  }
})
