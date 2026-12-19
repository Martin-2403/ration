/**
 * Open Food Facts product responses, mapped to the app's own types (#170).
 *
 * Every OFF field name lives in this module and nowhere else: the resolver's tier
 * walk, provenance and cache (#171) are written against `NutrientMap`, so a change
 * in OFF's schema lands here as a one-file diff, and the recorded fixtures in
 * `__tests__/fixtures/off/` make it a failing test first.
 *
 * The structure read is `product.nutrition.aggregated_set` from a pinned
 * `/api/v3.6/` response (#20). It is the only place that carries a per-nutrient
 * source, OFF's estimates included, and pinning the version keeps the shape from
 * moving under us when a newer breaking version ships.
 *
 * Nothing here fetches. The HTTP client, User-Agent, throttling and status
 * handling live in `resolver.ts` (#171), which asks this module what a body means.
 */

import type { NutrientKey, NutrientMap, NutrientValue, Source } from './data/nutrients'
import { saltFromSodium, toCanonical, type IncomingUnit } from './units'

const API_BASE = 'https://world.openfoodfacts.org/api/v3.6/product/'

// Only what `mapOffProduct` reads. `nutrition` cannot be narrowed further: the
// aggregated set comes with the input sets it was built from.
const FIELDS = [
  'product_name',
  'product_name_de',
  'product_name_en',
  'serving_quantity',
  'serving_quantity_unit',
  'nutrition',
].join(',')

/** The pinned v3.6 product URL for `barcode`, asking only for the fields mapped here. */
export function offProductUrl(barcode: string): string {
  return `${API_BASE}${encodeURIComponent(barcode)}?fields=${FIELDS}`
}

/**
 * The human-readable product page for `barcode`, which OFF's terms of use ask an
 * attribution to link to when the data shown is for one product (#78).
 */
export function offProductPageUrl(barcode: string): string {
  return `https://world.openfoodfacts.org/product/${encodeURIComponent(barcode)}`
}

/** The licence OFF's database is under, named in every notice (ODbL §4.3, #21). */
export const ODBL_URL = 'https://opendatacommons.org/licenses/odbl/1-0/'

/** The licence the database's individual contents are under (#21). */
export const DBCL_URL = 'https://opendatacommons.org/licenses/dbcl/1-0/'

/**
 * OFF's site, which its terms of use ask an attribution to link to when the data
 * shown is not one product's — a day or a window sums many (#78).
 */
export const OFF_SITE_URL = 'https://world.openfoodfacts.org'

/**
 * Registry key → the OFF nutrient ids that may fill it, in order of preference.
 *
 * Ids are from OFF's nutrients taxonomy, `taxonomies/nutrients.txt` in
 * openfoodfacts/openfoodfacts-server at commit 953f42d056561aa0e645ef0e816d4ed57dc75939,
 * retrieved 2026-12-18. A key is mapped only where the OFF entry means what the
 * registry entry means (Annex XIII of Regulation 1169/2011, §5); a key with no
 * matching id gets an empty list and the reason beside it. Typed over every
 * registry key, so a new registry entry does not compile until it is decided here.
 */
const OFF_IDS: Record<NutrientKey, readonly string[]> = {
  // kcal when OFF has it; otherwise kJ, converted by `toCanonical`. OFF's plain
  // `energy` is kJ too ("unit:en: kj" in the taxonomy), and its stated unit is
  // read like any other, so it is a last resort rather than a guess. The order
  // breaks ties only: a measured kJ beats a computed kcal, see `mostTrusted`.
  energy: ['energy-kcal', 'energy-kj', 'energy'],
  fat: ['fat'],
  saturates: ['saturated-fat'],
  // `carbohydrates` is the EU-style figure. `carbohydrates-total` includes fibre
  // (the US declaration) and is not what Annex XIII calls carbohydrate.
  carbohydrate: ['carbohydrates'],
  sugars: ['sugars'],
  protein: ['proteins'],
  // A stated salt wins over sodium when equally trusted, see `saltCandidates`.
  salt: ['salt'],

  // Accepted as µg RAE, the registry's basis (decided on #170, 2026-12-18). Labels
  // state vitamin A in µg without saying RE or RAE; most label vitamin A is
  // preformed retinol, where the two agree, so the error is confined to
  // β-carotene-rich products, where RE runs about twice RAE. OFF's separate
  // `beta-carotene` id is not vitamin A activity and is not read.
  vitaminA: ['vitamin-a'],
  // `vitamin-d` only. `vitamin-d2` and `vitamin-d3` are parts of it.
  vitaminD: ['vitamin-d'],
  // Accepted as mg α-tocopherol, the registry's basis (#169, #170).
  vitaminE: ['vitamin-e'],
  // `vitamin-k` only. `phylloquinone` is vitamin K1, one form of it, so taking it
  // in place of an absent total would understate the total as if it were one.
  vitaminK: ['vitamin-k'],
  vitaminC: ['vitamin-c'],
  thiamin: ['vitamin-b1'],
  riboflavin: ['vitamin-b2'],
  // OFF's `vitamin-pp` is "Vitamin B3/PP (Niacin)", the label's niacin (decided by
  // Martin, 2026-12-18). Its synonyms include "Nicotinic acid", one form of it.
  niacin: ['vitamin-pp'],
  vitaminB6: ['vitamin-b6'],
  // OFF's `vitamin-b9` is "Folic acid", Annex XIII's label term, which the key is
  // named for; `folates` ("total folates") is not read (decided by Martin,
  // 2026-12-18).
  folicAcid: ['vitamin-b9'],
  vitaminB12: ['vitamin-b12'],
  biotin: ['biotin'],
  pantothenicAcid: ['pantothenic-acid'],

  potassium: ['potassium'],
  chloride: ['chloride'],
  calcium: ['calcium'],
  phosphorus: ['phosphorus'],
  magnesium: ['magnesium'],
  iron: ['iron'],
  zinc: ['zinc'],
  copper: ['copper'],
  manganese: ['manganese'],
  fluoride: ['fluoride'],
  selenium: ['selenium'],
  chromium: ['chromium'],
  molybdenum: ['molybdenum'],
  iodine: ['iodine'],
}

// The aggregated set states units normalised to g, kJ and kcal (#20); the rest
// are spellings OFF accepts as input, listed so that one reaching the aggregate
// still converts. Micro is spelled both ways: µ U+00B5 (micro sign) and μ U+03BC
// (Greek mu). Anything else — '% vol', '% DV', '' — is not a unit we can convert,
// and its nutrient is left out. A Map, not an object, so that a unit string like
// "constructor" cannot match a prototype property.
const OFF_UNITS = new Map<string, IncomingUnit>([
  ['kcal', 'kcal'],
  ['kJ', 'kJ'],
  ['kj', 'kJ'],
  ['g', 'g'],
  ['mg', 'mg'],
  ['\u00b5g', 'µg'],
  ['\u03bcg', 'µg'],
  ['mcg', 'µg'],
  // An IU figure converts only where `units.ts` has a factor that needs no form
  // (vitamin D). For vitamins A and E the form is not in the response, so
  // `toCanonical` refuses, as it should.
  ['IU', 'IU'],
  ['iu', 'IU'],
])

// OFF's `source` on an aggregated nutrient → §3 (decided on #20, 2026-11-09). Its
// schema declares the field a free string, so anything not listed here — absent
// included — is a provenance we cannot read, and the value is left out rather
// than given a source we made up.
const OFF_SOURCES = new Map<string, Source>([
  ['manufacturer', 'off-manufacturer'],
  ['packaging', 'off-packaging'],
  ['estimate', 'off-estimated'],
  ['usda', 'off-estimated'],
])

// The aggregate's basis. Products OFF reports per 100 ml are taken as per 100 g:
// 100 ml ≈ 100 g, decided on #170 (2026-12-15). It is wrong by the density —
// a few percent for most drinks — and no density is available to do better.
const PER_100 = new Set(['100g', '100ml'])

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/**
 * One aggregated nutrient, converted to `key`'s canonical unit with its source —
 * or undefined when any part of it cannot be read. `convert` is `toCanonical` for
 * an ordinary nutrient and the sodium-to-salt conversion for derived salt.
 */
function readNutrient(
  entry: unknown,
  convert: (value: number, unit: IncomingUnit) => number | undefined,
  at: number,
): NutrientValue | undefined {
  if (!isObject(entry)) return undefined

  const { value, unit, source, modifier } = entry
  if (typeof value !== 'number' || typeof unit !== 'string') return undefined

  const offSource = typeof source === 'string' ? OFF_SOURCES.get(source) : undefined
  if (offSource === undefined) return undefined

  // `~` marks a value OFF computed rather than read — sodium derived from salt,
  // kcal from kJ — and it keeps the source of the set it was computed in, so
  // "packaging" plus `~` is not a label figure (#20). Decided as estimated.
  //
  // The other modifiers (`<`, `<=`, `>`, `>=`) make the number a bound, not an
  // amount: "< 0.5 g" is not 0.5 g. A bound is left out rather than stored as if
  // it were exact (decided by Martin, 2026-12-18).
  let resolved: Source
  if (modifier === undefined) resolved = offSource
  else if (modifier === '~') resolved = 'off-estimated'
  else return undefined

  // An estimated zero often means the ingredient tables had no figure, not that
  // there is none, so it is no data (#170). A zero from the label or the
  // producer is a real zero.
  if (resolved === 'off-estimated' && value === 0) return undefined

  const incoming = OFF_UNITS.get(unit)
  if (incoming === undefined) return undefined

  const canonical = convert(value, incoming)
  if (canonical === undefined) return undefined

  return { value: canonical, source: resolved, at }
}

// Ids whose IU entries OFF converts to grams with one fixed factor before the
// aggregate (taxonomy `iu_value`: 0.3 µg for vitamin A, 0.667 mg for vitamin E,
// the natural form's). The right factor depends on the form (#18), so such a
// value is left out (decided by Martin, 2026-12-18).
const FORM_DEPENDENT_IU = new Set(['vitamin-a', 'vitamin-e'])

/**
 * Whether the input set an aggregated entry came from states it in IU. The
 * entry's `source_index` points into `input_sets`; where it is missing or does
 * not lead to a set of the same source, every set of that source is checked.
 * A response that gives no way to tell — no input sets, or none of that source
 * holding the nutrient — reads as not IU, and the value is accepted.
 *
 * In the responses recorded on 2026-12-18 the input sets state their units
 * normalised to grams, as the aggregate does, so whether OFF keeps an entered
 * 'IU' there is unconfirmed.
 */
function enteredInIU(aggregate: Aggregate, id: string): boolean {
  const entry = aggregate.nutrients[id]
  if (!isObject(entry) || typeof entry.source !== 'string') return false
  const sets = aggregate.inputSets.filter(isObject)
  const indexed =
    typeof entry.source_index === 'number' ? aggregate.inputSets[entry.source_index] : undefined
  const from =
    isObject(indexed) && indexed.source === entry.source
      ? [indexed]
      : sets.filter((set) => set.source === entry.source)
  return from.some((set) => {
    const nutrient = isObject(set.nutrients) ? set.nutrients[id] : undefined
    return (
      isObject(nutrient) &&
      typeof nutrient.unit === 'string' &&
      nutrient.unit.toLowerCase() === 'iu'
    )
  })
}

/** Each of `ids` read as a value for `key`, in order; undefined where unusable. */
function candidates(
  key: NutrientKey,
  ids: readonly string[],
  aggregate: Aggregate,
  at: number,
): (NutrientValue | undefined)[] {
  // The ids are this module's own, none a prototype property, so a plain lookup
  // is safe; an absent one reads as undefined.
  return ids.map((id) =>
    FORM_DEPENDENT_IU.has(id) && enteredInIU(aggregate, id)
      ? undefined
      : readNutrient(aggregate.nutrients[id], (v, unit) => toCanonical(key, v, unit), at),
  )
}

/**
 * Salt as stated, then salt derived from sodium (salt = 2.5 × sodium, §6). The
 * derived value keeps sodium's source: the arithmetic adds no uncertainty that
 * the source does not already carry.
 */
function saltCandidates(aggregate: Aggregate, at: number): (NutrientValue | undefined)[] {
  return [
    ...candidates('salt', OFF_IDS.salt, aggregate, at),
    readNutrient(aggregate.nutrients.sodium, saltFromSodium, at),
  ]
}

/**
 * The most trusted of `values` (§3), and among equally trusted ones the first.
 * Order alone would let a computed figure beat the measured one it was computed
 * from: OFF fills `energy-kcal` with `~` from a label kJ, and `salt` with `~`
 * from a label sodium, and each keeps the label's source.
 */
function mostTrusted(values: readonly (NutrientValue | undefined)[]): NutrientValue | undefined {
  const usable = values.filter((value) => value !== undefined)
  return usable.find((value) => value.source !== 'off-estimated') ?? usable[0]
}

interface Aggregate {
  nutrients: Json
  /** The per-source sets the aggregate was built from; read only for the IU check. */
  inputSets: readonly unknown[]
}

/** The aggregated nutrients if they are on a basis we can store per 100 g. */
function readAggregate(product: Json): Aggregate | undefined {
  const nutrition = product.nutrition
  if (!isObject(nutrition)) return undefined
  const set = nutrition.aggregated_set
  if (!isObject(set)) return undefined
  if (typeof set.per !== 'string' || !PER_100.has(set.per)) return undefined
  // A `prepared` aggregate describes the food after preparation (a soup made up
  // with water), which is not what the user weighs out. Whether to accept it is
  // not decided, so only the as-sold figures are read.
  if (set.preparation !== 'as_sold') return undefined
  if (!isObject(set.nutrients)) return undefined
  const inputSets = Array.isArray(nutrition.input_sets) ? (nutrition.input_sets as unknown[]) : []
  return { nutrients: set.nutrients, inputSets }
}

/** A serving weight only when OFF states it in grams; millilitres are not grams. */
function servingGrams(product: Json): number | undefined {
  if (product.serving_quantity_unit !== 'g') return undefined
  const quantity = product.serving_quantity
  const grams =
    typeof quantity === 'number'
      ? quantity
      : typeof quantity === 'string' && /^\d+(\.\d+)?$/.test(quantity)
        ? Number(quantity)
        : undefined
  return grams !== undefined && Number.isFinite(grams) && grams > 0 ? grams : undefined
}

/**
 * Whether `json` is OFF's own answer that no product has this barcode:
 * `status: "failure"` with `result.id: "product_not_found"`, which v3.6 sends
 * with HTTP 404 (#20). Only this body counts. A 404 from anything else — a proxy,
 * a moved endpoint — is a failure, and must not read as "no such product" (#21).
 */
export function isOffNotFound(json: unknown): boolean {
  return (
    isObject(json) &&
    json.status === 'failure' &&
    isObject(json.result) &&
    json.result.id === 'product_not_found'
  )
}

export interface OffProduct {
  name: string
  barcode: string
  /** Canonical units, each value with its source. Absent means no usable data. */
  per100g: NutrientMap
  /**
   * Whether the response had nutrition this module could read: an as-sold
   * aggregate per 100 g or 100 ml. When false, `per100g` is empty because of how
   * OFF stated the figures (per serving, prepared, or not at all), not because
   * OFF has none, so an absent nutrient must not be taken as "OFF had nothing".
   */
  nutritionRead: boolean
  /** Grams, only when OFF states the serving in grams. */
  servingWeight?: number
}

/**
 * Maps a v3.6 product response to the app's types, reading only `tracked` (§5).
 *
 * `barcode` is the one that was requested, and is what the product is known by.
 * OFF's own `code` is not used: OFF normalises it, so a requested 0000000000017
 * comes back as 00000017, and a scanned barcode must find its food again.
 *
 * Returns undefined for anything that is not a found product: OFF's not-found
 * response, or a shape this module does not recognise. It never throws on the
 * input's shape. A tracked nutrient OFF has no usable value for is absent from
 * `per100g` — never 0, and not marked unknown either: that is the tier walk's
 * job (§4, #171), once every tier has had its turn.
 *
 * `at` stamps each value; it defaults to now, read when the function runs.
 */
export function mapOffProduct(
  json: unknown,
  barcode: string,
  tracked: readonly NutrientKey[],
  at?: number,
): OffProduct | undefined {
  if (!isObject(json) || json.status === 'failure') return undefined
  const product = json.product
  if (!isObject(product)) return undefined

  const stamp = at ?? Date.now()

  // `product_name` comes back in the product's main language whatever `lc` asks
  // for (#20), so the German and English names are asked for by field. With
  // none, the barcode stands in rather than a name we would have to invent.
  const name =
    nonEmptyString(product.product_name_de) ??
    nonEmptyString(product.product_name_en) ??
    nonEmptyString(product.product_name) ??
    barcode

  const per100g: NutrientMap = {}
  const set = readAggregate(product)
  if (set !== undefined) {
    for (const key of tracked) {
      const value = mostTrusted(
        key === 'salt' ? saltCandidates(set, stamp) : candidates(key, OFF_IDS[key], set, stamp),
      )
      if (value !== undefined) per100g[key] = value
    }
  }

  const nutritionRead = set !== undefined
  const servingWeight = servingGrams(product)
  return servingWeight === undefined
    ? { name, barcode, per100g, nutritionRead }
    : { name, barcode, per100g, nutritionRead, servingWeight }
}
