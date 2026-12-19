// Clicking Edit mounts EntryEditor, which reads through the store and Dexie.
import 'fake-indexeddb/auto'

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, onBeforeUnmount, type PropType } from 'vue'

import type { NutrientTotal } from '../../data/nutrients'
import { db } from '../../db'
import type { LogEntry, StoredLogEntry } from '../../types'
import DayLog from '../DayLog.vue'

const entry = (overrides: Partial<StoredLogEntry> = {}): StoredLogEntry => ({
  id: 1,
  name: 'Porridge',
  timestamp: 1000,
  createdAt: 1000,
  updatedAt: 1000,
  items: [{ kind: 'food', foodId: 'oats', grams: 50 }],
  totals: { energy: { amount: 185, bySource: { user: 185 }, missing: 0 } },
  ...overrides,
})

const render = (entries: LogEntry[]) => mount(DayLog, { props: { entries } })

const buttonNamed = (wrapper: ReturnType<typeof render>, label: string) =>
  wrapper.findAll('button').find((button) => button.attributes('aria-label') === label)!

beforeEach(async () => {
  await db.logEntries.clear()
  setActivePinia(createPinia())
})

describe('DayLog', () => {
  it('says an empty day is not the same as a zero-intake one', () => {
    const wrapper = render([])

    expect(wrapper.text()).toContain('An empty day is not a zero-intake day')
  })

  it('shows the time, name and energy of a logged entry', () => {
    const wrapper = render([entry()])

    expect(wrapper.text()).toContain('Porridge')
    expect(wrapper.text()).toContain('185 kcal')
  })

  it('says No data rather than 0 for an entry with nothing to sum', () => {
    // §3: an unknown value is never rendered as zero.
    const wrapper = render([entry({ totals: {} })])

    expect(wrapper.text()).toContain('No data')
  })

  /**
   * Regression guard for #109: the row used to place Edit and Remove as two
   * of five direct siblings in `.summary`'s grid, which is exactly the shape
   * that widened the page on a phone. They now share one `.entry-actions`
   * wrapper — asserted here so a later edit can't silently unwrap them back
   * into separate grid tracks without a test noticing.
   */
  it('keeps Edit and Remove inside one shared actions element', () => {
    const wrapper = render([entry()])

    const actions = wrapper.find('.entry-actions')
    expect(actions.exists()).toBe(true)

    const buttons = actions.findAll('button')
    expect(buttons.map((button) => button.attributes('aria-label'))).toEqual([
      'Edit Porridge',
      'Remove Porridge',
    ])
  })

  it('removes the entry that was tapped, not another one', async () => {
    const wrapper = render([entry({ id: 1, name: 'Porridge' }), entry({ id: 2, name: 'Banana' })])

    await wrapper
      .findAll('button')
      .find((button) => button.attributes('aria-label') === 'Remove Banana')!
      .trigger('click')

    expect(wrapper.emitted('remove')).toEqual([[2]])
  })

  it('opens the editor on Edit and closes it again on a second tap', async () => {
    const wrapper = render([entry()])

    expect(wrapper.findComponent({ name: 'EntryEditor' }).exists()).toBe(false)

    expect(buttonNamed(wrapper, 'Edit Porridge').attributes('aria-expanded')).toBe('false')

    await buttonNamed(wrapper, 'Edit Porridge').trigger('click')
    await flushPromises()
    expect(wrapper.findComponent({ name: 'EntryEditor' }).exists()).toBe(true)
    // The accessible name is stable; the open state is aria-expanded.
    expect(buttonNamed(wrapper, 'Edit Porridge').attributes('aria-expanded')).toBe('true')

    await buttonNamed(wrapper, 'Edit Porridge').trigger('click')
    expect(wrapper.findComponent({ name: 'EntryEditor' }).exists()).toBe(false)
  })

  it('keeps the new editor’s preview when the editor moves to an earlier entry (#78)', async () => {
    // An editor whose preview is ready as it mounts, as EntryEditor's would be
    // if its foods were already loaded: it sends the preview from setup and
    // clears it on unmount, the contract EntryEditor's `shown` follows.
    const Editor = defineComponent({
      props: { entry: { type: Object as PropType<StoredLogEntry>, required: true } },
      emits: ['shown'],
      setup(props, { emit }) {
        const energy: NutrientTotal = {
          amount: props.entry.id,
          bySource: { user: props.entry.id },
          missing: 0,
        }
        emit('shown', energy)
        onBeforeUnmount(() => emit('shown', undefined))
        return () => null
      },
    })
    const wrapper = mount(DayLog, {
      props: {
        entries: [
          entry({ id: 1, name: 'Earlier', timestamp: 1000 }),
          entry({ id: 2, name: 'Later', timestamp: 2000 }),
        ],
      },
      global: { stubs: { EntryEditor: Editor } },
    })

    await buttonNamed(wrapper, 'Edit Later').trigger('click')
    // One patch swaps them: the earlier entry's editor mounts and sends its
    // preview before the later one's unmounts and clears.
    await buttonNamed(wrapper, 'Edit Earlier').trigger('click')

    const sent = wrapper.emitted('editing')!
    expect((sent[sent.length - 1]![0] as NutrientTotal | undefined)?.amount).toBe(1)
  })

  it('clears the preview when the editor closes', async () => {
    const wrapper = render([entry({ id: 1, name: 'Earlier' })])

    await buttonNamed(wrapper, 'Edit Earlier').trigger('click')
    await buttonNamed(wrapper, 'Edit Earlier').trigger('click')

    const sent = wrapper.emitted('editing')!
    expect(sent[sent.length - 1]).toEqual([undefined])
  })
})
