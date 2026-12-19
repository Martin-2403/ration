// The picker searches stored foods through Dexie, and jsdom has no IndexedDB.
import 'fake-indexeddb/auto'

import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'

import type { Source } from '../../data/nutrients'
import { db, foods } from '../../db'
import router from '../../router'
import type { NewFood } from '../../types'
import FoodPicker from '../FoodPicker.vue'

const stored = (id: string, name: string, per100g: NewFood['per100g']): NewFood => ({
  id,
  name,
  per100g,
})

const render = async () => {
  const wrapper = mount(FoodPicker)
  await flushPromises()

  return wrapper
}

const resultFor = (wrapper: Awaited<ReturnType<typeof render>>, name: string) =>
  wrapper.findAll('.results button').find((button) => button.text().includes(name))!

const type = async (wrapper: Awaited<ReturnType<typeof render>>, query: string) => {
  await wrapper.find('#picker-query').setValue(query)
  await flushPromises()
}

beforeEach(async () => {
  await db.foods.clear()
})

describe('FoodPicker', () => {
  it('lists foods before anything is typed', async () => {
    const wrapper = await render()

    // Opening on an empty list would read as "you have no foods" rather than
    // "no query yet".
    expect(wrapper.findAll('.results button').length).toBeGreaterThan(0)
    expect(wrapper.text()).toContain('Rolled oats')
  })

  it('narrows the list as the query is typed', async () => {
    await foods.put(stored('apple', 'Apple', { energy: { value: 52, source: 'user' } }))
    const wrapper = await render()

    await type(wrapper, 'appl')

    expect(wrapper.findAll('.results button').map((b) => b.find('.name').text())).toEqual(['Apple'])
  })

  it('reaches a stored food, which is the gap #40 closes', async () => {
    await foods.put(stored('apple', 'Apple', { energy: { value: 52, source: 'user' } }))
    const wrapper = await render()
    await type(wrapper, 'apple')

    await resultFor(wrapper, 'Apple').trigger('click')
    await wrapper.find('#picker-grams').setValue('150')
    await wrapper.find('button.primary').trigger('click')

    const [food, grams] = wrapper.emitted('submit')![0] as [NewFood, number]
    expect(food.id).toBe('apple')
    expect(grams).toBe(150)
  })

  it('accepts an amount typed with a decimal comma', async () => {
    const wrapper = await render()
    await resultFor(wrapper, 'Banana').trigger('click')
    await wrapper.find('#picker-grams').setValue('12,5')
    await wrapper.find('button.primary').trigger('click')

    // §14: the German separator has to survive, which is why the field is text.
    expect((wrapper.emitted('submit')![0] as [NewFood, number])[1]).toBe(12.5)
  })

  it('blocks logging without a usable amount and says so', async () => {
    const wrapper = await render()
    await resultFor(wrapper, 'Banana').trigger('click')
    await wrapper.find('#picker-grams').setValue('some')

    expect(wrapper.find('button.primary').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Needs an amount')
    // Marked on the field too, by more than colour (§15).
    expect(wrapper.find('#picker-grams').attributes('aria-invalid')).toBe('true')
  })

  it('refuses an amount of zero', async () => {
    const wrapper = await render()
    await resultFor(wrapper, 'Banana').trigger('click')
    await wrapper.find('#picker-grams').setValue('0')

    // Eating none of something is not a log entry.
    expect(wrapper.find('button.primary').attributes('disabled')).toBeDefined()
  })

  it('says which path a food came from', async () => {
    await foods.put(stored('apple', 'Apple', { energy: { value: 52, source: 'user' } }))
    const wrapper = await render()

    await type(wrapper, 'apple')
    expect(resultFor(wrapper, 'Apple').text()).toContain('Saved')

    await type(wrapper, 'banana')
    expect(resultFor(wrapper, 'Banana').text()).toContain('Built in')
  })

  it('shows no energy figure for a food that has none', async () => {
    await foods.put(stored('mystery', 'Mystery paste', { energy: { value: 0, source: 'unknown' } }))
    const wrapper = await render()
    await type(wrapper, 'mystery')

    // §3: an unknown value is not zero, and "0 kcal / 100 g" would be a claim
    // about a food nobody has data for.
    expect(resultFor(wrapper, 'Mystery paste').text()).not.toContain('kcal')
  })

  it('previews what the chosen amount works out to', async () => {
    const wrapper = await render()
    await resultFor(wrapper, 'Banana').trigger('click')
    await wrapper.find('#picker-grams').setValue('200')

    // Banana is 90 kcal per 100 g, so 200 g is 180.
    expect(wrapper.text()).toContain('180 kcal')
  })

  it('offers a way back to the list after choosing', async () => {
    const wrapper = await render()
    await resultFor(wrapper, 'Banana').trigger('click')
    expect(wrapper.find('#picker-query').exists()).toBe(false)

    await wrapper.find('button.back').trigger('click')
    expect(wrapper.find('#picker-query').exists()).toBe(true)
  })

  it('hands the food back without asking for an amount when choosing', async () => {
    const wrapper = mount(FoodPicker, { props: { purpose: 'choose' } })
    await flushPromises()

    await resultFor(wrapper, 'Banana').trigger('click')

    // #51 uses the picker to choose a source to copy. Collecting grams here
    // would gather something nobody uses.
    expect((wrapper.emitted('select')![0] as [NewFood])[0].id).toBe('banana')
    expect(wrapper.find('#picker-grams').exists()).toBe(false)
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it('says what to do when nothing matches', async () => {
    const wrapper = await render()
    await type(wrapper, 'zzzz')

    expect(wrapper.findAll('.results button')).toHaveLength(0)
    expect(wrapper.text()).toContain('Nothing matches')
  })

  describe('sources line (#78)', () => {
    const routed = async () => {
      const wrapper = mount(FoodPicker, { global: { plugins: [router] } })
      await flushPromises()

      return wrapper
    }

    it.each<[Source, boolean]>([
      ['off-packaging', true],
      ['user', false],
    ])('names Open Food Facts for a %s food in the matches: %s', async (source, named) => {
      await foods.put(stored('spread', 'Hazelnut spread', { energy: { value: 539, source } }))
      const wrapper = await routed()
      await type(wrapper, 'hazelnut')

      expect(wrapper.find('[data-source="off"]').exists()).toBe(named)
    })

    it('names it for the chosen food only while its kcal is shown', async () => {
      await foods.put(
        stored('spread', 'Hazelnut spread', { energy: { value: 539, source: 'off-packaging' } }),
      )
      const wrapper = await routed()
      await type(wrapper, 'hazelnut')
      await resultFor(wrapper, 'Hazelnut spread').trigger('click')

      expect(wrapper.text()).toContain('That is 539 kcal.')
      expect(wrapper.find('[data-source="off"]').exists()).toBe(true)

      await wrapper.find('#picker-grams').setValue('')
      expect(wrapper.find('[data-source="off"]').exists()).toBe(false)
    })

    it('names nothing for the seed foods', async () => {
      const wrapper = await routed()

      expect(wrapper.text()).toContain('Rolled oats')
      expect(wrapper.find('.sources').exists()).toBe(false)
    })
  })
})
