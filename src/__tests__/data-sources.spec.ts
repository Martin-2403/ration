/**
 * Which sources a view names (#78). Each source is named only when something
 * on screen draws on it: a notice for a source that contributed nothing claims
 * the figures came from somewhere they did not.
 */
import { describe, expect, it } from 'vitest'

import type { NutrientTotal, Source } from '../data/nutrients'
import { DATA_SOURCES, sourcesFor, type ShownFigure } from '../data-sources'
import { en } from '../i18n/en'

const from = (source: Source, amount = 10): NutrientTotal => ({
  amount,
  bySource: { [source]: amount },
  missing: 0,
})

/** Nothing supplied a value: a row that reads "No data" (§3). */
const noData: NutrientTotal = { amount: 0, bySource: {}, missing: 2 }

const ids = (figures: ShownFigure[]) => sourcesFor(figures).map((source) => source.id)

describe('sourcesFor', () => {
  it('names nothing when nothing is shown', () => {
    expect(ids([])).toEqual([])
  })

  it.each<[Source, boolean]>([
    ['off-packaging', true],
    ['off-manufacturer', true],
    ['off-estimated', true],
    ['user', false],
    ['label-ocr', false],
    ['usda-generic', false],
    ['schedule-assumed', false],
  ])('names Open Food Facts for a %s contribution: %s', (source, named) => {
    expect(ids([{ intake: from(source) }]).includes('off')).toBe(named)
  })

  it('names Open Food Facts for a measured zero it supplied (§3)', () => {
    expect(ids([{ intake: from('off-packaging', 0) }])).toEqual(['off'])
  })

  it('names Open Food Facts when it is one contributor among several', () => {
    const intake: NutrientTotal = {
      amount: 30,
      bySource: { user: 20, 'off-estimated': 10 },
      missing: 1,
    }

    expect(ids([{ intake }])).toEqual(['off'])
  })

  it('does not name Open Food Facts for a nutrient nothing supplied', () => {
    expect(ids([{ intake: noData }])).toEqual([])
  })

  it.each<[string, ShownFigure, boolean]>([
    ['a limit beside a target', { intake: from('user'), target: 10, limit: 100 }, true],
    ['no limit', { intake: from('user'), target: 10 }, false],
    ['a limit of zero', { intake: from('user'), target: 10, limit: 0 }, false],
    // NutrientBar draws neither target nor limit on a row with no data.
    ['a limit on a row with no data', { intake: noData, target: 10, limit: 100 }, false],
    // Nor without a target to draw the bar against.
    ['a limit with no target', { intake: from('user'), limit: 100 }, false],
    ['a limit with a target of zero', { intake: from('user'), target: 0, limit: 100 }, false],
  ])('names EFSA for %s: %s', (_case, figure, named) => {
    expect(ids([figure]).includes('efsa')).toBe(named)
  })

  it.each<[string, ShownFigure, boolean]>([
    ['a reference target', { intake: from('user'), target: 10, origin: 'reference' }, true],
    // The user's own goal is their figure, and cites nothing.
    ['a user goal', { intake: from('user'), target: 10, origin: 'user' }, false],
    ['no target', { intake: from('user') }, false],
    [
      'a reference target on a row with no data',
      { intake: noData, target: 10, origin: 'reference' },
      false,
    ],
    ['a reference target of zero', { intake: from('user'), target: 0, origin: 'reference' }, false],
  ])('names Regulation (EU) No 1169/2011 for %s: %s', (_case, figure, named) => {
    expect(ids([figure]).includes('eu-1169')).toBe(named)
  })

  it('names each source once, in list order, across several figures', () => {
    expect(
      ids([
        { intake: from('user'), target: 10, origin: 'reference', limit: 100 },
        { intake: from('off-packaging') },
        { intake: from('off-estimated'), target: 10, origin: 'user' },
      ]),
    ).toEqual(['off', 'efsa', 'eu-1169'])
  })
})

describe('DATA_SOURCES', () => {
  /** Every i18n key a source refers to, resolved against the English messages. */
  const lookup = (key: string): unknown =>
    key.split('.').reduce<unknown>((node, step) => (node as Record<string, unknown>)?.[step], en)

  it.each(DATA_SOURCES.map((source) => [source.id, source] as const))(
    'resolves every string %s refers to',
    (_id, source) => {
      const keys = [source.name, ...[source.short, ...source.full].flat().map((part) => part.text)]

      for (const key of keys) expect(typeof lookup(key)).toBe('string')
    },
  )

  it.each(DATA_SOURCES.map((source) => [source.id, source] as const))(
    'links %s only to https addresses',
    (_id, source) => {
      const hrefs = [source.short, ...source.full].flat().flatMap((part) => part.href ?? [])

      expect(hrefs.length).toBeGreaterThan(0)
      for (const href of hrefs) expect(href).toMatch(/^https:\/\//)
    },
  )
})
