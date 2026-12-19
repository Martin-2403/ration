// Must come before db.ts, which constructs a Dexie instance on import: jsdom
// has no IndexedDB of its own.
import 'fake-indexeddb/auto'

import Dexie from 'dexie'
import { beforeEach, describe, expect, it } from 'vitest'

import { SEED_FOODS } from '../data/foods'
import { db, log } from '../db'
import { evictFoods, FOOD_CACHE_LIMIT, pinnedFoodIds, touchFood } from '../food-cache'
import type { LogEntry, MealSlot, MealTemplate, NewLogEntry } from '../types'

/** A stored food with a fixed stamp, written past the repository so the stamp holds. */
const putFood = (id: string, updatedAt = 1) =>
  db.foods.put({ id, name: `Food ${id}`, per100g: {}, updatedAt })

const putUse = (id: string, lastUsedAt: number) => db.foodUse.put({ id, lastUsedAt })

/** Cache records `off-1` … `off-n`, last used in that order. */
async function cacheRecords(n: number) {
  for (let i = 1; i <= n; i++) {
    await putFood(`off-${i}`)
    await putUse(`off-${i}`, 1_000 + i)
  }
}

const slot = (options: string[], defaultOptionId = options[0]!): MealSlot => ({
  id: `slot-${options.join('-')}`,
  label: 'Slot',
  kind: options.length > 1 ? 'variable' : 'fixed',
  options,
  defaultOptionId,
  defaultGrams: 100,
})

const meal = (id: string, slots: MealSlot[]): MealTemplate => ({
  id,
  name: `Meal ${id}`,
  slots,
  updatedAt: 1,
})

const entryNaming = (...foodIds: string[]): NewLogEntry => ({
  name: 'Snack',
  timestamp: 1,
  items: foodIds.map((foodId) => ({ kind: 'food' as const, foodId, grams: 50 })),
  totals: {},
})

const storedIds = async () => ((await db.foods.toCollection().primaryKeys()) as string[]).sort()

beforeEach(async () => {
  await Promise.all([
    db.foods.clear(),
    db.foodUse.clear(),
    db.logEntries.clear(),
    db.mealTemplates.clear(),
  ])
})

describe('pinnedFoodIds', () => {
  const entry = (items: LogEntry['items']) => ({ items })

  it.each<{
    name: string
    entries: Pick<LogEntry, 'items'>[]
    meals: MealTemplate[]
    pinned: string[]
  }>([
    {
      name: 'a food a log entry names',
      entries: [entry([{ kind: 'food', foodId: 'off-1', grams: 1 }])],
      meals: [],
      pinned: ['off-1'],
    },
    {
      name: 'every option of a meal slot',
      entries: [],
      meals: [meal('m', [slot(['off-1', 'off-2'])])],
      pinned: ['off-1', 'off-2'],
    },
    {
      name: 'a slot default missing from its options',
      entries: [],
      meals: [meal('m', [slot(['off-1'], 'off-9')])],
      pinned: ['off-1', 'off-9'],
    },
    {
      name: 'nothing for a supplement item',
      entries: [entry([{ kind: 'supplement', supplementId: 's', doses: 1, confirmed: true }])],
      meals: [],
      pinned: [],
    },
  ])('pins $name', ({ entries, meals, pinned }) => {
    expect([...pinnedFoodIds(entries, meals)].sort()).toEqual(pinned)
  })
})

describe('touchFood', () => {
  it('records the last use of a cache record without touching the food', async () => {
    await putFood('off-1', 7)

    await touchFood('off-1', 42)

    expect(await db.foodUse.get('off-1')).toEqual({ id: 'off-1', lastUsedAt: 42 })
    expect((await db.foods.get('off-1'))?.updatedAt).toBe(7)
  })

  it.each([
    { name: 'a seed food', id: SEED_FOODS[0]!.id },
    { name: 'a hand-entered food', id: 'my-apple' },
  ])('records nothing for $name, which can never be evicted', async ({ id }) => {
    await touchFood(id, 42)

    expect(await db.foodUse.count()).toBe(0)
    expect(await db.foods.count()).toBe(0)
  })
})

describe('evictFoods', () => {
  it('evicts the least recently used first, exactly down to the limit', async () => {
    await cacheRecords(5)

    expect(await evictFoods({ limit: 2 })).toEqual(['off-1', 'off-2', 'off-3'])
    expect(await storedIds()).toEqual(['off-4', 'off-5'])
  })

  it('removes the evicted foods’ last-use rows with them', async () => {
    await cacheRecords(3)

    await evictFoods({ limit: 1 })

    expect(await db.foodUse.toCollection().primaryKeys()).toEqual(['off-3'])
  })

  it('evicts nothing at or under the limit', async () => {
    await cacheRecords(3)

    expect(await evictFoods({ limit: 3 })).toEqual([])
    expect(await db.foods.count()).toBe(3)
  })

  it(`keeps ${FOOD_CACHE_LIMIT} by default`, async () => {
    await db.foods.bulkPut(
      Array.from({ length: FOOD_CACHE_LIMIT + 2 }, (_, i) => ({
        id: `off-${i}`,
        name: `Food ${i}`,
        per100g: {},
        updatedAt: 1_000 + i,
      })),
    )

    expect(await evictFoods()).toEqual(['off-0', 'off-1'])
    expect(await db.foods.count()).toBe(FOOD_CACHE_LIMIT)
  })

  it.each([
    {
      name: 'a log entry',
      pin: () => log.add(entryNaming('off-1')),
    },
    {
      name: 'a meal template slot option',
      pin: () => db.mealTemplates.put(meal('m', [slot(['my-oats', 'off-1'])])),
    },
  ])('never evicts a food named by $name, nor counts it', async ({ pin }) => {
    await cacheRecords(3)
    await pin()

    // off-1 is the oldest, but pinned: of the two left, one goes.
    expect(await evictFoods({ limit: 1 })).toEqual(['off-2'])
    expect(await storedIds()).toEqual(['off-1', 'off-3'])
  })

  it('never evicts a hand-entered food, however old, nor counts it', async () => {
    await putFood('my-apple', 0)
    await putFood('my-bread', 0)
    await cacheRecords(2)

    expect(await evictFoods({ limit: 1 })).toEqual(['off-1'])
    expect(await storedIds()).toEqual(['my-apple', 'my-bread', 'off-2'])
  })

  it.each([
    // off-old was cached before last use was tracked: its updatedAt stands in.
    { name: 'older than a tracked use', updatedAt: 10, evicted: 'off-old' },
    { name: 'newer than a tracked use', updatedAt: 30, evicted: 'off-used' },
  ])(
    'orders a food with no last-use row by its updatedAt, $name',
    async ({ updatedAt, evicted }) => {
      await putFood('off-old', updatedAt)
      await putFood('off-used', 1)
      await putUse('off-used', 20)

      expect(await evictFoods({ limit: 1 })).toEqual([evicted])
    },
  )
})

describe('evictFoods against concurrent log writes', () => {
  // fake-indexeddb implements IndexedDB's transaction scheduling: a transaction
  // waits for every earlier one whose scope overlaps it. These tests show the
  // eviction runs as one such transaction. They cannot show what a browser's
  // scheduler does, nor that an entry naming a food evicted earlier is caught:
  // the eviction cannot see the future, which is why the resolver touches what
  // it returns.

  it('keeps the food of an entry logged in the same tick, just before it', async () => {
    await cacheRecords(3)

    const [, evicted] = await Promise.all([log.add(entryNaming('off-1')), evictFoods({ limit: 1 })])

    expect(evicted).toEqual(['off-2'])
    expect(await db.foods.get('off-1')).toBeDefined()
  })

  it('holds a log write made mid-eviction until the eviction has committed', async () => {
    await cacheRecords(3)
    await log.add(entryNaming('off-3'))

    const order: string[] = []
    let written: Promise<unknown> | undefined
    // Fires as the eviction reads the log for pins, inside its transaction. The
    // write is started outside it, as the log store's would be.
    const midEviction = (row: unknown) => {
      written ??= Dexie.ignoreTransaction(() =>
        log.add(entryNaming('off-1')).then(() => order.push('log write')),
      )
      return row
    }
    db.logEntries.hook('reading', midEviction)

    try {
      await evictFoods({ limit: 1 }).then(() => order.push('eviction'))
      await written
    } finally {
      db.logEntries.hook('reading').unsubscribe(midEviction)
    }

    // Not between the pin check and the delete: after both.
    expect(order).toEqual(['eviction', 'log write'])
  })
})
