import { afterEach, describe, expect, it, vi } from 'vitest'

import { NUTRIENTS, type NutrientKey, type Source } from '../data/nutrients'
import { mapOffProduct, offProductUrl } from '../off'
import almondDrink from './fixtures/off/almond-drink-5411188112709.json'
import cocaCola from './fixtures/off/coca-cola-5449000000996.json'
import notFound from './fixtures/off/not-found-0000000000017.json'
import nutella from './fixtures/off/nutella-3017620422003.json'
import redBull from './fixtures/off/red-bull-90162602.json'

// The fixtures are real v3.6 responses, trimmed to the fields the mapper reads
// (see fixtures/off/README.md). Expected values are worked by hand from the
// fixture: the aggregated set states every mass in grams, so a mg nutrient is
// × 1 000 and a µg one × 1 000 000.

const ALL = Object.keys(NUTRIENTS) as NutrientKey[]
const AT = 1_766_000_000_000

interface Editable {
  code?: unknown
  status?: unknown
  product: Record<string, unknown> & {
    nutrition: {
      aggregated_set: {
        per: string
        preparation: string
        nutrients: Record<string, Record<string, unknown>>
      }
    }
  }
}

/** A copy of `fixture` with `change` applied, for cases no recorded product shows. */
function edited(fixture: unknown, change: (copy: Editable) => void): unknown {
  const copy = structuredClone(fixture) as Editable
  change(copy)
  return copy
}

const nutrientsOf = (copy: Editable) => copy.product.nutrition.aggregated_set.nutrients

/** Nutella with one aggregated entry replaced. */
const nutellaWith = (id: string, entry: Record<string, unknown>) =>
  edited(nutella, (copy) => {
    nutrientsOf(copy)[id] = entry
  })

const map = (json: unknown, tracked: readonly NutrientKey[] = ALL) =>
  mapOffProduct(json, tracked, AT)?.per100g

describe('offProductUrl', () => {
  it('pins v3.6 and asks only for the fields the mapper reads', () => {
    expect(offProductUrl('3017620422003')).toBe(
      'https://world.openfoodfacts.org/api/v3.6/product/3017620422003' +
        '?fields=code,product_name,product_name_de,product_name_en,' +
        'serving_quantity,serving_quantity_unit,nutrition',
    )
  })

  it('cannot be steered off the product path by the barcode', () => {
    expect(offProductUrl('1/../x?y')).toBe(
      'https://world.openfoodfacts.org/api/v3.6/product/1%2F..%2Fx%3Fy' +
        '?fields=code,product_name,product_name_de,product_name_en,' +
        'serving_quantity,serving_quantity_unit,nutrition',
    )
  })
})

describe('mapOffProduct: a recorded product', () => {
  // Almond drink: packaging values for the declaration and several micros,
  // estimates (`estimate`, `~`) for the rest.
  const almond = mapOffProduct(almondDrink, ALL, AT)

  it('carries the identity and the serving weight in grams', () => {
    expect(almond?.barcode).toBe('5411188112709')
    expect(almond?.name).toBe('Geröstete Mandel Ohne Zucker')
    expect(almond?.servingWeight).toBe(100)
  })

  it.each<[NutrientKey, number, Source]>([
    ['energy', 15, 'off-packaging'], // energy-kcal 15
    ['fat', 1.1, 'off-packaging'],
    ['saturates', 0.1, 'off-packaging'],
    ['carbohydrate', 0, 'off-packaging'], // a label zero is a real zero
    ['sugars', 0, 'off-packaging'],
    ['protein', 0.5, 'off-packaging'],
    ['salt', 0.15, 'off-packaging'],
    ['vitaminA', 0.007128, 'off-estimated'], // 7.128e-9 g × 1e6
    ['vitaminD', 0.75, 'off-packaging'], // 7.5e-7 g × 1e6
    ['vitaminE', 1.8, 'off-packaging'], // 0.0018 g × 1e3
    ['thiamin', 0.004104, 'off-estimated'], // 4.104e-6 g × 1e3
    ['riboflavin', 0.2, 'off-packaging'], // 0.0002 g × 1e3
    ['vitaminB6', 0.002592, 'off-estimated'], // 2.592e-6 g × 1e3
    ['vitaminB12', 0.38, 'off-packaging'], // 3.8e-7 g × 1e6
    ['pantothenicAcid', 0.006696, 'off-estimated'], // 6.696e-6 g × 1e3
    ['potassium', 15.078969, 'off-estimated'], // 0.015078969 g × 1e3
    ['chloride', 88.05, 'off-estimated'], // 0.08805 g × 1e3
    ['calcium', 120, 'off-packaging'], // 0.12 g × 1e3
    ['phosphorus', 10.3896, 'off-estimated'],
    ['magnesium', 7.360647, 'off-estimated'],
    ['iron', 0.099207, 'off-estimated'], // 9.9207e-5 g × 1e3
    ['zinc', 0.0745503, 'off-estimated'],
    ['copper', 0.0383181, 'off-estimated'],
    ['manganese', 0.040519146, 'off-estimated'],
    ['iodine', 22.5, 'off-packaging'], // 2.25e-5 g × 1e6
  ])('%s is %s with source %s', (key, value, source) => {
    const mapped = almond?.per100g[key]
    expect(mapped?.value).toBeCloseTo(value, 9)
    expect(mapped?.source).toBe(source)
    expect(mapped?.at).toBe(AT)
  })

  it('leaves out what it cannot fill, rather than writing 0 or unknown', () => {
    // vitamin-c is an estimated 0; phylloquinone is only part of vitamin K;
    // vitamin-pp (niacin) is unmapped; the rest are not in the response.
    expect(Object.keys(almond?.per100g ?? {}).sort()).toEqual(
      [
        'energy',
        'fat',
        'saturates',
        'carbohydrate',
        'sugars',
        'protein',
        'salt',
        'vitaminA',
        'vitaminD',
        'vitaminE',
        'thiamin',
        'riboflavin',
        'vitaminB6',
        'vitaminB12',
        'pantothenicAcid',
        'potassium',
        'chloride',
        'calcium',
        'phosphorus',
        'magnesium',
        'iron',
        'zinc',
        'copper',
        'manganese',
        'iodine',
      ].sort(),
    )
  })

  it('reads manufacturer values as off-manufacturer', () => {
    const per100g = map(nutella)
    expect(per100g?.energy).toEqual({ value: 539, source: 'off-manufacturer', at: AT })
    expect(per100g?.fat).toEqual({ value: 30.9, source: 'off-manufacturer', at: AT })
    expect(per100g?.salt).toEqual({ value: 0.107, source: 'off-manufacturer', at: AT })
  })

  it.each<[string, NutrientKey]>([
    ['vitamin-b9 / folates (folic acid is unmapped)', 'folicAcid'],
    ['vitamin-pp (niacin is unmapped)', 'niacin'],
    ['phylloquinone without vitamin-k', 'vitaminK'],
  ])('does not fill from %s', (_, key) => {
    expect(map(nutella)).not.toHaveProperty(key)
  })
})

describe('mapOffProduct: provenance', () => {
  it.each<[string, Record<string, unknown>, Source]>([
    ['manufacturer', { source: 'manufacturer', value: 6.3, unit: 'g' }, 'off-manufacturer'],
    ['packaging', { source: 'packaging', value: 6.3, unit: 'g' }, 'off-packaging'],
    ['estimate', { source: 'estimate', value: 6.3, unit: 'g' }, 'off-estimated'],
    ['usda', { source: 'usda', value: 6.3, unit: 'g' }, 'off-estimated'],
    [
      'packaging with ~ (computed, not read off the label)',
      { source: 'packaging', modifier: '~', value: 6.3, unit: 'g' },
      'off-estimated',
    ],
    [
      'manufacturer with ~',
      { source: 'manufacturer', modifier: '~', value: 6.3, unit: 'g' },
      'off-estimated',
    ],
  ])('%s', (_, entry, source) => {
    expect(map(nutellaWith('proteins', entry))?.protein).toEqual({ value: 6.3, source, at: AT })
  })

  it.each<[string, Record<string, unknown>]>([
    ['an unknown source', { source: 'other', value: 6.3, unit: 'g' }],
    ['no source', { value: 6.3, unit: 'g' }],
    ['a non-string source', { source: 1, value: 6.3, unit: 'g' }],
    ['no source but ~', { modifier: '~', value: 6.3, unit: 'g' }],
    ['a < bound', { source: 'packaging', modifier: '<', value: 0.5, unit: 'g' }],
    ['a >= bound', { source: 'packaging', modifier: '>=', value: 0.5, unit: 'g' }],
  ])('leaves out a value with %s', (_, entry) => {
    expect(map(nutellaWith('proteins', entry))).not.toHaveProperty('protein')
  })
})

describe('mapOffProduct: zeros', () => {
  it.each<[string, Record<string, unknown>]>([
    ['estimate', { source: 'estimate', modifier: '~', value: 0, unit: 'g' }],
    ['usda', { source: 'usda', value: 0, unit: 'g' }],
    ['packaging with ~', { source: 'packaging', modifier: '~', value: 0, unit: 'g' }],
  ])('an estimated zero (%s) is no data', (_, entry) => {
    expect(map(nutellaWith('vitamin-c', entry))).not.toHaveProperty('vitaminC')
  })

  it.each<[string, Source]>([
    ['packaging', 'off-packaging'],
    ['manufacturer', 'off-manufacturer'],
  ])('a %s zero is a real zero', (source, expected) => {
    const json = nutellaWith('vitamin-c', { source, value: 0, unit: 'g' })
    expect(map(json)?.vitaminC).toEqual({ value: 0, source: expected, at: AT })
  })

  it('keeps the recorded label zeros of a drink', () => {
    const per100g = map(cocaCola)
    expect(per100g?.fat).toEqual({ value: 0, source: 'off-packaging', at: AT })
    expect(per100g?.salt).toEqual({ value: 0, source: 'off-packaging', at: AT })
  })
})

describe('mapOffProduct: tracked set', () => {
  it('reads only the tracked nutrients', () => {
    const per100g = map(nutella, ['protein', 'calcium'])
    expect(Object.keys(per100g ?? {}).sort()).toEqual(['calcium', 'protein'])
    expect(per100g?.protein).toEqual({ value: 6.3, source: 'off-manufacturer', at: AT })
    expect(per100g?.calcium?.value).toBeCloseTo(134.586992, 9) // 0.134586992 g × 1e3
  })

  it('returns an empty map, not zeros, when nothing is tracked', () => {
    expect(map(nutella, [])).toEqual({})
  })

  it('leaves a tracked nutrient OFF does not have absent', () => {
    expect(map(cocaCola, ['protein', 'vitaminC', 'iron'])).toEqual({
      protein: { value: 0, source: 'off-packaging', at: AT },
    })
  })
})

describe('mapOffProduct: units', () => {
  it.each<[string, Record<string, unknown>, number]>([
    ['g', { source: 'packaging', value: 7.5e-7, unit: 'g' }, 0.75],
    ['mg', { source: 'packaging', value: 0.00075, unit: 'mg' }, 0.75],
    ['µg (U+00B5)', { source: 'packaging', value: 0.75, unit: '\u00b5g' }, 0.75],
    ['μg (U+03BC)', { source: 'packaging', value: 0.75, unit: '\u03bcg' }, 0.75],
    ['mcg', { source: 'packaging', value: 0.75, unit: 'mcg' }, 0.75],
    ['IU (1 µg = 40 IU)', { source: 'packaging', value: 30, unit: 'IU' }, 0.75],
    ['iu', { source: 'packaging', value: 30, unit: 'iu' }, 0.75],
  ])('vitamin D in %s', (_, entry, expected) => {
    const mapped = map(nutellaWith('vitamin-d', entry))?.vitaminD
    expect(mapped?.value).toBeCloseTo(expected, 12)
    expect(mapped?.source).toBe('off-packaging')
  })

  it.each<[string, string, Record<string, unknown>, NutrientKey]>([
    ['% DV', 'vitamin-c', { source: 'packaging', value: 10, unit: '% DV' }, 'vitaminC'],
    ['an empty unit', 'vitamin-c', { source: 'packaging', value: 10, unit: '' }, 'vitaminC'],
    ['no unit', 'vitamin-c', { source: 'packaging', value: 10 }, 'vitaminC'],
    [
      'a prototype key',
      'vitamin-c',
      { source: 'packaging', value: 10, unit: 'constructor' },
      'vitaminC',
    ],
    ['kcal for a mass', 'vitamin-c', { source: 'packaging', value: 10, unit: 'kcal' }, 'vitaminC'],
    // No form in the response, and vitamin A's IU factor depends on it (#18).
    ['IU for vitamin A', 'vitamin-a', { source: 'packaging', value: 100, unit: 'IU' }, 'vitaminA'],
    ['IU for vitamin E', 'vitamin-e', { source: 'packaging', value: 10, unit: 'IU' }, 'vitaminE'],
  ])('leaves out a value in %s', (_, id, entry, key) => {
    expect(map(nutellaWith(id, entry))).not.toHaveProperty(key)
  })

  it.each<[string, unknown]>([
    ['a string', '0.5'],
    ['a negative number', -1],
    ['NaN', Number.NaN],
    ['null', null],
  ])('leaves out a value that is %s', (_, value) => {
    expect(
      map(nutellaWith('proteins', { source: 'packaging', value, unit: 'g' })),
    ).not.toHaveProperty('protein')
  })
})

describe('mapOffProduct: energy', () => {
  it('takes kcal when present', () => {
    expect(map(cocaCola)?.energy).toEqual({ value: 44, source: 'off-packaging', at: AT })
  })

  it('converts kJ when kcal is absent', () => {
    const json = edited(cocaCola, (copy) => {
      delete nutrientsOf(copy)['energy-kcal']
    })
    // energy-kj 185 kJ ÷ 4.184 = 44.2161…
    expect(map(json)?.energy?.value).toBeCloseTo(185 / 4.184, 9)
    expect(map(json)?.energy?.source).toBe('off-packaging')
  })

  it("keeps the kJ figure's own provenance", () => {
    // The almond drink's energy-kj is packaging with ~: 51.6 ÷ 4.184 = 12.3327…
    const json = edited(almondDrink, (copy) => {
      delete nutrientsOf(copy)['energy-kcal']
    })
    expect(map(json)?.energy?.value).toBeCloseTo(51.6 / 4.184, 9)
    expect(map(json)?.energy?.source).toBe('off-estimated')
  })

  it('falls back to plain energy, read in its stated unit', () => {
    const json = edited(cocaCola, (copy) => {
      delete nutrientsOf(copy)['energy-kcal']
      delete nutrientsOf(copy)['energy-kj']
    })
    expect(map(json)?.energy?.value).toBeCloseTo(185 / 4.184, 9)
  })

  it('leaves energy absent when there is none', () => {
    const json = edited(cocaCola, (copy) => {
      delete nutrientsOf(copy)['energy-kcal']
      delete nutrientsOf(copy)['energy-kj']
      delete nutrientsOf(copy)['energy']
    })
    expect(map(json)).not.toHaveProperty('energy')
  })
})

describe('mapOffProduct: salt', () => {
  it('takes a stated salt over sodium', () => {
    // The almond drink states salt 0.15 g and sodium 0.15 g; 2.5 × sodium would be 0.375 g.
    expect(map(almondDrink)?.salt?.value).toBe(0.15)
  })

  it.each<[string, unknown, number, Source]>([
    ['Nutella', nutella, 0.107, 'off-estimated'], // 0.0428 g × 2.5; sodium is manufacturer with ~
    ['Red Bull', redBull, 0.1, 'off-packaging'], // 0.04 g × 2.5
    ['Coca-Cola', cocaCola, 0, 'off-packaging'], // a packaging zero stays a zero
  ])('derives salt from sodium when salt is absent (%s)', (_, fixture, value, source) => {
    const json = edited(fixture, (copy) => {
      delete nutrientsOf(copy).salt
    })
    const salt = map(json)?.salt
    expect(salt?.value).toBeCloseTo(value, 12)
    expect(salt?.source).toBe(source)
  })

  it('derives salt from sodium when the stated salt is unusable', () => {
    const json = nutellaWith('salt', { source: 'packaging', value: 1, unit: '% DV' })
    expect(map(json)?.salt?.value).toBeCloseTo(0.107, 12)
  })

  it('leaves salt absent when neither is usable', () => {
    const json = edited(nutella, (copy) => {
      delete nutrientsOf(copy).salt
      nutrientsOf(copy).sodium = { source: 'estimate', modifier: '~', value: 0, unit: 'g' }
    })
    expect(map(json)).not.toHaveProperty('salt')
  })
})

describe('mapOffProduct: basis', () => {
  it('takes a product reported per 100 ml as per 100 g', () => {
    // No recorded product has a 100 ml aggregate (see the fixture README), so
    // Coca-Cola's basis is switched to show the same values come through.
    const json = edited(cocaCola, (copy) => {
      copy.product.nutrition.aggregated_set.per = '100ml'
    })
    expect(map(json)).toEqual(map(cocaCola))
    expect(map(json)?.sugars).toEqual({ value: 10.9, source: 'off-packaging', at: AT })
  })

  it.each<[string, (copy: Editable) => void]>([
    [
      'a per-serving aggregate',
      (copy) => {
        copy.product.nutrition.aggregated_set.per = 'serving'
      },
    ],
    [
      'a prepared aggregate',
      (copy) => {
        copy.product.nutrition.aggregated_set.preparation = 'prepared'
      },
    ],
    [
      'no nutrition',
      (copy) => {
        delete (copy.product as Record<string, unknown>).nutrition
      },
    ],
    [
      'nutrients that are not an object',
      (copy) => {
        ;(copy.product.nutrition.aggregated_set as Record<string, unknown>).nutrients = [1, 2]
      },
    ],
  ])('keeps the product but maps no nutrients for %s', (_, change) => {
    const product = mapOffProduct(edited(cocaCola, change), ALL, AT)
    expect(product?.barcode).toBe('5449000000996')
    expect(product?.per100g).toEqual({})
  })
})

describe('mapOffProduct: not a found product', () => {
  it.each<[string, unknown]>([
    ['the recorded not-found response', notFound],
    ['null', null],
    ['a string', 'not json'],
    ['an array', [cocaCola]],
    ['an empty object', {}],
    ['a null product', { status: 'success', product: null }],
    ['an array product', { status: 'success', product: [] }],
    ['a product without a code', { status: 'success', product: { product_name: 'X' } }],
    ['a failure status', edited(cocaCola, (copy) => void (copy.status = 'failure'))],
  ])('returns undefined for %s', (_, json) => {
    expect(mapOffProduct(json, ALL, AT)).toBeUndefined()
  })

  it('takes the response code when the product has none', () => {
    const json = edited(cocaCola, (copy) => {
      delete copy.product.code
    })
    expect(mapOffProduct(json, ALL, AT)?.barcode).toBe('5449000000996')
  })
})

describe('mapOffProduct: name', () => {
  it.each<[string, unknown, string]>([
    ['German first', cocaCola, 'Coca-Cola'], // product_name is "Coca-Cola Original"
    ['English without a German name', redBull, 'Red Bull Energy Drink'],
    [
      'English when the German name is blank',
      edited(cocaCola, (copy) => void (copy.product.product_name_de = '  ')),
      'Coca-Cola Original',
    ],
    [
      'the main-language name without de or en',
      edited(cocaCola, (copy) => {
        delete copy.product.product_name_de
        delete copy.product.product_name_en
        copy.product.product_name = 'Coca-Cola Originale'
      }),
      'Coca-Cola Originale',
    ],
    [
      'the barcode without any name',
      edited(cocaCola, (copy) => {
        delete copy.product.product_name_de
        delete copy.product.product_name_en
        delete copy.product.product_name
      }),
      '5449000000996',
    ],
  ])('%s', (_, json, name) => {
    expect(mapOffProduct(json, ALL, AT)?.name).toBe(name)
  })
})

describe('mapOffProduct: serving weight', () => {
  it.each<[string, unknown, number | undefined]>([
    ['stated in grams', almondDrink, 100],
    ['stated in millilitres', cocaCola, undefined],
    ['a unit without a quantity', nutella, undefined],
    [
      'a numeric string in grams',
      edited(nutella, (copy) => void (copy.product.serving_quantity = '15')),
      15,
    ],
    [
      'a non-numeric string',
      edited(nutella, (copy) => void (copy.product.serving_quantity = '15 g')),
      undefined,
    ],
    ['zero grams', edited(nutella, (copy) => void (copy.product.serving_quantity = 0)), undefined],
    [
      'a quantity without a unit',
      edited(almondDrink, (copy) => void delete copy.product.serving_quantity_unit),
      undefined,
    ],
  ])('%s', (_, json, expected) => {
    const product = mapOffProduct(json, ALL, AT)
    expect(product?.servingWeight).toBe(expected)
    expect(product !== undefined && 'servingWeight' in product).toBe(expected !== undefined)
  })
})

describe('mapOffProduct: timestamp', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('stamps values with the time of the call when none is given', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(42)
    const product = mapOffProduct(nutella, ['protein'])
    expect(product?.per100g.protein?.at).toBe(42)
    expect(now).toHaveBeenCalled()
  })
})
