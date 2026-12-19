// The view reads the log store, which opens Dexie.
import 'fake-indexeddb/auto'

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { db, foods, log } from '../../db'
import router from '../../router'
import DayView from '../DayView.vue'

const render = async () => {
  router.push('/')
  await router.isReady()
  const wrapper = mount(DayView, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()

  return wrapper
}

const logLink = (wrapper: Awaited<ReturnType<typeof render>>) => wrapper.find('.log')

beforeEach(async () => {
  await Promise.all([db.logEntries.clear(), db.foods.clear()])
  setActivePinia(createPinia())
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('DayView', () => {
  it('shows the day rather than a page of forms', async () => {
    const wrapper = await render()

    // The screen is named after the day, so it opens showing the day (#53) —
    // not editable forms prefilled with fixture values.
    expect(wrapper.find('#food-name').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Rolled oats')
  })

  it('sends logging to its own route', async () => {
    const wrapper = await render()

    // A link, not a sheet: logging carries its own date rather than inheriting
    // whichever day this screen happens to show (#61, #62).
    expect(logLink(wrapper).text()).toBe('Log something')
    expect(logLink(wrapper).attributes('href')).toBe('/log')
  })

  it('leaves nothing modal behind', async () => {
    const wrapper = await render()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(wrapper.find('.page').attributes('inert')).toBeUndefined()
  })

  it('keeps showing the day summary and the log', async () => {
    const wrapper = await render()

    // Lower case: the eyebrow is uppercased by CSS, not in the markup.
    expect(wrapper.text()).toContain('Intake')
    expect(wrapper.text()).toContain('Nothing logged yet')
  })

  describe('sources footer (#78)', () => {
    const logged = (source: 'off-packaging' | 'user') =>
      log.add({
        name: 'Muesli',
        timestamp: Date.now(),
        items: [{ kind: 'food', foodId: 'oats', grams: 50 }],
        totals: { energy: { amount: 190, bySource: { [source]: 190 }, missing: 0 } },
      })

    it('names Open Food Facts for a logged food it supplied', async () => {
      await logged('off-packaging')
      const wrapper = await render()
      const sources = wrapper.find('.sources')

      expect(sources.text()).toContain(
        'Contains information from Open Food Facts, which is made available under the Open Database License (ODbL).',
      )
      expect(sources.find('a[href="/settings#data-sources"]').exists()).toBe(true)
      // Nothing on this screen is compared against a reference or a limit.
      expect(sources.findAll('li')).toHaveLength(1)
    })

    it.each<['off-packaging' | 'user', boolean]>([
      ['off-packaging', true],
      ['user', false],
    ])(
      'names Open Food Facts for the entry editor’s preview of a %s food: %s',
      async (source, named) => {
        // The entry's snapshot is the user's own; the food as cached now is not
        // necessarily, and the editor's kcal preview is worked out from it.
        await foods.put({
          id: 'muesli-cached',
          name: 'Muesli',
          per100g: { energy: { value: 380, source } },
        })
        await log.add({
          name: 'Muesli',
          timestamp: Date.now(),
          items: [{ kind: 'food', foodId: 'muesli-cached', grams: 50 }],
          totals: { energy: { amount: 190, bySource: { user: 190 }, missing: 0 } },
        })
        const wrapper = await render()
        expect(wrapper.find('.sources').exists()).toBe(false)

        await wrapper.find('button[aria-label^="Edit"]').trigger('click')
        // The editor reads the food from Dexie before its preview exists.
        await vi.waitFor(() => expect(wrapper.find('.editor .preview').exists()).toBe(true))
        await flushPromises()

        expect(wrapper.find('[data-source="off"]').exists()).toBe(named)
      },
    )

    it('names no source for a day of the user’s own values', async () => {
      await logged('user')
      const wrapper = await render()

      expect(wrapper.find('.sources').exists()).toBe(false)
    })
  })
})
