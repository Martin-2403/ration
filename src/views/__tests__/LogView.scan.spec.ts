// Logging writes through the store, which opens Dexie.
import 'fake-indexeddb/auto'

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import BarcodeScanner from '../../components/BarcodeScanner.vue'
import { NUTRIENTS, type NutrientKey, type NutrientMap } from '../../data/nutrients'
import { db, foods } from '../../db'
import type { ResolveResult } from '../../resolver'
import router from '../../router'
import { useLogStore } from '../../stores/log'
import type { Food } from '../../types'
import LogView from '../LogView.vue'

/**
 * Quick-logging a scanned food (#174), from the decode to the stored entry.
 * Kept apart from LogView.spec so the scan flow's setup stays its own; the
 * lookup is mocked, and storage is real.
 */

const resolveBarcode = vi.hoisted(() => vi.fn())

vi.mock('../../resolver', () => ({ resolveBarcode }))

// jsdom cannot run the WASM decoder; the decode is emitted by hand below.
vi.mock('../../barcode-decoder', () => ({
  SCAN_FORMATS: ['ean_13', 'ean_8', 'upc_a', 'upc_e'],
  createDetector: () => Promise.resolve({ detect: vi.fn().mockResolvedValue([]) }),
}))

const BARCODE = '4000000000000'
const TRACKED = Object.keys(NUTRIENTS) as NutrientKey[]

/** As the resolver returns it: every tracked gap shown as unknown, `known` on top. */
const resolved = (known: NutrientMap): Food => {
  const per100g: NutrientMap = {}
  for (const key of TRACKED) per100g[key] = { value: 0, source: 'unknown' }

  return {
    id: `off-${BARCODE}`,
    name: 'Oat drink',
    barcode: BARCODE,
    per100g: { ...per100g, ...known },
    updatedAt: 1,
  }
}

const oatDrink = () =>
  resolved({
    energy: { value: 46, source: 'off-packaging' },
    protein: { value: 0, source: 'off-packaging' },
  })

const mounted: Array<{ unmount: () => void }> = []

afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
})

beforeEach(async () => {
  await Promise.all([db.logEntries.clear(), db.foods.clear()])
  resolveBarcode.mockReset()
  setActivePinia(createPinia())
})

const render = async () => {
  router.push('/log')
  await router.isReady()
  const wrapper = mount(LogView, { global: { plugins: [router] } })
  mounted.push(wrapper)
  await flushPromises()

  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof render>>

const buttonNamed = (wrapper: Wrapper, label: string) =>
  wrapper.findAll('button').find((button) => button.text() === label)

/** Opens the scanner and decodes `BARCODE`, the way the camera or a photo would. */
const scan = async (wrapper: Wrapper) => {
  await wrapper
    .findAll('.options button')
    .find((button) => button.text().includes('A food with a barcode'))!
    .trigger('click')
  await flushPromises()

  wrapper.findComponent(BarcodeScanner).vm.$emit('decoded', { value: BARCODE, format: 'ean_13' })
  await flushPromises()
}

/** A lookup that resolves when the test says. */
const pending = () => {
  let settle!: (result: ResolveResult) => void
  resolveBarcode.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)))

  return (result: ResolveResult) => settle(result)
}

describe('LogView: quick-log a scanned food (#174)', () => {
  it('looks the decoded barcode up for the tracked set, one step past the scanner', async () => {
    resolveBarcode.mockResolvedValueOnce({ kind: 'found', food: oatDrink(), origin: 'off' })
    const wrapper = await render()
    await scan(wrapper)

    expect(resolveBarcode).toHaveBeenCalledWith(BARCODE, TRACKED)
    expect(wrapper.findAll('.back').map((back) => back.text())).toEqual(['← Back to the scanner'])

    await buttonNamed(wrapper, '← Back to the scanner')!.trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(BarcodeScanner).exists()).toBe(true)
  })

  it('logs a found food as a quick-log whose snapshot keeps unknowns unknown', async () => {
    const food = oatDrink()
    // As the resolver stored it: only what OFF answered (#171).
    await foods.put({
      id: food.id,
      name: food.name,
      barcode: BARCODE,
      per100g: { energy: food.per100g.energy!, protein: food.per100g.protein! },
    })
    resolveBarcode.mockResolvedValueOnce({ kind: 'found', food, origin: 'off' })
    const wrapper = await render()
    await scan(wrapper)

    await wrapper.find('#scan-grams').setValue('250')
    await buttonNamed(wrapper, 'Log it')!.trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Logged Oat drink'))

    const [entry, ...rest] = await db.logEntries.toArray()
    expect(rest).toEqual([])
    // §7's quick-log: no template, one item, no slot.
    expect(entry!.templateId).toBeUndefined()
    expect(entry!.items).toEqual([{ kind: 'food', foodId: food.id, grams: 250 }])
    // §9's snapshot: the values as resolved, scaled to the amount.
    expect(entry!.totals.energy).toEqual({
      amount: 115,
      bySource: { 'off-packaging': 115 },
      missing: 0,
    })
    // A measured zero stays a zero; an unknown stays unknown, never 0 (§3).
    expect(entry!.totals.protein).toEqual({
      amount: 0,
      bySource: { 'off-packaging': 0 },
      missing: 0,
    })
    expect(entry!.totals.salt).toEqual({ amount: 0, bySource: {}, missing: 1 })

    // The food is not stored again with the gaps the resolver only showed.
    expect((await foods.get(food.id))?.per100g.salt).toBeUndefined()
  })

  it.each<[string, ResolveResult]>([
    ['every tracked value is unknown', { kind: 'found', food: resolved({}), origin: 'off' }],
    ['OFF has no such product', { kind: 'not-found' }],
  ])(
    'refuses to log when %s, and saves the hand-entered food with the barcode',
    async (_case, result) => {
      resolveBarcode.mockResolvedValueOnce(result)
      const wrapper = await render()
      await scan(wrapper)

      expect(buttonNamed(wrapper, 'Log it')).toBeUndefined()
      expect(await db.logEntries.count()).toBe(0)

      await buttonNamed(wrapper, 'Enter it by hand')!.trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-test="food-barcode"]').text()).toBe(BARCODE)
      await wrapper.find('#food-name').setValue('Oat drink')
      await wrapper.find('#food-grams').setValue('250')
      await wrapper.find('#food-energy').setValue('46')
      await wrapper.find('form').trigger('submit')
      await vi.waitFor(() => expect(wrapper.text()).toContain('Logged Oat drink'))

      // The next scan finds it in the cache by this barcode.
      const saved = await foods.findByBarcode(BARCODE)
      expect(saved?.name).toBe('Oat drink')
      expect(saved?.per100g.energy).toEqual({ value: 46, source: 'user' })
    },
  )

  it('logs nothing and stays put when Back leaves while the lookup runs', async () => {
    const settle = pending()
    const wrapper = await render()
    await scan(wrapper)
    expect(wrapper.text()).toContain(`Looking up barcode ${BARCODE}…`)

    await buttonNamed(wrapper, '← Back to the scanner')!.trigger('click')
    await flushPromises()
    settle({ kind: 'found', food: oatDrink(), origin: 'off' })
    await flushPromises()

    expect(wrapper.findComponent(BarcodeScanner).exists()).toBe(true)
    expect(wrapper.find('#scan-grams').exists()).toBe(false)
    expect(wrapper.find('.confirmation').exists()).toBe(false)
    expect(await db.logEntries.count()).toBe(0)
  })

  it('holds the log button and Back while the entry is written', async () => {
    resolveBarcode.mockResolvedValueOnce({ kind: 'found', food: oatDrink(), origin: 'off' })
    const wrapper = await render()
    await scan(wrapper)

    const store = useLogStore()
    let finishWrite!: () => void
    const write = vi
      .spyOn(store, 'logResolvedFood')
      .mockReturnValue(new Promise((resolve) => (finishWrite = () => resolve(1))))

    await wrapper.find('#scan-grams').setValue('250')
    await buttonNamed(wrapper, 'Log it')!.trigger('click')
    await flushPromises()

    expect(buttonNamed(wrapper, 'Log it')!.attributes('disabled')).toBeDefined()
    expect(wrapper.find('.back').attributes('disabled')).toBeDefined()
    expect(wrapper.find('#log-date').attributes('disabled')).toBeDefined()

    // A second tap while the first is in flight writes nothing more.
    await buttonNamed(wrapper, 'Log it')!.trigger('click')
    expect(write).toHaveBeenCalledTimes(1)

    finishWrite()
    await vi.waitFor(() => expect(wrapper.text()).toContain('Logged Oat drink'))
    expect(wrapper.find('#log-date').attributes('disabled')).toBeUndefined()
  })
})
