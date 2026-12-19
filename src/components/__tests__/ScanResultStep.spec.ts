// The config store reads goals through Dexie, and jsdom has no IndexedDB.
import 'fake-indexeddb/auto'

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { NUTRIENTS, type NutrientKey, type NutrientMap } from '../../data/nutrients'
import type { ResolveResult } from '../../resolver'
import type { Food } from '../../types'
import ScanResultStep from '../ScanResultStep.vue'

const resolveBarcode = vi.hoisted(() => vi.fn())

vi.mock('../../resolver', () => ({ resolveBarcode }))

const BARCODE = '4000000000000'
const TRACKED = Object.keys(NUTRIENTS) as NutrientKey[]

/** Every tracked nutrient unknown, as the resolver shows a gap, then `known` on top. */
const food = (known: NutrientMap, extra: Partial<Food> = {}): Food => {
  const per100g: NutrientMap = {}
  for (const key of TRACKED) per100g[key] = { value: 0, source: 'unknown' }

  return {
    id: `off-${BARCODE}`,
    name: 'Oat drink',
    barcode: BARCODE,
    per100g: { ...per100g, ...known },
    updatedAt: 1,
    ...extra,
  }
}

const offFood = () =>
  food({
    energy: { value: 46, source: 'off-packaging' },
    fat: { value: 1.5, source: 'off-packaging' },
    sugars: { value: 3.2, source: 'off-estimated' },
  })

const render = async (result: ResolveResult | Promise<ResolveResult>, writing = false) => {
  resolveBarcode.mockReturnValueOnce(Promise.resolve(result))
  const wrapper = mount(ScanResultStep, { props: { barcode: BARCODE, writing } })
  await flushPromises()

  return wrapper
}

const buttonNamed = (wrapper: ReturnType<typeof mount>, label: string) =>
  wrapper.findAll('button').find((button) => button.text() === label)

/** The value cell beside a nutrient's label in the per-100 g list. */
const valueOf = (wrapper: ReturnType<typeof mount>, label: string) => {
  const terms = wrapper.findAll('dt')
  const index = terms.findIndex((term) => term.text() === label)

  return wrapper.findAll('dd')[index]!.text()
}

beforeEach(() => {
  resolveBarcode.mockReset()
  setActivePinia(createPinia())
})

describe('ScanResultStep', () => {
  it('looks the barcode up for the tracked set, and says so while it does', async () => {
    let settle!: (result: ResolveResult) => void
    resolveBarcode.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))

    const wrapper = mount(ScanResultStep, { props: { barcode: BARCODE } })
    await flushPromises()

    expect(resolveBarcode).toHaveBeenCalledWith(BARCODE, TRACKED)
    expect(wrapper.find('[role="status"]').text()).toBe(`Looking up barcode ${BARCODE}…`)
    expect(wrapper.find('section').attributes('aria-busy')).toBe('true')
    expect(buttonNamed(wrapper, 'Log it')).toBeUndefined()

    settle({ kind: 'found', food: offFood(), origin: 'off' })
    await flushPromises()

    expect(wrapper.find('section').attributes('aria-busy')).toBeUndefined()
    expect(wrapper.text()).toContain('Oat drink')
  })

  describe('a found food with some values known', () => {
    it('shows each value, and an unknown as no data rather than zero', async () => {
      const wrapper = await render({ kind: 'found', food: offFood(), origin: 'off' })

      expect(valueOf(wrapper, 'Energy')).toBe('46 kcal')
      expect(valueOf(wrapper, 'Fat')).toBe('1.5 g')
      expect(valueOf(wrapper, 'Protein')).toBe('No data')
      expect(valueOf(wrapper, 'Salt')).toBe('No data')
    })

    it('says how many tracked nutrients are missing', async () => {
      const wrapper = await render({ kind: 'found', food: offFood(), origin: 'off' })

      expect(wrapper.find('[data-test="scan-missing"]').text()).toBe(
        `No data for ${TRACKED.length - 3} of ${TRACKED.length} tracked nutrients. They are logged as no data, never as zero.`,
      )
    })

    it('marks an estimated value in words, not only by its underline', async () => {
      const wrapper = await render({ kind: 'found', food: offFood(), origin: 'off' })

      expect(valueOf(wrapper, 'Sugars')).toBe('3.2 g est.')
      expect(valueOf(wrapper, 'Fat')).toBe('1.5 g')
      expect(wrapper.text()).toContain('est. — estimated by Open Food Facts from the ingredients')
    })

    it('counts a known zero as known', async () => {
      const wrapper = await render({
        kind: 'found',
        food: food({ sugars: { value: 0, source: 'off-packaging' } }),
        origin: 'off',
      })

      expect(valueOf(wrapper, 'Sugars')).toBe('0.0 g')
      expect(buttonNamed(wrapper, 'Log it')).toBeDefined()
    })

    it('reports the food and a decimal-comma amount', async () => {
      const resolved = offFood()
      const wrapper = await render({ kind: 'found', food: resolved, origin: 'off' })

      await wrapper.find('#scan-grams').setValue('12,5')
      await buttonNamed(wrapper, 'Log it')!.trigger('click')

      expect(wrapper.emitted('log')).toEqual([[resolved, 12.5]])
    })

    it.each(['', '0', 'abc'])('refuses %j as an amount', async (typed) => {
      const wrapper = await render({ kind: 'found', food: offFood(), origin: 'off' })

      await wrapper.find('#scan-grams').setValue(typed)

      expect(buttonNamed(wrapper, 'Log it')!.attributes('disabled')).toBeDefined()
      expect(wrapper.text()).toContain('Needs an amount before it can be logged.')
    })

    it('starts blank, or at the serving OFF states in grams', async () => {
      const blank = await render({ kind: 'found', food: offFood(), origin: 'off' })
      expect((blank.find('#scan-grams').element as HTMLInputElement).value).toBe('')

      const served = await render({
        kind: 'found',
        food: { ...offFood(), servingWeight: 250 },
        origin: 'off',
      })
      expect((served.find('#scan-grams').element as HTMLInputElement).value).toBe('250')
    })

    it('holds the log button while the host is writing', async () => {
      const wrapper = await render({ kind: 'found', food: offFood(), origin: 'off' }, true)
      await wrapper.find('#scan-grams').setValue('200')

      expect(buttonNamed(wrapper, 'Log it')!.attributes('disabled')).toBeDefined()
      await buttonNamed(wrapper, 'Log it')!.trigger('click')
      expect(wrapper.emitted('log')).toBeUndefined()
    })
  })

  describe('the Open Food Facts notice', () => {
    it('names OFF and the ODbL, linking the product page', async () => {
      const wrapper = await render({ kind: 'found', food: offFood(), origin: 'off' })
      const notice = wrapper.find('[data-test="off-attribution"]')

      expect(notice.text()).toBe(
        'Contains information from Open Food Facts, available under the Open Database License (ODbL).',
      )
      const [product, licence] = notice.findAll('a')
      expect(product!.text()).toBe('Open Food Facts')
      expect(product!.attributes('href')).toBe(`https://world.openfoodfacts.org/product/${BARCODE}`)
      expect(licence!.attributes('href')).toBe('https://opendatacommons.org/licenses/odbl/1-0/')
    })

    it('is not shown for a food with no value from OFF', async () => {
      // A food entered by hand with its barcode, found in the cache.
      const wrapper = await render({
        kind: 'found',
        food: food({ energy: { value: 46, source: 'user' } }, { id: 'mine' }),
        origin: 'cache',
      })

      expect(wrapper.text()).toContain('Oat drink')
      expect(wrapper.find('[data-test="off-attribution"]').exists()).toBe(false)
    })
  })

  describe('nothing to log', () => {
    it.each<[string, ResolveResult]>([
      ['every tracked value unknown', { kind: 'found', food: food({}), origin: 'off' }],
      ['no such product', { kind: 'not-found' }],
    ])('refuses to log %s and offers hand entry with the barcode', async (_case, result) => {
      const wrapper = await render(result)

      expect(buttonNamed(wrapper, 'Log it')).toBeUndefined()
      expect(wrapper.find('#scan-grams').exists()).toBe(false)
      expect(wrapper.find('[data-test="scan-problem"]').text()).toMatch(/cannot be logged/)
      expect(wrapper.text()).not.toMatch(/\b0(\.0)? (kcal|g)\b/)

      await buttonNamed(wrapper, 'Enter it by hand')!.trigger('click')
      expect(wrapper.emitted('manual')).toEqual([[BARCODE]])
    })

    it('names the food it found but cannot log', async () => {
      const wrapper = await render({ kind: 'found', food: food({}), origin: 'off' })

      expect(wrapper.find('[data-test="scan-problem"]').text()).toBe(
        'No nutrition values are known for Oat drink, so it cannot be logged. Enter its values by hand; the food is saved with this barcode.',
      )
    })
  })

  describe('a lookup that could not answer', () => {
    const retryAt = new Date(2026, 11, 19, 14, 32, 5).getTime()
    const retryTime = new Date(retryAt).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })

    it.each<[ResolveResult, RegExp, boolean]>([
      [{ kind: 'offline' }, /^You are offline, and this barcode is not saved on this device/, true],
      [{ kind: 'network-error' }, /^Open Food Facts could not be reached/, true],
      [{ kind: 'rejected', status: 503 }, /^Open Food Facts refused the lookup \(HTTP 503\)/, true],
      [
        { kind: 'invalid-response' },
        /^Open Food Facts sent an answer that could not be read/,
        true,
      ],
      [
        { kind: 'rate-limited', retryAt },
        new RegExp(`used up\\. Try again after ${retryTime}, or enter the food by hand\\.$`),
        true,
      ],
      [{ kind: 'not-found' }, /^Open Food Facts has no product with this barcode/, false],
    ])('%o says what happened and offers the way on', async (result, copy, retry) => {
      const wrapper = await render(result)

      expect(wrapper.find('[data-test="scan-problem"]').text()).toMatch(copy)
      expect(buttonNamed(wrapper, 'Try again') !== undefined).toBe(retry)
      expect(buttonNamed(wrapper, 'Enter it by hand')).toBeDefined()
      expect(buttonNamed(wrapper, 'Log it')).toBeUndefined()
    })

    it('looks up again on Try again', async () => {
      const wrapper = await render({ kind: 'network-error' })
      resolveBarcode.mockResolvedValueOnce({ kind: 'found', food: offFood(), origin: 'off' })

      await buttonNamed(wrapper, 'Try again')!.trigger('click')
      await flushPromises()

      expect(resolveBarcode).toHaveBeenCalledTimes(2)
      expect(buttonNamed(wrapper, 'Log it')).toBeDefined()
    })

    it('says so when the lookup itself fails on the device', async () => {
      resolveBarcode.mockRejectedValueOnce(new Error('IndexedDB is broken'))
      const wrapper = mount(ScanResultStep, { props: { barcode: BARCODE } })
      await flushPromises()

      expect(wrapper.find('[data-test="scan-problem"]').text()).toBe(
        'The lookup failed on this device. Try again, or enter the food by hand.',
      )
      expect(buttonNamed(wrapper, 'Try again')).toBeDefined()
    })
  })

  describe('a found food whose gaps could not be filled now', () => {
    const retryAt = new Date(2026, 11, 19, 9, 5, 0).getTime()
    const retryTime = new Date(retryAt).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })

    it.each<[NonNullable<Extract<ResolveResult, { kind: 'found' }>['incomplete']>, string]>([
      [{ kind: 'offline' }, 'Some values could not be fetched while offline.'],
      [{ kind: 'network-error' }, 'Open Food Facts could not be reached.'],
      [{ kind: 'rejected', status: 429 }, 'refused the lookup (HTTP 429)'],
      [{ kind: 'invalid-response' }, 'sent an answer that could not be read'],
      [{ kind: 'rate-limited', retryAt }, `the lookup limit is used up until ${retryTime}`],
      [{ kind: 'unreadable-nutrition' }, 'in a form the app cannot read'],
    ])('can still be logged and says why values are missing: %o', async (incomplete, copy) => {
      const wrapper = await render({ kind: 'found', food: offFood(), origin: 'cache', incomplete })

      expect(wrapper.find('[data-test="scan-incomplete"]').text()).toContain(copy)
      expect(buttonNamed(wrapper, 'Log it')).toBeDefined()
    })

    it('is refused, with the reason and a retry, when nothing at all is known', async () => {
      const wrapper = await render({
        kind: 'found',
        food: food({}),
        origin: 'cache',
        incomplete: { kind: 'offline' },
      })

      expect(buttonNamed(wrapper, 'Log it')).toBeUndefined()
      expect(wrapper.find('[data-test="scan-incomplete"]').text()).toContain('while offline')
      expect(buttonNamed(wrapper, 'Try again')).toBeDefined()
      expect(buttonNamed(wrapper, 'Enter it by hand')).toBeDefined()
    })
  })
})
