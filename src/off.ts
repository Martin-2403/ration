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
 * handling are #171.
 */

import type { NutrientKey, NutrientMap, NutrientValue, Source } from './data/nutrients'
import { saltFromSodium, toCanonical, type IncomingUnit } from './units'

const API_BASE = 'https://world.openfoodfacts.org/api/v3.6/product/'

// Only what `mapOffProduct` reads. `nutrition` cannot be narrowed further: the
// aggregated set comes with the input sets it was built from.
const FIELDS = [
  'code',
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
 * Registry key → the OFF nutrient ids that may fill it, in order of preference.
 *
 * Ids are from OFF's nutrients taxonomy, `taxonomies/nutrients.txt` in
 * openfoodfacts/openfoodfacts-server at commit 953f42d056561aa0e645ef0e816d4ed57dc75939,
 * retrieved 2026-12-18. A key is mapped only where the OFF entry means what the
 * registry entry means (Annex XIII of Regulation 1169/2011, §5); an empty list is
 * a key deliberately left unmapped, with the reason beside it. Typed over every
 * registry key, so a new registry entry does not compile until it is decided here.
 */
const OFF_IDS: Record<NutrientKey, readonly string[]> = {
  // kcal when OFF has it; otherwise kJ, converted by `toCanonical`. OFF's plain
  // `energy` is kJ too ("unit:en: kj" in the taxonomy), and its stated unit is
  // read like any other, so it is a last resort rather than a guess.
  energy: ['energy-kcal', 'energy-kj', 'energy'],
  fat: ['fat'],
  saturates: ['saturated-fat'],
  // `carbohydrates` is the EU-style figure. `carbohydrates-total` includes fibre
  // (the US declaration) and is not what Annex XIII calls carbohydrate.
  carbohydrate: ['carbohydrates'],
  sugars: ['sugars'],
  protein: ['proteins'],
  // A stated salt wins; sodium is only a fallback, see `mapSalt`.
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
  // Unmapped. OFF's `vitamin-pp` lumps "Niacin" together with "Nicotinic acid",
  // which is one form of it, and the registry does not say whether its niacin is
  // preformed niacin or niacin equivalents. Which OFF figure matches is open.
  niacin: [],
  vitaminB6: ['vitamin-b6'],
  // Unmapped. The registry spells the key as Annex XIII does, but whether it means
  // folic acid (the added form, as EFSA's UL does, §5) or total folate is not
  // settled, and OFF splits the two: `vitamin-b9` ("Folic acid") and `folates`
  // ("total folates").
  folicAcid: [],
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
  // amount: "< 0.5 g" is not 0.5 g. How to hold a bound is not decided, so the
  // value is left out rather than stored as if it were exact.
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

/** The first of `ids` that reads as a usable value for `key`. */
function mapNutrient(
  key: NutrientKey,
  ids: readonly string[],
  nutrients: Json,
  at: number,
): NutrientValue | undefined {
  // The ids are this module's own, none a prototype property, so a plain lookup
  // is safe; an absent one reads as undefined and is skipped.
  for (const id of ids) {
    const value = readNutrient(nutrients[id], (v, unit) => toCanonical(key, v, unit), at)
    if (value !== undefined) return value
  }
  return undefined
}

/**
 * Salt as stated, or else derived from sodium (salt = 2.5 × sodium, §6). The
 * derived value keeps sodium's source: the arithmetic adds no uncertainty that
 * the source does not already carry.
 */
function mapSalt(nutrients: Json, at: number): NutrientValue | undefined {
  const stated = mapNutrient('salt', OFF_IDS.salt, nutrients, at)
  if (stated !== undefined) return stated
  return readNutrient(nutrients.sodium, saltFromSodium, at)
}

/** The aggregated nutrients if they are on a basis we can store per 100 g. */
function aggregatedNutrients(product: Json): Json | undefined {
  const nutrition = product.nutrition
  if (!isObject(nutrition)) return undefined
  const set = nutrition.aggregated_set
  if (!isObject(set)) return undefined
  if (typeof set.per !== 'string' || !PER_100.has(set.per)) return undefined
  // A `prepared` aggregate describes the food after preparation (a soup made up
  // with water), which is not what the user weighs out. Whether to accept it is
  // not decided, so only the as-sold figures are read.
  if (set.preparation !== 'as_sold') return undefined
  return isObject(set.nutrients) ? set.nutrients : undefined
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

export interface OffProduct {
  name: string
  barcode: string
  /** Canonical units, each value with its source. Absent means no usable data. */
  per100g: NutrientMap
  /** Grams, only when OFF states the serving in grams. */
  servingWeight?: number
}

/**
 * Maps a v3.6 product response to the app's types, reading only `tracked` (§5).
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
  tracked: readonly NutrientKey[],
  at?: number,
): OffProduct | undefined {
  if (!isObject(json) || json.status === 'failure') return undefined
  const product = json.product
  if (!isObject(product)) return undefined

  const barcode = nonEmptyString(product.code) ?? nonEmptyString(json.code)
  if (barcode === undefined) return undefined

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
  const nutrients = aggregatedNutrients(product)
  if (nutrients !== undefined) {
    for (const key of tracked) {
      const value =
        key === 'salt'
          ? mapSalt(nutrients, stamp)
          : mapNutrient(key, OFF_IDS[key], nutrients, stamp)
      if (value !== undefined) per100g[key] = value
    }
  }

  const servingWeight = servingGrams(product)
  return servingWeight === undefined
    ? { name, barcode, per100g }
    : { name, barcode, per100g, servingWeight }
}
