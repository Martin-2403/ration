/**
 * Normalizing incoming nutrient amounts to the registry's canonical units (§6).
 *
 * Every value that enters the app carries the unit it arrived in; this converts
 * it on the way in, so that a NutrientMap never holds mixed units. Mapping a data
 * source's own unit strings onto `IncomingUnit` is the caller's job (#170).
 *
 * A conversion that has no sourced factor is refused, not guessed: the result is
 * `undefined`, and the caller records the nutrient as unknown (§3). A plausible
 * wrong number is the failure this app cannot afford, and a refused one is at
 * least visible.
 *
 * Nothing is rounded here. Display rounds, per the registry's `decimals`.
 */

import { NUTRIENTS, type CanonicalUnit, type NutrientKey } from './data/nutrients'

/** The units an amount may arrive in. µ is U+00B5, as in the registry. */
export type IncomingUnit = 'kcal' | 'kJ' | 'g' | 'mg' | 'µg' | 'IU'

/**
 * The form an IU figure for vitamin A or E is stated in. IU measures biological
 * activity, and the same IU is a different mass depending on the form, so no
 * single factor is safe for either vitamin (#18).
 */
export type VitaminAForm = 'retinol' | 'beta-carotene-dietary' | 'beta-carotene-supplement'
export type VitaminEForm = 'rrr-alpha-tocopherol' | 'all-rac-alpha-tocopherol'
export type NutrientForm = VitaminAForm | VitaminEForm

// kJ → kcal is ÷ 4.184 (§6).
const KJ_PER_KCAL = 4.184

// salt = 2.5 × sodium (§6).
const SALT_PER_SODIUM = 2.5

const MICROGRAMS_PER: Record<'g' | 'mg' | 'µg', number> = { g: 1_000_000, mg: 1_000, µg: 1 }

type MassUnit = keyof typeof MICROGRAMS_PER

function isMass(unit: IncomingUnit | CanonicalUnit): unit is MassUnit {
  return unit === 'g' || unit === 'mg' || unit === 'µg'
}

/**
 * Canonical units per IU, for each nutrient and form with a sourced factor. The
 * factor is in the nutrient's canonical unit: µg for vitamins A and D (µg RAE
 * for A), mg α-tocopherol for vitamin E, which is what the IOM factors give.
 * Anything absent here is refused.
 */
const IU_FACTORS: Partial<Record<NutrientKey, Partial<Record<NutrientForm | 'none', number>>>> = {
  // 1 µg = 40 IU (§6). Vitamin D needs no form.
  vitaminD: { none: 1 / 40 },

  vitaminA: {
    // 1 µg retinol = 3.33 IU, i.e. 1 IU = 0.3 µg. IOM, Dietary Reference Intakes
    // for Vitamin A, Vitamin K, … (2001), DOI 10.17226/10026, ch. 4, Table 4-3
    // note; retrieved 2026-11-06 (#18).
    retinol: 0.3,
    // For dietary β-carotene, "IU is divided by 20" to give µg RAE. Same source
    // and note; retrieved 2026-11-06 (#18).
    'beta-carotene-dietary': 1 / 20,
    // Supplement β-carotene is deliberately absent: the source quotes no IU
    // factor for it, and the ÷ 10 that its RAE ratio implies is arithmetic, not
    // a statement of the source.
  },

  vitaminE: {
    // RRR-α-tocopherol (labelled d-α): 0.67 mg per IU. IOM, Dietary Reference
    // Intakes for Vitamin C, Vitamin E, Selenium, and Carotenoids (2000), DOI
    // 10.17226/9810, ch. 6, "Vitamin E Supplements" and Table 6-1; retrieved
    // 2026-11-06 (#18).
    'rrr-alpha-tocopherol': 0.67,
    // all-rac-α-tocopherol (labelled dl-α): 0.45 mg per IU. Same source.
    'all-rac-alpha-tocopherol': 0.45,
  },
}

/**
 * How many canonical units one `unit` is, for this nutrient — or undefined when
 * there is no sourced way to get from one to the other.
 */
function canonicalPer(
  key: NutrientKey,
  unit: IncomingUnit,
  form: NutrientForm | undefined,
): number | undefined {
  if (unit === 'IU') return IU_FACTORS[key]?.[form ?? 'none']

  // Outside IU a form has no meaning we have a factor for. With a mass unit it
  // is worse than meaningless: µg of β-carotene is not µg RAE, so accepting the
  // number unchanged would be wrong, and converting it was not decided (#18).
  if (form !== undefined) return undefined

  const canonical = NUTRIENTS[key].unit
  if (canonical === 'kcal') {
    if (unit === 'kcal') return 1
    if (unit === 'kJ') return 1 / KJ_PER_KCAL
    return undefined
  }
  if (isMass(unit)) return MICROGRAMS_PER[unit] / MICROGRAMS_PER[canonical]
  return undefined
}

// Zero is a valid amount (CLAUDE.md); negative, NaN and infinite ones are not.
function isAmount(value: number): boolean {
  return Number.isFinite(value) && value >= 0
}

/**
 * The checks a result needs on the way out. A finite input can still overflow
 * (1e303 g is 1e309 µg), and Infinity is no more an amount than NaN is. `+ 0`
 * turns -0 into 0: -0 passes `>= 0`, JSON.parse('-0') yields it, and
 * Intl.NumberFormat would render it as "-0".
 */
function asAmount(result: number): number | undefined {
  const normalised = result + 0
  return Number.isFinite(normalised) ? normalised : undefined
}

/**
 * Converts `value`, stated in `unit`, to the canonical unit of `key` (§6).
 *
 * `form` is required for vitamins A and E in IU and rejected everywhere else.
 * Returns undefined — never 0 — when the conversion is refused: the unit does not
 * fit the nutrient, there is no sourced factor, or the value or the result is
 * not a non-negative finite number.
 */
export function toCanonical(
  key: NutrientKey,
  value: number,
  unit: IncomingUnit,
  form?: NutrientForm,
): number | undefined {
  if (!isAmount(value)) return undefined
  const factor = canonicalPer(key, unit, form)
  return factor === undefined ? undefined : asAmount(value * factor)
}

/**
 * The inverse of `toCanonical`: states a canonical `value` of `key` in `unit`.
 * It uses the same factors, so it refuses exactly what `toCanonical` refuses.
 */
export function fromCanonical(
  key: NutrientKey,
  value: number,
  unit: IncomingUnit,
  form?: NutrientForm,
): number | undefined {
  if (!isAmount(value)) return undefined
  const factor = canonicalPer(key, unit, form)
  return factor === undefined ? undefined : asAmount(value / factor)
}

/**
 * Salt in grams, the registry's canonical unit for it, from a sodium amount.
 * Sodium is not a registry nutrient; it arrives only to become salt. Whether a
 * stated salt value wins over a derived one is the caller's decision (#170).
 */
export function saltFromSodium(value: number, unit: IncomingUnit): number | undefined {
  // Salt's canonical unit is grams, so this is the sodium mass in grams.
  const sodiumGrams = toCanonical('salt', value, unit)
  return sodiumGrams === undefined ? undefined : asAmount(sodiumGrams * SALT_PER_SODIUM)
}

/** The inverse of `saltFromSodium`: the sodium in `salt` grams, stated in `unit`. */
export function sodiumFromSalt(salt: number, unit: IncomingUnit): number | undefined {
  if (!isAmount(salt)) return undefined
  return fromCanonical('salt', salt / SALT_PER_SODIUM, unit)
}
