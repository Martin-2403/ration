import { describe, expect, it } from 'vitest'

import { NUTRIENTS, type CanonicalUnit, type NutrientKey } from '../data/nutrients'
import {
  fromCanonical,
  saltFromSodium,
  sodiumFromSalt,
  toCanonical,
  type IncomingUnit,
  type NutrientForm,
} from '../units'

// Every expected value below is worked by hand in the case's comment or name,
// so a reader can check the arithmetic without running anything. Comparisons
// use toBeCloseTo because factors like ÷ 4.184 are not exact in binary.

describe('toCanonical: energy', () => {
  it.each<[number, IncomingUnit, number]>([
    [100, 'kcal', 100], // already canonical
    [418.4, 'kJ', 100], // 418.4 ÷ 4.184 = 100
    [4.184, 'kJ', 1], // 4.184 ÷ 4.184 = 1
    [2092, 'kJ', 500], // 2092 ÷ 4.184 = 500
  ])('%s %s is %s kcal', (value, unit, expected) => {
    expect(toCanonical('energy', value, unit)).toBeCloseTo(expected, 9)
  })
})

describe('toCanonical: mass', () => {
  // How many of the canonical unit one incoming unit is. 1 g = 1000 mg and
  // 1 mg = 1000 µg, so each step across the table is a factor of 1000.
  const ONE_OF: Record<Exclude<CanonicalUnit, 'kcal'>, Record<'g' | 'mg' | 'µg', number>> = {
    g: { g: 1, mg: 0.001, µg: 0.000001 },
    mg: { g: 1000, mg: 1, µg: 0.001 },
    µg: { g: 1000000, mg: 1000, µg: 1 },
  }

  const massNutrients = (Object.keys(NUTRIENTS) as NutrientKey[]).filter(
    (key) => NUTRIENTS[key].unit !== 'kcal',
  )

  it('covers every registry nutrient except energy', () => {
    expect(massNutrients).toHaveLength(Object.keys(NUTRIENTS).length - 1)
  })

  it.each(
    massNutrients.flatMap((key) =>
      (['g', 'mg', 'µg'] as const).map((unit) => [key, unit] as const),
    ),
  )('%s: 1 %s converts to its canonical unit', (key, unit) => {
    const canonical = NUTRIENTS[key].unit as Exclude<CanonicalUnit, 'kcal'>
    expect(toCanonical(key, 1, unit)).toBeCloseTo(ONE_OF[canonical][unit], 12)
  })

  it.each<[NutrientKey, number, IncomingUnit, number]>([
    ['protein', 12.5, 'g', 12.5], // canonical g, unchanged
    ['salt', 1500, 'mg', 1.5], // 1500 mg = 1.5 g
    ['fat', 250000, 'µg', 0.25], // 250 000 µg = 250 mg = 0.25 g
    ['calcium', 0.8, 'g', 800], // 0.8 g = 800 mg
    ['iron', 14000, 'µg', 14], // 14 000 µg = 14 mg
    ['vitaminD', 0.025, 'mg', 25], // 0.025 mg = 25 µg
    ['iodine', 0.00015, 'g', 150], // 0.00015 g = 0.15 mg = 150 µg
    ['vitaminA', 800, 'µg', 800], // µg RAE is canonical, unchanged
    ['vitaminE', 12, 'mg', 12], // mg is canonical, unchanged
  ])('%s: %s %s is %s canonical', (key, value, unit, expected) => {
    expect(toCanonical(key, value, unit)).toBeCloseTo(expected, 9)
  })
})

describe('toCanonical: IU', () => {
  it.each<[NutrientKey, number, NutrientForm | undefined, number]>([
    // Vitamin D: 1 µg = 40 IU (§6).
    ['vitaminD', 40, undefined, 1], // 40 ÷ 40 = 1 µg
    ['vitaminD', 1000, undefined, 25], // 1000 ÷ 40 = 25 µg
    ['vitaminD', 400, undefined, 10], // 400 ÷ 40 = 10 µg
    // Vitamin A, retinol: 1 IU = 0.3 µg RAE (IOM 2001).
    ['vitaminA', 1000, 'retinol', 300], // 1000 × 0.3 = 300 µg
    ['vitaminA', 10, 'retinol', 3], // 10 × 0.3 = 3 µg
    // Vitamin A, dietary β-carotene: µg RAE = IU ÷ 20 (IOM 2001).
    ['vitaminA', 1000, 'beta-carotene-dietary', 50], // 1000 ÷ 20 = 50 µg
    ['vitaminA', 20, 'beta-carotene-dietary', 1], // 20 ÷ 20 = 1 µg
    // Vitamin E, RRR-α-tocopherol: 1 IU = 0.67 mg (IOM 2000).
    ['vitaminE', 100, 'rrr-alpha-tocopherol', 67], // 100 × 0.67 = 67 mg
    ['vitaminE', 400, 'rrr-alpha-tocopherol', 268], // 400 × 0.67 = 268 mg
    // Vitamin E, all-rac-α-tocopherol: 1 IU = 0.45 mg (IOM 2000).
    ['vitaminE', 100, 'all-rac-alpha-tocopherol', 45], // 100 × 0.45 = 45 mg
    ['vitaminE', 400, 'all-rac-alpha-tocopherol', 180], // 400 × 0.45 = 180 mg
  ])('%s: %s IU (%s) is %s canonical', (key, value, form, expected) => {
    expect(toCanonical(key, value, 'IU', form)).toBeCloseTo(expected, 9)
  })
})

describe('toCanonical: zero is a value', () => {
  it.each<[NutrientKey, IncomingUnit, NutrientForm | undefined]>([
    ['energy', 'kcal', undefined],
    ['energy', 'kJ', undefined],
    ['protein', 'g', undefined],
    ['calcium', 'g', undefined],
    ['vitaminD', 'mg', undefined],
    ['vitaminD', 'IU', undefined],
    ['vitaminA', 'IU', 'retinol'],
    ['vitaminA', 'IU', 'beta-carotene-dietary'],
    ['vitaminE', 'IU', 'rrr-alpha-tocopherol'],
    ['vitaminE', 'IU', 'all-rac-alpha-tocopherol'],
  ])('%s: 0 %s (%s) is 0, not a refusal', (key, unit, form) => {
    expect(toCanonical(key, 0, unit, form)).toBe(0)
  })
})

describe('toCanonical: refusals', () => {
  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a negative amount', -1],
    ['a small negative amount', -0.001],
  ])('refuses %s', (_label, value) => {
    expect(toCanonical('protein', value, 'g')).toBeUndefined()
    expect(toCanonical('energy', value, 'kJ')).toBeUndefined()
    expect(toCanonical('vitaminD', value, 'IU')).toBeUndefined()
    expect(toCanonical('vitaminE', value, 'IU', 'rrr-alpha-tocopherol')).toBeUndefined()
  })

  it.each<[string, NutrientKey, IncomingUnit, NutrientForm | undefined]>([
    // Energy is not a mass, and a mass is not energy.
    ['energy given in grams', 'energy', 'g', undefined],
    ['energy given in milligrams', 'energy', 'mg', undefined],
    ['energy given in micrograms', 'energy', 'µg', undefined],
    ['energy given in IU', 'energy', 'IU', undefined],
    ['protein given in kcal', 'protein', 'kcal', undefined],
    ['salt given in kJ', 'salt', 'kJ', undefined],
    ['calcium given in kcal', 'calcium', 'kcal', undefined],
    ['vitamin D given in kJ', 'vitaminD', 'kJ', undefined],

    // IU only means something for a nutrient with a sourced factor.
    ['protein given in IU', 'protein', 'IU', undefined],
    ['calcium given in IU', 'calcium', 'IU', undefined],
    ['vitamin K given in IU', 'vitaminK', 'IU', undefined],
    ['vitamin C given in IU', 'vitaminC', 'IU', undefined],

    // A and E in IU need the form: no source gives a factor without one (#18).
    ['vitamin A in IU with no form', 'vitaminA', 'IU', undefined],
    ['vitamin E in IU with no form', 'vitaminE', 'IU', undefined],
    // No quoted factor for supplement β-carotene in IU; ÷10 would be arithmetic.
    ['vitamin A in IU as supplement β-carotene', 'vitaminA', 'IU', 'beta-carotene-supplement'],

    // A form that does not describe the nutrient.
    ['vitamin A in IU with a vitamin E form', 'vitaminA', 'IU', 'rrr-alpha-tocopherol'],
    ['vitamin E in IU with a vitamin A form', 'vitaminE', 'IU', 'retinol'],
    ['vitamin D in IU with a form', 'vitaminD', 'IU', 'retinol'],
    ['calcium in mg with a form', 'calcium', 'mg', 'retinol'],
    ['energy in kcal with a form', 'energy', 'kcal', 'retinol'],

    // A form with a mass unit is ambiguous — µg of β-carotene is not µg RAE —
    // and the mass-to-RAE factors were not part of #18's decision.
    ['vitamin A in µg with a form', 'vitaminA', 'µg', 'beta-carotene-dietary'],
    ['vitamin A in µg as retinol', 'vitaminA', 'µg', 'retinol'],
    ['vitamin E in mg with a form', 'vitaminE', 'mg', 'all-rac-alpha-tocopherol'],
  ])('refuses %s', (_label, key, unit, form) => {
    expect(toCanonical(key, 1, unit, form)).toBeUndefined()
  })

  // A finite input can overflow: the largest double is about 1.8e308.
  it.each<[string, NutrientKey, number, IncomingUnit]>([
    ['1e303 g of iodine, which is 1e309 µg', 'iodine', 1e303, 'g'],
    ['1e306 g of calcium, which is 1e309 mg', 'calcium', 1e306, 'g'],
  ])('refuses %s', (_label, key, value, unit) => {
    expect(toCanonical(key, value, unit)).toBeUndefined()
  })
})

describe('fromCanonical', () => {
  it.each<[NutrientKey, number, IncomingUnit, NutrientForm | undefined, number]>([
    ['energy', 100, 'kJ', undefined, 418.4], // 100 × 4.184 = 418.4 kJ
    ['energy', 100, 'kcal', undefined, 100], // already canonical
    ['vitaminD', 10, 'IU', undefined, 400], // 10 × 40 = 400 IU
    ['vitaminD', 25, 'IU', undefined, 1000], // 25 × 40 = 1000 IU
    ['calcium', 800, 'g', undefined, 0.8], // 800 mg = 0.8 g
    ['vitaminD', 25, 'mg', undefined, 0.025], // 25 µg = 0.025 mg
    ['vitaminA', 300, 'IU', 'retinol', 1000], // 300 ÷ 0.3 = 1000 IU
    ['vitaminE', 180, 'IU', 'all-rac-alpha-tocopherol', 400], // 180 ÷ 0.45 = 400 IU
  ])('%s: %s canonical is %s %s (%s)', (key, value, unit, form, expected) => {
    expect(fromCanonical(key, value, unit, form)).toBeCloseTo(expected, 9)
  })

  it.each<[string, NutrientKey, number, IncomingUnit, NutrientForm | undefined]>([
    ['NaN', 'energy', Number.NaN, 'kJ', undefined],
    ['a negative amount', 'energy', -1, 'kJ', undefined],
    ['energy into grams', 'energy', 100, 'g', undefined],
    ['protein into kcal', 'protein', 10, 'kcal', undefined],
    ['vitamin A into IU with no form', 'vitaminA', 300, 'IU', undefined],
    [
      'vitamin A into IU as supplement β-carotene',
      'vitaminA',
      300,
      'IU',
      'beta-carotene-supplement',
    ],
    ['vitamin E into IU with no form', 'vitaminE', 10, 'IU', undefined],
  ])('refuses %s', (_label, key, value, unit, form) => {
    expect(fromCanonical(key, value, unit, form)).toBeUndefined()
  })

  // A finite input can overflow: the largest double is about 1.8e308.
  it.each<[string, NutrientKey, number, IncomingUnit]>([
    ['1e306 mg of calcium as µg, which is 1e309', 'calcium', 1e306, 'µg'],
    ['1e308 kcal as kJ, which is 4.184e308', 'energy', 1e308, 'kJ'],
    ['1e307 µg of vitamin D as IU, which is 4e308', 'vitaminD', 1e307, 'IU'],
  ])('refuses %s', (_label, key, value, unit) => {
    expect(fromCanonical(key, value, unit)).toBeUndefined()
  })

  it('keeps zero', () => {
    expect(fromCanonical('energy', 0, 'kJ')).toBe(0)
  })
})

// -0 passes a `>= 0` check and JSON.parse('-0') produces it, but it formats as
// "-0". toBe compares with Object.is, so it tells -0 from 0.
describe('negative zero comes back as zero', () => {
  it.each<[NutrientKey, IncomingUnit, NutrientForm | undefined]>([
    ['protein', 'g', undefined],
    ['calcium', 'g', undefined],
    ['energy', 'kJ', undefined],
    ['vitaminD', 'IU', undefined],
    ['vitaminA', 'IU', 'retinol'],
  ])('%s in %s (%s)', (key, unit, form) => {
    expect(toCanonical(key, -0, unit, form)).toBe(0)
    expect(fromCanonical(key, -0, unit, form)).toBe(0)
  })

  it.each<IncomingUnit>(['g', 'mg', 'µg'])('salt and sodium in %s', (unit) => {
    expect(saltFromSodium(-0, unit)).toBe(0)
    expect(sodiumFromSalt(-0, unit)).toBe(0)
  })
})

describe('round trips', () => {
  it.each<[NutrientKey, number, IncomingUnit, NutrientForm | undefined]>([
    ['energy', 2092, 'kJ', undefined],
    ['energy', 1, 'kJ', undefined],
    ['vitaminD', 1000, 'IU', undefined],
    ['vitaminD', 0.4, 'mg', undefined],
    ['calcium', 1.2, 'g', undefined],
    ['iodine', 150000, 'µg', undefined],
    ['salt', 0.3, 'g', undefined],
    ['vitaminA', 3333, 'IU', 'retinol'],
    ['vitaminA', 5000, 'IU', 'beta-carotene-dietary'],
    ['vitaminE', 30, 'IU', 'rrr-alpha-tocopherol'],
    ['vitaminE', 30, 'IU', 'all-rac-alpha-tocopherol'],
  ])('%s: %s %s (%s) survives there and back', (key, value, unit, form) => {
    const canonical = toCanonical(key, value, unit, form)
    expect(canonical).toBeDefined()
    expect(fromCanonical(key, canonical!, unit, form)).toBeCloseTo(value, 9)
  })
})

describe('salt and sodium', () => {
  // salt = 2.5 × sodium (§6). Sodium is not a registry nutrient; it only
  // arrives to be turned into salt.
  it.each<[number, IncomingUnit, number]>([
    [0.4, 'g', 1], // 0.4 × 2.5 = 1 g salt
    [400, 'mg', 1], // 400 mg = 0.4 g; × 2.5 = 1 g salt
    [2, 'g', 5], // 2 × 2.5 = 5 g salt
    [0, 'g', 0], // zero is a value
  ])('%s %s sodium is %s g salt', (value, unit, expected) => {
    expect(saltFromSodium(value, unit)).toBeCloseTo(expected, 9)
  })

  it.each<[number, IncomingUnit, number]>([
    [1, 'g', 0.4], // 1 ÷ 2.5 = 0.4 g sodium
    [1, 'mg', 400], // 1 ÷ 2.5 = 0.4 g = 400 mg sodium
    [5, 'g', 2], // 5 ÷ 2.5 = 2 g sodium
    [0, 'g', 0], // zero is a value
  ])('%s g salt is %s %s sodium', (salt, unit, expected) => {
    expect(sodiumFromSalt(salt, unit)).toBeCloseTo(expected, 9)
  })

  it.each([0.4, 1, 2.3])('%s g sodium survives salt and back', (sodium) => {
    const salt = saltFromSodium(sodium, 'g')
    expect(salt).toBeDefined()
    expect(sodiumFromSalt(salt!, 'g')).toBeCloseTo(sodium, 9)
  })

  it.each<[string, number, IncomingUnit]>([
    ['sodium in kcal', 1, 'kcal'],
    ['sodium in kJ', 1, 'kJ'],
    ['sodium in IU', 1, 'IU'],
    ['NaN', Number.NaN, 'g'],
    ['a negative amount', -1, 'g'],
    ['Infinity', Number.POSITIVE_INFINITY, 'mg'],
    ['1e308 g, which is 2.5e308 g salt', 1e308, 'g'],
  ])('saltFromSodium refuses %s', (_label, value, unit) => {
    expect(saltFromSodium(value, unit)).toBeUndefined()
  })

  it.each<[string, number, IncomingUnit]>([
    ['sodium into kcal', 1, 'kcal'],
    ['sodium into IU', 1, 'IU'],
    ['NaN', Number.NaN, 'g'],
    ['a negative amount', -1, 'g'],
    ['1e308 g salt into µg, which is 4e313', 1e308, 'µg'],
  ])('sodiumFromSalt refuses %s', (_label, value, unit) => {
    expect(sodiumFromSalt(value, unit)).toBeUndefined()
  })
})
