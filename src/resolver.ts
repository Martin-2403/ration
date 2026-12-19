/**
 * Barcode → Food, walking §4's tiers: the IndexedDB cache, then Open Food Facts
 * (#171). The generic-food fallback, tier 3, is #175.
 *
 * Only the tracked set is resolved (§5). What the walk could not fill is shown
 * as `unknown` in the returned food, never as 0 (§3). Whether that unknown is
 * also *stored* depends on whether OFF answered: a stored unknown means "OFF had
 * nothing" and is never asked again, so it is written only when OFF actually
 * said so. When OFF could not be asked, the gap stays absent and the next scan
 * asks again.
 *
 * Every OFF field name lives in `off.ts`; this module only sends the request and
 * reads the HTTP status.
 *
 * Each stored food it returns is touched for the cache's LRU, and each write-back
 * is followed by an eviction run (food-cache.ts, #172). Both are upkeep: they run
 * after the result is settled and never change it.
 */
import { SEED_FOODS } from './data/foods'
import type { NutrientKey, NutrientMap } from './data/nutrients'
import { foods } from './db'
import { evictFoods, touchFood } from './food-cache'
import { isOffNotFound, mapOffProduct, offProductUrl, type OffProduct } from './off'
import type { Food, NewFood } from './types'

/**
 * Required by OFF's API documentation on every request. The repository URL in
 * place of a contact address is decided on #21; the version comes from
 * package.json at build time, so it cannot drift from what is deployed.
 */
export const USER_AGENT = `Ration/${__APP_VERSION__} (https://github.com/Martin-2403/ration)`

/** OFF allows 15 product reads per minute per IP (#21). */
export const OFF_READS_PER_WINDOW = 15
export const OFF_WINDOW_MS = 60_000

/** Why OFF gave no product data. Each is a failure, not an answer (#21). */
export type OffFailure =
  /** The browser reports no connection; nothing was sent. */
  | { kind: 'offline' }
  /** The request was sent and did not complete: fetch threw. */
  | { kind: 'network-error' }
  /** OFF (or something in between) answered with a non-OK status. */
  | { kind: 'rejected'; status: number }
  /** A 200 whose body is not a product `off.ts` can read. */
  | { kind: 'invalid-response' }
  /** The read budget is spent; nothing was sent. `retryAt` is epoch ms. */
  | { kind: 'rate-limited'; retryAt: number }

/**
 * Why a found food's gaps could not be filled from OFF. Besides the failures,
 * OFF can answer with a product whose nutrition `off.ts` cannot read (stated per
 * serving, prepared, or missing): OFF may well have values, so that is not "OFF
 * had nothing" either.
 */
export type Incomplete = OffFailure | { kind: 'unreadable-nutrition' }

export type ResolveResult =
  | {
      kind: 'found'
      food: Food
      /** Which tiers the values came from. */
      origin: 'seed' | 'cache' | 'off' | 'cache+off'
      /**
       * Set when tracked nutrients OFF was never asked about, or never answered
       * in a form we can read, could not be filled now. They are unknown in
       * `food`, but not stored, so a later scan asks again.
       */
      incomplete?: Incomplete
    }
  /** OFF says no product has this barcode, and nothing is cached. */
  | { kind: 'not-found' }
  /** OFF could not be asked, and nothing is cached to fall back on. */
  | OffFailure

/** How one scan's cache upkeep ended: the ids it evicted, or what stopped it. */
export type CacheUpkeep = { evicted: readonly string[] } | { error: unknown }

export interface ResolverDeps {
  fetch?: typeof fetch
  /** Epoch ms. Stamps the throttle, each resolved value and the food's last use. */
  now?: () => number
  onLine?: () => boolean
  /** Bounds the food cache after a write-back. */
  evict?: () => Promise<readonly string[]>
  /**
   * Handed each scan's cache upkeep as it starts. The resolver does not wait for
   * it, and the promise never rejects. The default reports a failure on the
   * console; tests pass their own to await it.
   */
  onCacheUpkeep?: (upkeep: Promise<CacheUpkeep>) => void
}

/**
 * Send times of the requests in the current window, oldest first. Module-level
 * because the limit is per IP, not per call. It is not persisted, so a reload
 * within a minute of a full window can send up to twice the limit; OFF answers
 * that with a rejection, which is reported as such.
 */
let sentAt: number[] = []

/** Test seam: forget every request sent. */
export function resetOffThrottle(): void {
  sentAt = []
}

/**
 * Reserves a slot in the sliding window, or says when one frees up. A request
 * counts when it is sent, whatever comes back: OFF counts it too.
 */
function takeSlot(now: number): { retryAt: number } | undefined {
  sentAt = sentAt.filter((at) => at > now - OFF_WINDOW_MS)
  const oldest = sentAt[0]
  if (sentAt.length >= OFF_READS_PER_WINDOW && oldest !== undefined) {
    return { retryAt: oldest + OFF_WINDOW_MS }
  }
  sentAt.push(now)
  return undefined
}

type OffAnswer = { kind: 'product'; product: OffProduct } | { kind: 'not-found' } | OffFailure

async function askOff(
  barcode: string,
  keys: readonly NutrientKey[],
  at: number,
  deps: Required<ResolverDeps>,
): Promise<OffAnswer> {
  if (!deps.onLine()) return { kind: 'offline' }

  const refused = takeSlot(at)
  if (refused) return { kind: 'rate-limited', retryAt: refused.retryAt }

  let response: Response
  let body: string
  try {
    response = await deps.fetch(offProductUrl(barcode), {
      headers: { 'User-Agent': USER_AGENT },
    })
    body = await response.text()
  } catch {
    return { kind: 'network-error' }
  }

  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    json = undefined
  }

  // OFF's not-found body, sent with 404 by v3.6 (#20). A 404 without it is not
  // OFF saying "no such product", so it falls through to a rejection.
  if ((response.ok || response.status === 404) && isOffNotFound(json)) {
    return { kind: 'not-found' }
  }
  if (!response.ok) return { kind: 'rejected', status: response.status }

  const product = mapOffProduct(json, barcode, keys, at)
  return product ? { kind: 'product', product } : { kind: 'invalid-response' }
}

/** `per100g` with every tracked nutrient it lacks shown as unknown — never 0 (§3). */
function withUnknowns(food: Food, tracked: readonly NutrientKey[]): Food {
  const per100g: NutrientMap = { ...food.per100g }
  for (const key of tracked) per100g[key] ??= { value: 0, source: 'unknown' }
  return { ...food, per100g }
}

/** Stores `food` and returns the stored row, which carries the repository's stamp. */
async function store(food: NewFood): Promise<Food> {
  await foods.put(food)
  const stored = await foods.get(food.id)
  if (!stored) throw new Error(`food ${food.id} was not stored`)
  return stored
}

/** A product new to the cache, keyed by the requested barcode (#171). */
function newOffFood(barcode: string, product: OffProduct, per100g: NutrientMap): NewFood {
  return {
    id: `off-${barcode}`,
    name: product.name,
    barcode,
    per100g,
    ...(product.servingWeight === undefined ? {} : { servingWeight: product.servingWeight }),
  }
}

const defaultDeps: Required<ResolverDeps> = {
  // Wrapped: a bare reference to `fetch` called off `window` throws "Illegal invocation".
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  onLine: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  evict: () => evictFoods(),
  onCacheUpkeep: (upkeep) => {
    void upkeep.then((outcome) => {
      if ('error' in outcome) console.warn('Food cache upkeep failed', outcome.error)
    })
  },
}

/**
 * Touches the food the scan returned, then evicts if the scan wrote one back:
 * only a write-back can grow the cache. A failure is returned, not thrown, so
 * that a full or broken store can still serve a scan from the cache.
 */
async function cacheUpkeep(
  id: string,
  at: number,
  evict: (() => Promise<readonly string[]>) | undefined,
): Promise<CacheUpkeep> {
  try {
    await touchFood(id, at)
    return { evicted: evict ? await evict() : [] }
  } catch (error) {
    return { error }
  }
}

/**
 * Resolves `barcode` for the `tracked` nutrients: a seed food, then the cache,
 * then OFF for whatever the cache has never asked about (§4, #171).
 *
 * A cached food goes to OFF only for tracked nutrients absent from its map. A
 * stored value of any source, `unknown` and `user` included, is kept: OFF only
 * fills absent keys. A cached food with nothing absent makes no request.
 *
 * What OFF answered is written back to the `foods` store, as `off-<barcode>` for
 * a new product and into the same record for a cached one. Seed foods are never
 * written (§13).
 */
export async function resolveBarcode(
  barcode: string,
  tracked: readonly NutrientKey[],
  deps: ResolverDeps = {},
): Promise<ResolveResult> {
  const resolved: Required<ResolverDeps> = { ...defaultDeps, ...deps }
  let wroteBack = false
  const result = await walk(barcode, tracked, resolved, (food) => {
    wroteBack = true
    return store(food)
  })

  // Every found food but a seed is a stored row.
  if (result.kind === 'found' && result.origin !== 'seed') {
    resolved.onCacheUpkeep(
      cacheUpkeep(result.food.id, resolved.now(), wroteBack ? resolved.evict : undefined),
    )
  }

  return result
}

/** The tier walk itself; `writeBack` is how it stores a food. */
async function walk(
  barcode: string,
  tracked: readonly NutrientKey[],
  resolved: Required<ResolverDeps>,
  writeBack: (food: NewFood) => Promise<Food>,
): Promise<ResolveResult> {
  // No seed carries a barcode today. The guard stays so that one added later is
  // returned as shipped and never copied into the store (§13).
  const seed = SEED_FOODS.find((food) => food.barcode === barcode)
  if (seed) return { kind: 'found', food: withUnknowns(seed, tracked), origin: 'seed' }

  const cached = await foods.findByBarcode(barcode)
  const absent = cached ? tracked.filter((key) => cached.per100g[key] === undefined) : tracked

  if (cached && absent.length === 0) return { kind: 'found', food: cached, origin: 'cache' }

  const at = resolved.now()
  const answer = await askOff(barcode, absent, at, resolved)

  if (answer.kind !== 'product' && answer.kind !== 'not-found') {
    // Nothing is stored about the gaps: OFF was not heard, so they stay absent.
    return cached
      ? { kind: 'found', food: withUnknowns(cached, tracked), origin: 'cache', incomplete: answer }
      : answer
  }

  const product = answer.kind === 'product' ? answer.product : undefined

  if (product && !product.nutritionRead) {
    // OFF has the product but not nutrition we can read, so its gaps are not
    // "OFF had nothing" and none is stored. A cached food is left as it was. A
    // new product is stored by identity alone: a found food must be in the
    // store for a log entry to reference it by id, and with every tracked
    // nutrient absent the next scan asks OFF again.
    const incomplete = { kind: 'unreadable-nutrition' } as const
    const food = cached ?? (await writeBack(newOffFood(barcode, product, {})))
    return {
      kind: 'found',
      food: withUnknowns(food, tracked),
      origin: cached ? 'cache' : 'off',
      incomplete,
    }
  }

  // OFF answered, so what it had no value for is a stored unknown and is not
  // asked again.
  const filled: NutrientMap = {}
  for (const key of absent) {
    filled[key] = product?.per100g[key] ?? { value: 0, source: 'unknown', at }
  }

  if (!cached) {
    if (!product) return { kind: 'not-found' }
    const food = await writeBack(newOffFood(barcode, product, filled))
    return { kind: 'found', food, origin: 'off' }
  }

  // Only absent keys are filled; every stored value wins. The name is the cached
  // one, which the user may have corrected. A not-found for a cached food (one
  // entered by hand with its barcode, say) is an answer too: OFF has no values
  // for any of it. The repository drops the old `updatedAt` and stamps the write.
  const servingWeight = cached.servingWeight ?? product?.servingWeight
  const food = await writeBack({
    ...cached,
    per100g: { ...filled, ...cached.per100g },
    ...(servingWeight === undefined ? {} : { servingWeight }),
  })
  return {
    kind: 'found',
    food: withUnknowns(food, tracked),
    origin: product ? 'cache+off' : 'cache',
  }
}
