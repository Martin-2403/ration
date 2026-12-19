// Must come before db.ts, which constructs a Dexie instance on import: jsdom
// has no IndexedDB of its own.
import 'fake-indexeddb/auto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { NutrientKey, NutrientMap, Source } from '../data/nutrients'
import { db, foods } from '../db'
import { mapOffProduct, offProductUrl } from '../off'
import {
  OFF_WINDOW_MS,
  resetOffThrottle,
  resolveBarcode,
  USER_AGENT,
  type CacheUpkeep,
  type ResolverDeps,
} from '../resolver'
import type { NewFood } from '../types'
import pkg from '../../package.json'
import almondDrink from './fixtures/off/almond-drink-5411188112709.json'
import notFound from './fixtures/off/not-found-0000000000017.json'
import nutella from './fixtures/off/nutella-3017620422003.json'

// No shipped seed carries a barcode, so the seed tier is exercised with one
// added here; every other seed is the real one.
const SEED_BARCODE = '4000000000001'
vi.mock('../data/foods', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/foods')>()
  return {
    ...actual,
    SEED_FOODS: [
      ...actual.SEED_FOODS,
      {
        id: 'seed-with-barcode',
        name: 'Seeded',
        barcode: '4000000000001',
        per100g: { energy: { value: 100, source: 'user' } },
        updatedAt: 0,
      },
    ],
  }
})

const NUTELLA = '3017620422003'
const ALMOND = '5411188112709'
const AT = 1_766_000_000_000

// Nutella states fat and protein (manufacturer) and has an estimated vitamin C,
// but no vitamin K or biotin in any form the mapper reads.
const TRACKED: NutrientKey[] = ['fat', 'protein', 'vitaminC', 'vitaminK', 'biotin']

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

type FetchMock = ReturnType<typeof vi.fn<typeof fetch>>

/** A fetch that answers every request with `respond()`. */
const fetchReturning = (respond: () => Response | Promise<Response>): FetchMock =>
  vi.fn<typeof fetch>(async () => respond())

/** Each scan's cache upkeep, awaited after every test so none fails unseen. */
let upkeeps: Promise<CacheUpkeep>[] = []

const deps = (fetch: FetchMock, overrides: ResolverDeps = {}): ResolverDeps => ({
  fetch,
  now: () => AT,
  onLine: () => true,
  onCacheUpkeep: (upkeep) => upkeeps.push(upkeep),
  ...overrides,
})

const cachedFood = (per100g: NutrientMap, barcode = NUTELLA): NewFood => ({
  id: `off-${barcode}`,
  name: 'Nutella, as I named it',
  barcode,
  per100g,
})

beforeEach(async () => {
  await Promise.all([db.foods.clear(), db.foodUse.clear()])
  resetOffThrottle()
  upkeeps = []
})

afterEach(async () => {
  for (const outcome of await Promise.all(upkeeps)) {
    if ('error' in outcome) throw outcome.error
  }
})

describe('tier order', () => {
  it('returns a seed carrying the barcode, without a request and without storing it', async () => {
    const fetch = fetchReturning(() => json(nutella))

    const result = await resolveBarcode(SEED_BARCODE, ['energy', 'vitaminD'], deps(fetch))

    expect(result).toMatchObject({ kind: 'found', origin: 'seed' })
    expect(result.kind === 'found' && result.food.per100g).toEqual({
      energy: { value: 100, source: 'user' },
      vitaminD: { value: 0, source: 'unknown' },
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(await db.foods.count()).toBe(0)
  })

  it('answers from the cache with no request when nothing tracked is absent', async () => {
    const stored: NutrientMap = {
      fat: { value: 30.9, source: 'off-manufacturer', at: 1 },
      protein: { value: 0, source: 'unknown', at: 1 },
    }
    await foods.put(cachedFood(stored))
    const fetch = fetchReturning(() => json(nutella))

    const result = await resolveBarcode(NUTELLA, ['fat', 'protein'], deps(fetch))

    expect(result).toMatchObject({ kind: 'found', origin: 'cache' })
    expect(result.kind === 'found' && result.food.per100g).toEqual(stored)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not ask again for a nutrient stored as unknown', async () => {
    await foods.put(cachedFood({ vitaminK: { value: 0, source: 'unknown', at: 1 } }))
    const fetch = fetchReturning(() => json(nutella))

    await resolveBarcode(NUTELLA, ['vitaminK'], deps(fetch))

    expect(fetch).not.toHaveBeenCalled()
  })

  it('asks OFF only when the cache has no entry, and sends the decided request', async () => {
    const fetch = fetchReturning(() => json(nutella))

    await resolveBarcode(NUTELLA, TRACKED, deps(fetch))

    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0] ?? []
    expect(url).toBe(offProductUrl(NUTELLA))
    expect(new Headers(init?.headers).get('User-Agent')).toBe(USER_AGENT)
  })
})

describe('the User-Agent', () => {
  it('names the app, the version in package.json, and the repository (#21)', () => {
    expect(USER_AGENT).toBe(`Ration/${pkg.version} (https://github.com/Martin-2403/ration)`)
  })
})

describe('a product new to the cache', () => {
  it('stores what OFF answered as off-<barcode>, under the requested barcode', async () => {
    const result = await resolveBarcode(
      ALMOND,
      TRACKED,
      deps(fetchReturning(() => json(almondDrink))),
    )

    const stored = await foods.get(`off-${ALMOND}`)
    expect(stored).toMatchObject({
      id: `off-${ALMOND}`,
      name: 'Geröstete Mandel Ohne Zucker',
      barcode: ALMOND,
      servingWeight: 100,
    })
    expect(result).toMatchObject({ kind: 'found', origin: 'off', food: stored })
  })

  it('carries each value with the source and stamp the mapper gave it', async () => {
    await resolveBarcode(NUTELLA, TRACKED, deps(fetchReturning(() => json(nutella))))

    const mapped = mapOffProduct(nutella, NUTELLA, TRACKED, AT)?.per100g ?? {}
    const stored = (await foods.get(`off-${NUTELLA}`))?.per100g ?? {}

    expect(Object.keys(mapped).sort()).toEqual(['fat', 'protein', 'vitaminC'])
    for (const key of Object.keys(mapped) as NutrientKey[]) {
      expect(stored[key]).toEqual(mapped[key])
    }
    expect(stored.fat).toEqual({ value: 30.9, source: 'off-manufacturer', at: AT })
    expect(stored.vitaminC?.source).toBe('off-estimated')
    expect(stored.vitaminC?.value).toBeCloseTo(0.575525, 9)
  })

  it('resolves only the tracked set', async () => {
    const result = await resolveBarcode(NUTELLA, ['fat'], deps(fetchReturning(() => json(nutella))))

    // Nutella states energy, sugars, salt and more; none of it is asked for.
    expect(Object.keys((await foods.get(`off-${NUTELLA}`))?.per100g ?? {})).toEqual(['fat'])
    expect(result.kind === 'found' && Object.keys(result.food.per100g)).toEqual(['fat'])
  })

  it('stores and returns what OFF had nothing for as unknown, never as 0', async () => {
    const result = await resolveBarcode(NUTELLA, TRACKED, deps(fetchReturning(() => json(nutella))))

    const stored = (await foods.get(`off-${NUTELLA}`))?.per100g ?? {}
    expect(stored.vitaminK).toEqual({ value: 0, source: 'unknown', at: AT })
    expect(stored.biotin).toEqual({ value: 0, source: 'unknown', at: AT })

    const returned = result.kind === 'found' ? result.food.per100g : {}
    expect(Object.keys(returned).sort()).toEqual([...TRACKED].sort())
    // A 0 that is not marked unknown would read as a measured zero (§3).
    expect(Object.values(returned).filter((v) => v.value === 0 && v.source !== 'unknown')).toEqual(
      [],
    )
  })
})

describe('a cached food with tracked nutrients never asked about', () => {
  it('asks OFF for those alone and fills them into the same record', async () => {
    await foods.put(cachedFood({ fat: { value: 30.9, source: 'off-manufacturer', at: 1 } }))
    const fetch = fetchReturning(() => json(nutella))

    const result = await resolveBarcode(NUTELLA, ['fat', 'protein', 'vitaminK'], deps(fetch))

    expect(fetch).toHaveBeenCalledTimes(1)
    const stored = await foods.get(`off-${NUTELLA}`)
    expect(stored?.name).toBe('Nutella, as I named it')
    expect(stored?.per100g).toEqual({
      fat: { value: 30.9, source: 'off-manufacturer', at: 1 },
      protein: { value: 6.3, source: 'off-manufacturer', at: AT },
      vitaminK: { value: 0, source: 'unknown', at: AT },
    })
    expect(result).toMatchObject({ kind: 'found', origin: 'cache+off', food: stored })
    expect(await db.foods.count()).toBe(1)
  })

  it.each<Source>(['user', 'off-packaging', 'off-estimated', 'label-ocr'])(
    'never overwrites a cached %s value with OFF',
    async (source) => {
      await foods.put(cachedFood({ fat: { value: 1, source } }))

      await resolveBarcode(NUTELLA, ['fat', 'protein'], deps(fetchReturning(() => json(nutella))))

      const stored = (await foods.get(`off-${NUTELLA}`))?.per100g
      expect(stored?.fat).toEqual({ value: 1, source })
      expect(stored?.protein?.source).toBe('off-manufacturer')
    },
  )

  it('stores the gaps as unknown when OFF says it has no such product', async () => {
    await foods.put(cachedFood({ fat: { value: 3, source: 'user' } }, '0000000000017'))

    const result = await resolveBarcode(
      '0000000000017',
      ['fat', 'protein'],
      deps(fetchReturning(() => json(notFound, 404))),
    )

    expect(result).toMatchObject({ kind: 'found', origin: 'cache' })
    expect((await foods.get('off-0000000000017'))?.per100g).toEqual({
      fat: { value: 3, source: 'user' },
      protein: { value: 0, source: 'unknown', at: AT },
    })
  })
})

// OFF has the product, but states its nutrition in a form the mapper cannot
// read. OFF may well have values, so nothing is stored as unknown.
const unreadable: [string, unknown][] = [
  [
    'a per-serving aggregate',
    (() => {
      const copy = structuredClone(nutella)
      copy.product.nutrition.aggregated_set.per = 'serving'
      return copy
    })(),
  ],
  [
    'no nutrition',
    (() => {
      const copy: Record<string, unknown> & { product: Record<string, unknown> } =
        structuredClone(nutella)
      delete copy.product.nutrition
      return copy
    })(),
  ],
]

describe('a product whose nutrition cannot be read', () => {
  it.each(unreadable)(
    'stores a new product by identity alone after %s, and asks again next scan',
    async (_, body) => {
      const fetch: FetchMock = vi.fn<typeof globalThis.fetch>()
      fetch.mockResolvedValueOnce(json(body)).mockResolvedValueOnce(json(nutella))

      const result = await resolveBarcode(NUTELLA, ['fat', 'protein'], deps(fetch))

      const stored = await foods.get(`off-${NUTELLA}`)
      expect(stored).toMatchObject({ name: 'Nutella', barcode: NUTELLA, per100g: {} })
      expect(result).toEqual({
        kind: 'found',
        origin: 'off',
        incomplete: { kind: 'unreadable-nutrition' },
        food: {
          ...stored,
          per100g: {
            fat: { value: 0, source: 'unknown' },
            protein: { value: 0, source: 'unknown' },
          },
        },
      })

      const again = await resolveBarcode(NUTELLA, ['fat', 'protein'], deps(fetch))

      expect(fetch).toHaveBeenCalledTimes(2)
      expect(again).toMatchObject({ kind: 'found', origin: 'cache+off' })
      expect((await foods.get(`off-${NUTELLA}`))?.per100g.fat).toEqual({
        value: 30.9,
        source: 'off-manufacturer',
        at: AT,
      })
    },
  )

  it.each(unreadable)(
    'leaves a cached food’s gaps unstored after %s, and asks again next scan',
    async (_, body) => {
      await foods.put(cachedFood({ fat: { value: 1, source: 'user' } }))
      const before = await foods.get(`off-${NUTELLA}`)
      const fetch = fetchReturning(() => json(body))

      const result = await resolveBarcode(NUTELLA, ['fat', 'protein'], deps(fetch))

      expect(result).toEqual({
        kind: 'found',
        origin: 'cache',
        incomplete: { kind: 'unreadable-nutrition' },
        food: {
          ...before,
          per100g: {
            fat: { value: 1, source: 'user' },
            protein: { value: 0, source: 'unknown' },
          },
        },
      })
      expect(await foods.get(`off-${NUTELLA}`)).toEqual(before)

      await resolveBarcode(NUTELLA, ['fat', 'protein'], deps(fetch))
      expect(fetch).toHaveBeenCalledTimes(2)
    },
  )
})

// Each way of not hearing from OFF, with what the resolver must report. None
// of them is "no such product" (#21).
const failures: [string, Partial<ResolverDeps>, () => Response | Promise<Response>, unknown][] = [
  ['offline', { onLine: () => false }, () => json(nutella), { kind: 'offline' }],
  [
    'a fetch that throws',
    {},
    () => Promise.reject(new TypeError('Failed to fetch')),
    { kind: 'network-error' },
  ],
  ['a 403', {}, () => json({}, 403), { kind: 'rejected', status: 403 }],
  ['a 429', {}, () => json({}, 429), { kind: 'rejected', status: 429 }],
  ['a 500', {}, () => new Response('oops', { status: 500 }), { kind: 'rejected', status: 500 }],
  [
    'a 404 that is not OFF’s not-found body',
    {},
    () => new Response('<html>Not Found</html>', { status: 404 }),
    { kind: 'rejected', status: 404 },
  ],
  [
    'a 200 the mapper cannot read',
    {},
    () => json({ status: 'success' }),
    { kind: 'invalid-response' },
  ],
  [
    'a 200 that is not JSON',
    {},
    () => new Response('<html>', { status: 200 }),
    { kind: 'invalid-response' },
  ],
]

describe('when OFF cannot be heard', () => {
  it('reports OFF’s not-found body as not-found, and stores nothing', async () => {
    const result = await resolveBarcode(
      '0000000000017',
      TRACKED,
      deps(fetchReturning(() => json(notFound, 404))),
    )

    expect(result).toEqual({ kind: 'not-found' })
    expect(await db.foods.count()).toBe(0)
  })

  it.each(failures)(
    'with no cache entry, reports %s as itself',
    async (_, overrides, respond, expected) => {
      const fetch = fetchReturning(respond)

      const result = await resolveBarcode(NUTELLA, TRACKED, deps(fetch, overrides))

      expect(result).toEqual(expected)
      expect(await db.foods.count()).toBe(0)
    },
  )

  it.each(failures)(
    'with a cache entry, returns it marked incomplete after %s and stores nothing about the gaps',
    async (_, overrides, respond, expected) => {
      await foods.put(cachedFood({ fat: { value: 30.9, source: 'off-manufacturer', at: 1 } }))
      const before = await foods.get(`off-${NUTELLA}`)

      const result = await resolveBarcode(
        NUTELLA,
        ['fat', 'protein'],
        deps(fetchReturning(respond), overrides),
      )

      expect(result).toEqual({
        kind: 'found',
        origin: 'cache',
        incomplete: expected,
        food: {
          ...before,
          per100g: {
            fat: { value: 30.9, source: 'off-manufacturer', at: 1 },
            protein: { value: 0, source: 'unknown' },
          },
        },
      })
      expect(await foods.get(`off-${NUTELLA}`)).toEqual(before)
    },
  )

  it('sends nothing while offline, and does not spend the budget', async () => {
    const fetch = fetchReturning(() => json(nutella))

    for (let i = 0; i < 20; i++) {
      await resolveBarcode(NUTELLA, TRACKED, deps(fetch, { onLine: () => false }))
    }
    expect(fetch).not.toHaveBeenCalled()

    expect(await resolveBarcode(NUTELLA, TRACKED, deps(fetch))).toMatchObject({ kind: 'found' })
  })
})

describe('the read budget', () => {
  // Fifteen product reads per minute per IP (#21), counted when sent.
  const scanAt = (at: number, fetch: FetchMock, barcode = '0000000000017') =>
    resolveBarcode(barcode, TRACKED, deps(fetch, { now: () => at }))

  it('sends fifteen reads, refuses the sixteenth until the oldest leaves the window', async () => {
    const fetch = fetchReturning(() => json(notFound, 404))

    await scanAt(AT, fetch)
    for (let i = 1; i < 15; i++) await scanAt(AT + i * 1000, fetch)
    expect(fetch).toHaveBeenCalledTimes(15)

    expect(await scanAt(AT + 30_000, fetch)).toEqual({
      kind: 'rate-limited',
      retryAt: AT + OFF_WINDOW_MS,
    })
    expect(await scanAt(AT + OFF_WINDOW_MS - 1, fetch)).toEqual({
      kind: 'rate-limited',
      retryAt: AT + OFF_WINDOW_MS,
    })
    expect(fetch).toHaveBeenCalledTimes(15)

    // The first read has left the window; the second, sent a second later, has not.
    expect(await scanAt(AT + OFF_WINDOW_MS, fetch)).toEqual({ kind: 'not-found' })
    expect(await scanAt(AT + OFF_WINDOW_MS, fetch)).toEqual({
      kind: 'rate-limited',
      retryAt: AT + 1000 + OFF_WINDOW_MS,
    })
    expect(fetch).toHaveBeenCalledTimes(16)
  })

  it('counts failed reads too', async () => {
    const fetch = fetchReturning(() => json({}, 500))

    for (let i = 0; i < 15; i++) await scanAt(AT, fetch)

    expect(await scanAt(AT, fetch)).toEqual({ kind: 'rate-limited', retryAt: AT + OFF_WINDOW_MS })
    expect(fetch).toHaveBeenCalledTimes(15)
  })

  it('returns a cached food marked rate-limited, with its gaps unstored', async () => {
    const fetch = fetchReturning(() => json(notFound, 404))
    for (let i = 0; i < 15; i++) await scanAt(AT, fetch)
    await foods.put(cachedFood({ fat: { value: 1, source: 'user' } }))

    const result = await scanAt(AT, fetch, NUTELLA)

    expect(result).toMatchObject({
      kind: 'found',
      origin: 'cache',
      incomplete: { kind: 'rate-limited', retryAt: AT + OFF_WINDOW_MS },
    })
    expect(Object.keys((await foods.get(`off-${NUTELLA}`))?.per100g ?? {})).toEqual(['fat'])
  })
})

describe('cache upkeep (#172)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** The upkeep the last scan started, taken out of the after-test check. */
  const lastUpkeep = () => {
    const upkeep = upkeeps.pop()
    if (!upkeep) throw new Error('the scan started no cache upkeep')
    return upkeep
  }

  it('refreshes the last use on a cache hit, and leaves the food’s updatedAt alone', async () => {
    await foods.put(cachedFood({ fat: { value: 30.9, source: 'off-manufacturer', at: 1 } }))
    const before = await foods.get(`off-${NUTELLA}`)
    const evict = vi.fn(async () => [])

    const result = await resolveBarcode(
      NUTELLA,
      ['fat'],
      deps(
        fetchReturning(() => json(nutella)),
        { now: () => AT + 5, evict },
      ),
    )

    expect(await lastUpkeep()).toEqual({ evicted: [] })
    expect(result).toMatchObject({ kind: 'found', origin: 'cache' })
    expect(await db.foodUse.get(`off-${NUTELLA}`)).toEqual({
      id: `off-${NUTELLA}`,
      lastUsedAt: AT + 5,
    })
    expect(await foods.get(`off-${NUTELLA}`)).toEqual(before)
    // Nothing was written back, so the cache cannot have grown.
    expect(evict).not.toHaveBeenCalled()
  })

  it('stamps a new product’s last use and then evicts', async () => {
    const evict = vi.fn(async () => ['off-old'])

    await resolveBarcode(
      NUTELLA,
      TRACKED,
      deps(
        fetchReturning(() => json(nutella)),
        { evict },
      ),
    )

    expect(await lastUpkeep()).toEqual({ evicted: ['off-old'] })
    expect(await db.foodUse.get(`off-${NUTELLA}`)).toEqual({ id: `off-${NUTELLA}`, lastUsedAt: AT })
    expect(evict).toHaveBeenCalledOnce()
  })

  it('evicts after filling gaps into a cached record', async () => {
    await foods.put(cachedFood({ fat: { value: 30.9, source: 'off-manufacturer', at: 1 } }))
    const evict = vi.fn(async () => [])

    await resolveBarcode(
      NUTELLA,
      TRACKED,
      deps(
        fetchReturning(() => json(nutella)),
        { evict },
      ),
    )

    await lastUpkeep()
    expect(evict).toHaveBeenCalledOnce()
  })

  it('starts none for a seed food, which is never stored', async () => {
    const onCacheUpkeep = vi.fn()

    await resolveBarcode(
      SEED_BARCODE,
      TRACKED,
      deps(
        fetchReturning(() => json(nutella)),
        { onCacheUpkeep },
      ),
    )

    expect(onCacheUpkeep).not.toHaveBeenCalled()
    expect(await db.foodUse.count()).toBe(0)
  })

  it('records no last use for a hand-entered food found by its barcode', async () => {
    await foods.put({ ...cachedFood({ fat: { value: 1, source: 'user' } }), id: 'my-spread' })

    await resolveBarcode(NUTELLA, ['fat'], deps(fetchReturning(() => json(nutella))))

    expect(await lastUpkeep()).toEqual({ evicted: [] })
    expect(await db.foodUse.count()).toBe(0)
  })

  it.each([
    {
      name: 'the eviction rejects',
      fail: () => ({ evict: () => Promise.reject(new Error('quota')) }),
    },
    {
      name: 'the last-use write rejects',
      fail: () => {
        vi.spyOn(db.foodUse, 'put').mockRejectedValueOnce(new Error('quota'))
        return {}
      },
    },
  ])('returns the same result when $name', async ({ fail }) => {
    // The repository stamps updatedAt from the real clock; both scans must see the same one.
    vi.spyOn(Date, 'now').mockReturnValue(AT)
    const working = await resolveBarcode(
      NUTELLA,
      TRACKED,
      deps(fetchReturning(() => json(nutella))),
    )
    await lastUpkeep()
    await db.foods.clear()
    resetOffThrottle()

    const failing = await resolveBarcode(
      NUTELLA,
      TRACKED,
      deps(
        fetchReturning(() => json(nutella)),
        fail(),
      ),
    )

    expect(await lastUpkeep()).toEqual({ error: new Error('quota') })
    expect(failing).toEqual(working)
    expect(await foods.get(`off-${NUTELLA}`)).toBeDefined()
  })
})
