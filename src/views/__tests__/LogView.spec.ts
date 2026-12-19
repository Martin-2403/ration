// Logging writes through the store, which opens Dexie.
import 'fake-indexeddb/auto'

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { addLocalDays, localMiddayFromISODate, startOfLocalDay, toISODate } from '../../dates'
import { recordBackup } from '../../backup/last-backup'
import { db, dayTemplates, mealTemplates } from '../../db'
import router from '../../router'
import { useLogStore } from '../../stores/log'
import LogView from '../LogView.vue'

/**
 * The scanner's decoder, replaced for the whole file: jsdom cannot run the
 * WASM, and the barcode step's own states are BarcodeScanner.spec's concern.
 */
const decoder = vi.hoisted(() => ({ detect: vi.fn().mockResolvedValue([]) }))

vi.mock('../../barcode-decoder', () => ({
  SCAN_FORMATS: ['ean_13', 'ean_8', 'upc_a', 'upc_e'],
  createDetector: () => Promise.resolve(decoder),
}))

/**
 * Unmounted after each test: a view left mounted keeps its popstate listener
 * (#119), and a stale one reacts to history moves made by the next test's view.
 */
const mounted: Array<{ unmount: () => void }> = []

/**
 * jsdom's session history (the reference is jsdom 29's SessionHistory) runs
 * every history.go as two queued tasks and fires the popstate inside the
 * second, so an empty queue means no traversal is still on its way. There is
 * no public way to ask; failing loudly beats waiting on nothing if jsdom
 * renames it.
 */
const traversalsPending = () => {
  const queue = (window as unknown as { _sessionHistory?: { _historyTraversalQueue?: Set<unknown> } })
    ._sessionHistory?._historyTraversalQueue
  if (!queue) throw new Error("jsdom's history traversal queue has moved")
  return queue.size
}

const nextPopstate = () =>
  new Promise<void>((resolve) =>
    window.addEventListener('popstate', () => resolve(), { once: true }),
  )

/**
 * The tests share one window, so whatever history a test leaves is the next
 * one's starting point. A view mounted on a step entry rewinds it (#119) and
 * holds its own pushes until that lands, so a step read straight after a click
 * read the stale entry in a few runs out of ten. And a rewind still in flight at
 * the end of a test would land in the next one, under a view that never
 * started it. So: let the last traversal land, then return to the route's own
 * entry, and only then start the next test.
 */
async function resetHistory() {
  await vi.waitFor(() => expect(traversalsPending()).toBe(0))

  const step = history.state?.rationStep ?? 0
  if (step > 0) {
    const popped = nextPopstate()
    history.go(-step)
    await popped
  }
  expect(history.state?.rationStep ?? 0).toBe(0)
}

afterEach(async () => {
  // First, so no view hears the rewind below and steps back in response.
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  await resetHistory()
})

const render = async () => {
  router.push('/log')
  await router.isReady()
  const wrapper = mount(LogView, { global: { plugins: [router] } })
  mounted.push(wrapper)
  await flushPromises()

  // The template list is read from Dexie (#96) rather than imported, so the
  // count on the meals entry is not there on the first tick. One flush was
  // enough in isolation and not under the full suite, which is the worst way
  // for this to be wrong — wait for a resolved count rather than count ticks.
  await vi.waitFor(() => expect(wrapper.text()).toMatch(/[1-9]\d* saved/))

  return wrapper
}

/**
 * Meals sit one step in from the options (#98), so anything that logs a
 * template goes through here first.
 */
const openMeals = async (wrapper: Awaited<ReturnType<typeof render>>) => {
  await optionNamed(wrapper, 'A meal').trigger('click')
  await flushPromises()
}

/** Days sit one step in as well, above the meals they are made of (#52). */
const openDays = async (wrapper: Awaited<ReturnType<typeof render>>) => {
  await optionNamed(wrapper, 'A usual day').trigger('click')
  await flushPromises()
}

const optionNamed = (wrapper: Awaited<ReturnType<typeof render>>, label: string) =>
  wrapper.findAll('.options button').find((button) => button.text().includes(label))!

const buttonNamed = (wrapper: Awaited<ReturnType<typeof render>>, label: string) =>
  wrapper.findAll('button').find((button) => button.text() === label)!

/** The row actions beside a list entry carry their subject in the label. */
const labelled = (wrapper: Awaited<ReturnType<typeof render>>, label: string) =>
  wrapper.findAll('button').find((button) => button.attributes('aria-label') === label)!

const yesterday = () => toISODate(addLocalDays(startOfLocalDay(), -1))

beforeEach(async () => {
  await Promise.all([
    db.logEntries.clear(),
    db.foods.clear(),
    db.mealTemplates.clear(),
    db.dayTemplates.clear(),
  ])
  localStorage.clear()
  setActivePinia(createPinia())
})

describe('LogView', () => {
  it('steps back one level per browser back and keeps the Back button in sync (#119)', async () => {
    const wrapper = await render()
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Build a meal').trigger('click')
    await flushPromises()
    expect(wrapper.find('#template-name').exists()).toBe(true)

    // A native back gesture is history.back(); it must act like the button.
    history.back()
    await vi.waitFor(() => expect(wrapper.find('#template-name').exists()).toBe(false))
    expect(wrapper.find('.back').exists()).toBe(true)

    await buttonNamed(wrapper, '← Back to Log').trigger('click')
    await flushPromises()
    expect(wrapper.find('.back').exists()).toBe(false)
    // The button consumed its own entry, so the history is not one ahead.
    await vi.waitFor(() => expect(history.state?.rationStep ?? 0).toBe(0))
  })

  it('defaults to today', async () => {
    const wrapper = await render()

    expect((wrapper.find('#log-date').element as HTMLInputElement).value).toBe(toISODate())
  })

  it('refuses a future date', async () => {
    const wrapper = await render()

    // An entry that has not happened is a plan, not intake — §8 models planned
    // intake separately and #52 deferred it to layer 4.
    expect(wrapper.find('#log-date').attributes('max')).toBe(toISODate())
  })

  it('offers every way of adding to a day', async () => {
    const wrapper = await render()

    // One home for all of them (#53, #62), so a new route in is an entry here
    // rather than another block on the summary screen.
    // One entry for meals rather than one per template: they are things among
    // verbs, and only they grow (#98).
    expect(optionNamed(wrapper, 'A usual day')).toBeDefined()
    expect(optionNamed(wrapper, 'A meal')).toBeDefined()
    // The entries name a couple of their contents in the summary, so asserting
    // the absence of "Porridge" would only be catching that text. The count is
    // the claim: six entries, however many templates exist.
    expect(wrapper.findAll('.options button')).toHaveLength(6)
    expect(optionNamed(wrapper, 'A meal').text()).toContain('1 saved · Porridge')
    expect(optionNamed(wrapper, 'A food you have already')).toBeDefined()
    expect(optionNamed(wrapper, 'A variation of a food')).toBeDefined()
    expect(optionNamed(wrapper, 'A food by hand')).toBeDefined()
    expect(optionNamed(wrapper, 'A food with a barcode')).toBeDefined()
  })

  it('says a day has to be built before there is one to run', async () => {
    const wrapper = await render()

    // Nothing ships: a usual day is personal in a way a porridge recipe is
    // not, so an empty list is the normal first state (#52).
    expect(optionNamed(wrapper, 'A usual day').text()).toContain('None yet')
  })

  it('offers the saved food before hand entry', async () => {
    const wrapper = await render()
    const labels = wrapper.findAll('.options button').map((button) => button.text())

    // Reaching for the form first is what fills the cache with copies of the
    // same apple, which is the cause #40 removes rather than cleaning up after.
    expect(labels.findIndex((l) => l.includes('already'))).toBeLessThan(
      labels.findIndex((l) => l.includes('by hand')),
    )
  })

  it('logs a saved food against the chosen day', async () => {
    const wrapper = await render()
    await wrapper.find('#log-date').setValue(yesterday())
    await optionNamed(wrapper, 'A food you have already').trigger('click')
    await flushPromises()

    const banana = wrapper
      .findAll('.results button')
      .find((button) => button.text().includes('Banana'))!
    await banana.trigger('click')
    await wrapper.find('#picker-grams').setValue('120')
    await wrapper.find('button.primary').trigger('click')

    await vi.waitFor(async () => expect(await db.logEntries.count()).toBe(1))
    const [entry] = await db.logEntries.toArray()
    // Backdating is the view's job, not the picker's — the same contract
    // FoodForm has, so neither component knows about #61.
    expect(entry!.timestamp).toBe(localMiddayFromISODate(yesterday()))
    expect(entry!.items[0]).toMatchObject({ foodId: 'banana', grams: 120 })
  })

  it('logs a picked food once however quickly the button is pressed twice', async () => {
    // Spied before the view mounts: the store is a singleton per pinia, so
    // this is the same object LogView resolves, and it dies with the pinia
    // that beforeEach replaces.
    const store = useLogStore()
    vi.spyOn(store, 'logFood')

    const wrapper = await render()
    await optionNamed(wrapper, 'A food you have already').trigger('click')
    await flushPromises()

    const banana = wrapper
      .findAll('.results button')
      .find((button) => button.text().includes('Banana'))!
    await banana.trigger('click')
    await wrapper.find('#picker-grams').setValue('120')

    // FoodPicker keeps its chosen food and amount after emitting, so the guard
    // has to sit where the await is (#106).
    const button = wrapper.find('button.primary')
    button.trigger('click')
    button.trigger('click')
    await flushPromises()

    // Counting the calls, not the rows: both emits are synchronous, while a
    // row only lands after a real timer tick — so counting rows after a flush
    // called an unguarded double write a pass.
    expect(store.logFood).toHaveBeenCalledTimes(1)

    // Settle before the test ends: a row landing after the next test's
    // beforeEach has cleared the table turns up as that test's entry.
    await vi.waitFor(async () => expect(await db.logEntries.count()).toBe(1))
  })

  const stepOf = () => history.state?.rationStep ?? 0

  it('steps back through the day path one browser back at a time (#119)', async () => {
    const wrapper = await render()
    await openDays(wrapper)
    await optionNamed(wrapper, 'Build a day').trigger('click')
    await flushPromises()
    expect(stepOf()).toBe(2)

    history.back()
    await vi.waitFor(() => expect(optionNamed(wrapper, 'Build a day')).toBeDefined())
    expect(stepOf()).toBe(1)

    history.back()
    await vi.waitFor(() => expect(wrapper.find('.back').exists()).toBe(false))
    expect(stepOf()).toBe(0)
  })

  it('leaves no entries behind when finish() resets two levels at once (#119)', async () => {
    const wrapper = await render()
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Porridge').trigger('click')
    await flushPromises()
    expect(stepOf()).toBe(2)

    await buttonNamed(wrapper, 'Log meal').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('.back').exists()).toBe(false))
    await vi.waitFor(() => expect(stepOf()).toBe(0))
  })

  it('consumes the entry when a form is left by Back (#119)', async () => {
    const wrapper = await render()
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Build a meal').trigger('click')
    await flushPromises()
    expect(stepOf()).toBe(2)

    await buttonNamed(wrapper, '← Back to the meals').trigger('click')
    await vi.waitFor(() => expect(stepOf()).toBe(1))
    expect(optionNamed(wrapper, 'Build a meal')).toBeDefined()
  })

  it('logs a meal against today at the time of the write', async () => {
    const wrapper = await render()
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Porridge').trigger('click')
    await flushPromises()

    const before = Date.now()
    await buttonNamed(wrapper, 'Log meal').trigger('click')
    await vi.waitFor(async () => expect(await db.logEntries.count()).toBe(1))

    const [entry] = await db.logEntries.toArray()
    // Not a timestamp captured when the screen opened.
    expect(entry!.timestamp).toBeGreaterThanOrEqual(before)
    expect(entry!.timestamp).toBeLessThanOrEqual(Date.now())
  })

  it('logs a meal against a chosen earlier day', async () => {
    const wrapper = await render()
    await wrapper.find('#log-date').setValue(yesterday())
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Porridge').trigger('click')
    await flushPromises()

    await buttonNamed(wrapper, 'Log meal').trigger('click')
    await vi.waitFor(async () => expect(await db.logEntries.count()).toBe(1))

    const [entry] = await db.logEntries.toArray()
    // Midday on the named day: inside it whether the day is 23, 24 or 25 hours
    // long, so no §9 window can disagree about which day it belongs to.
    expect(entry!.timestamp).toBe(localMiddayFromISODate(yesterday()))
  })

  it('logs a hand-entered food against the chosen day', async () => {
    const wrapper = await render()
    await wrapper.find('#log-date').setValue(yesterday())
    await optionNamed(wrapper, 'A food by hand').trigger('click')
    await flushPromises()

    await wrapper.find('#food-name').setValue('Apple')
    await wrapper.find('#food-grams').setValue('150')
    await wrapper.find('#food-energy').setValue('52')
    await wrapper.find('form').trigger('submit')

    await vi.waitFor(async () => expect(await db.logEntries.count()).toBe(1))
    const [entry] = await db.logEntries.toArray()
    expect(entry!.timestamp).toBe(localMiddayFromISODate(yesterday()))
    expect(entry!.items[0]).toMatchObject({ grams: 150 })
  })

  it('clones a food and logs the copy against the chosen day', async () => {
    const wrapper = await render()
    await wrapper.find('#log-date').setValue(yesterday())
    await optionNamed(wrapper, 'A variation of a food').trigger('click')
    await flushPromises()

    // Pick a source, which prefills the form rather than logging anything.
    const banana = wrapper
      .findAll('.results button')
      .find((button) => button.text().includes('Banana'))!
    await banana.trigger('click')
    await flushPromises()

    expect((wrapper.find('#food-name').element as HTMLInputElement).value).toBe('Banana')
    expect((wrapper.find('#food-energy').element as HTMLInputElement).value).toBe('90')

    await wrapper.find('#food-name').setValue('Banana, dried')
    await wrapper.find('#food-energy').setValue('340')
    await wrapper.find('#food-grams').setValue('30')
    await wrapper.find('form').trigger('submit')

    await vi.waitFor(async () => expect(await db.logEntries.count()).toBe(1))
    const [entry] = await db.logEntries.toArray()
    expect(entry!.name).toBe('Banana, dried')
    expect(entry!.timestamp).toBe(localMiddayFromISODate(yesterday()))

    // A new food, and the seed it came from is untouched — seeds are never
    // stored at all (§13), so the clone is the only thing in the table.
    const stored = await db.foods.toArray()
    expect(stored).toHaveLength(1)
    expect(stored[0]!.id).not.toBe('banana')
    expect(stored[0]!.name).toBe('Banana, dried')
  })

  /**
   * #93: the variation form's third action stores a corrected food and logs
   * nothing. The amount belongs to the actions that log, so a blank one must not
   * stand in the way, and no entry may appear — a stray 1 g entry is what this
   * replaced.
   */
  describe('correcting a food without logging it (#93)', () => {
    const yoghurt = {
      id: 'yoghurt',
      name: 'Yoghurt',
      per100g: {
        energy: { value: 66, source: 'off-packaging' as const },
        fat: { value: 3.5, source: 'off-packaging' as const },
      },
    }

    const openYoghurt = async (wrapper: Awaited<ReturnType<typeof render>>) => {
      await optionNamed(wrapper, 'A variation of a food').trigger('click')
      await flushPromises()
      await wrapper
        .findAll('.results button')
        .find((button) => button.text().includes('Yoghurt'))!
        .trigger('click')
      await flushPromises()
    }

    const saveOnly = (wrapper: Awaited<ReturnType<typeof render>>) =>
      buttonNamed(wrapper, 'Update Yoghurt without logging')

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('stores the corrected food, with the amount left blank, and writes no entry', async () => {
      await db.foods.put({ ...yoghurt, updatedAt: 1 })
      const wrapper = await render()
      await openYoghurt(wrapper)

      await wrapper.find('#food-energy').setValue('70')
      expect(wrapper.find('#food-grams').element).toHaveProperty('value', '')
      await saveOnly(wrapper).trigger('click')
      await vi.waitFor(() => expect(wrapper.find('.confirmation').exists()).toBe(true))

      const stored = await db.foods.get('yoghurt')
      expect(stored!.per100g.energy).toEqual({ value: 70, source: 'user' })
      // Untouched figures keep their provenance.
      expect(stored!.per100g.fat).toEqual({ value: 3.5, source: 'off-packaging' })
      expect(await db.logEntries.count()).toBe(0)
    })

    it('leaves an entry already logged for that food exactly as it was', async () => {
      await db.foods.put({ ...yoghurt, updatedAt: 1 })
      const store = useLogStore()
      await store.logFood(yoghurt, 200)
      const [before] = await db.logEntries.toArray()

      const wrapper = await render()
      await openYoghurt(wrapper)
      await wrapper.find('#food-energy').setValue('700')
      await saveOnly(wrapper).trigger('click')
      await vi.waitFor(() => expect(wrapper.find('.confirmation').exists()).toBe(true))

      // Snapshotted at log time (§9): the stored food moved, the day did not.
      expect((await db.foods.get('yoghurt'))!.per100g.energy?.value).toBe(700)
      expect(await db.logEntries.toArray()).toEqual([before])
      expect(before!.totals.energy?.amount).toBeCloseTo(132, 6)
    })

    it('says a food was updated and that nothing was logged, and claims no intake', async () => {
      await db.foods.put({ ...yoghurt, updatedAt: 1 })
      const wrapper = await render()
      await openYoghurt(wrapper)
      await wrapper.find('#food-energy').setValue('70')
      await saveOnly(wrapper).trigger('click')
      await vi.waitFor(() => expect(wrapper.find('.confirmation').exists()).toBe(true))

      expect(wrapper.find('.confirmation').text()).toBe('Updated Yoghurt. Nothing was logged.')
      // No link to a day that gained nothing, and no prompt to back up a log that
      // did not change.
      expect(wrapper.find('.confirmation a').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Logged')
    })

    it('lands on the picker the food came from, one step back', async () => {
      await db.foods.put({ ...yoghurt, updatedAt: 1 })
      const wrapper = await render()
      await openYoghurt(wrapper)
      const before = stepOf()
      await wrapper.find('#food-energy').setValue('70')
      await saveOnly(wrapper).trigger('click')
      await vi.waitFor(() => expect(wrapper.find('#picker-query').exists()).toBe(true))

      // Where Back would have gone, with the corrected figure in the list.
      expect(wrapper.find('.back').text()).toBe('← Back to Log')
      expect(wrapper.find('.results').text()).toContain('70')
      await vi.waitFor(() => expect(stepOf()).toBe(before - 1))
    })

    it('is not offered for a food that ships with the app', async () => {
      const wrapper = await render()
      await optionNamed(wrapper, 'A variation of a food').trigger('click')
      await flushPromises()
      await wrapper
        .findAll('.results button')
        .find((button) => button.text().includes('Banana'))!
        .trigger('click')
      await flushPromises()

      expect(wrapper.text()).not.toContain('without logging')
    })

    it('still logs, and still needs an amount above zero, from the other two actions', async () => {
      await db.foods.put({ ...yoghurt, updatedAt: 1 })
      const wrapper = await render()
      await openYoghurt(wrapper)
      await wrapper.find('#food-energy').setValue('70')

      const updateAndLog = buttonNamed(wrapper, 'Update Yoghurt and log')
      for (const amount of ['', '0']) {
        await wrapper.find('#food-grams').setValue(amount)
        expect(updateAndLog.attributes('disabled')).toBeDefined()
        // Zero is a value, not a blank: refused for logging all the same, while
        // storing the food does not read it.
        expect(saveOnly(wrapper).attributes('disabled')).toBeUndefined()
      }
      await updateAndLog.trigger('click')
      expect(await db.logEntries.count()).toBe(0)

      await wrapper.find('#food-grams').setValue('150')
      await updateAndLog.trigger('click')
      await vi.waitFor(async () => expect(await db.logEntries.count()).toBe(1))

      const [entry] = await db.logEntries.toArray()
      expect(entry!.items[0]).toMatchObject({ foodId: 'yoghurt', grams: 150 })
      expect((await db.foods.get('yoghurt'))!.per100g.energy?.value).toBe(70)
      expect(wrapper.find('.confirmation').text()).toContain('Logged Yoghurt')
    })

    it('holds Back and the date disabled while the food is being stored, and still confirms it', async () => {
      await db.foods.put({ ...yoghurt, updatedAt: 1 })
      let release!: () => void
      const open = new Promise<void>((resolve) => (release = resolve))
      const store = useLogStore()
      const real = store.saveFood
      vi.spyOn(store, 'saveFood').mockImplementation(async (food) => {
        await open
        return real(food)
      })

      const wrapper = await render()
      await openYoghurt(wrapper)
      await wrapper.find('#food-energy').setValue('70')
      await saveOnly(wrapper).trigger('click')

      // Leaving would unmount the form, and the confirmation is set after the
      // write: the same race #117 closed for the template forms.
      expect(wrapper.find('.back').attributes('disabled')).toBeDefined()
      expect(wrapper.find('#log-date').attributes('disabled')).toBeDefined()

      release()
      await vi.waitFor(() => expect(wrapper.find('.confirmation').text()).toContain('Updated'))
      expect(wrapper.find('.back').attributes('disabled')).toBeUndefined()
      expect(wrapper.find('#log-date').attributes('disabled')).toBeUndefined()
    })

    describe('when the write fails', () => {
      const failing = async () => {
        await db.foods.put({ ...yoghurt, updatedAt: 1 })
        const store = useLogStore()
        vi.spyOn(store, 'saveFood').mockRejectedValue(new Error('quota'))

        const wrapper = await render()
        await openYoghurt(wrapper)
        await wrapper.find('#food-energy').setValue('70')
        await saveOnly(wrapper).trigger('click')
        await flushPromises()

        return wrapper
      }

      it('keeps the typed values and says the correction was not saved', async () => {
        const wrapper = await failing()

        expect((wrapper.find('#food-energy').element as HTMLInputElement).value).toBe('70')
        expect((wrapper.find('#food-name').element as HTMLInputElement).value).toBe('Yoghurt')
        expect(wrapper.findAll('.problem').map((problem) => problem.text())).toContain(
          'Could not save the correction. Try again.',
        )
      })

      it('stays on the form with no confirmation, and releases Back and the date', async () => {
        const wrapper = await failing()

        expect(wrapper.find('#picker-query').exists()).toBe(false)
        expect(wrapper.find('.confirmation').exists()).toBe(false)
        expect(wrapper.find('.back').attributes('disabled')).toBeUndefined()
        expect(wrapper.find('#log-date').attributes('disabled')).toBeUndefined()
        expect(await db.logEntries.count()).toBe(0)
        expect((await db.foods.get('yoghurt'))!.per100g.energy?.value).toBe(66)
      })

      it('lands as usual when the retry succeeds', async () => {
        const wrapper = await failing()
        vi.mocked(useLogStore().saveFood).mockRestore()

        await saveOnly(wrapper).trigger('click')
        await vi.waitFor(() => expect(wrapper.find('.confirmation').exists()).toBe(true))

        expect(wrapper.find('.confirmation').text()).toBe('Updated Yoghurt. Nothing was logged.')
        expect((await db.foods.get('yoghurt'))!.per100g.energy?.value).toBe(70)
      })
    })

    it('writes once however quickly the button is pressed twice', async () => {
      await db.foods.put({ ...yoghurt, updatedAt: 1 })
      const store = useLogStore()
      vi.spyOn(store, 'saveFood')

      const wrapper = await render()
      await openYoghurt(wrapper)
      await wrapper.find('#food-energy').setValue('70')
      const button = saveOnly(wrapper)
      button.trigger('click')
      button.trigger('click')
      await flushPromises()

      expect(store.saveFood).toHaveBeenCalledTimes(1)
    })
  })

  it('lists a stored meal template alongside the seeds', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    const wrapper = await render()

    // The view read SEED_TEMPLATES directly, so a template the user built was
    // unreachable — the same gap #40 closed for foods (#96).
    await openMeals(wrapper)

    expect(optionNamed(wrapper, 'Cheese sandwich')).toBeDefined()
    expect(optionNamed(wrapper, 'Cheese sandwich').text()).toContain('Yours')
    expect(optionNamed(wrapper, 'Porridge').text()).toContain('Comes with the app')
  })

  it('offers Edit on a meal the user built, not on one that ships', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    const wrapper = await render()
    await openMeals(wrapper)

    // A seed is corrected by a release, and a stored copy of one is shadowed
    // by it anyway (§13) — so offering to edit it would be a dead end.
    expect(labelled(wrapper, 'Edit Cheese sandwich')).toBeDefined()
    expect(labelled(wrapper, 'Edit Porridge')).toBeUndefined()
  })

  it("keeps a meal row's own actions inside its card, not beside it", async () => {
    // Regression guard for #121: Edit and Remove used to render as separate
    // pill buttons next to the row rather than inside it. Both now live in
    // one .row-actions group within the same .row-card as the row's own
    // button, so a future change can't silently pull them back out.
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    const wrapper = await render()
    await openMeals(wrapper)

    const card = wrapper.findAll('.row-card').find((row) => row.text().includes('Cheese sandwich'))!
    const actions = card.find('.row-actions')
    expect(actions.exists()).toBe(true)
    expect(actions.findAll('button').map((b) => b.attributes('aria-label'))).toEqual([
      'Edit Cheese sandwich',
      'Remove Cheese sandwich',
    ])
  })

  it('gives a seed meal a card of its own with no actions in it', async () => {
    const wrapper = await render()
    await openMeals(wrapper)

    // A seed is corrected by a release, so it has nothing to edit or remove
    // (§13) — but it still reads as the same card shape as a stored meal,
    // not as a bare button, and leaves no empty actions group behind.
    const card = wrapper.findAll('.row-card').find((row) => row.text().includes('Porridge'))!
    expect(card.exists()).toBe(true)
    expect(card.find('.row-actions').exists()).toBe(false)
  })

  it("keeps a day row's own actions inside its card, not beside it", async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)

    const card = wrapper.findAll('.row-card').find((row) => row.text().includes('Workday'))!
    const actions = card.find('.row-actions')
    expect(actions.exists()).toBe(true)
    expect(actions.findAll('button').map((b) => b.attributes('aria-label'))).toEqual([
      'Edit Workday',
      'Copy Workday',
      'Remove Workday',
    ])
  })

  it('corrects a saved meal in place and lands back on the meals', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    const wrapper = await render()
    await openMeals(wrapper)
    await labelled(wrapper, 'Edit Cheese sandwich').trigger('click')
    await flushPromises()

    await wrapper.find('#slot-0-grams').setValue('95')
    await buttonNamed(wrapper, 'Save the changes').trigger('click')
    await vi.waitFor(() => expect(optionNamed(wrapper, 'Cheese sandwich')).toBeDefined())

    // Correcting an amount is not a step towards eating it, so the builder
    // would read as though the fix had logged something (#101).
    expect(wrapper.text()).not.toContain('Log meal')
    const stored = await db.mealTemplates.toArray()
    expect(stored).toHaveLength(1)
    expect(stored[0]!.slots[0]!.defaultGrams).toBe(95)
    expect(stored[0]!.slots[0]!.id).toBe('bread')
  })

  it('corrects a saved day in place and lands back on the days', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)
    await labelled(wrapper, 'Edit Workday').trigger('click')
    await flushPromises()

    await wrapper.find('#day-name').setValue('Office day')
    await buttonNamed(wrapper, 'Save the changes').trigger('click')
    await vi.waitFor(() => expect(optionNamed(wrapper, 'Office day')).toBeDefined())

    expect(wrapper.text()).not.toContain('Meal 1 of 1')
    const days = await db.dayTemplates.toArray()
    expect(days).toHaveLength(1)
    expect(days[0]).toMatchObject({ id: 'workday', name: 'Office day' })
  })

  it('requires a second tap before removing a saved meal', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    const wrapper = await render()
    await openMeals(wrapper)
    await labelled(wrapper, 'Remove Cheese sandwich').trigger('click')

    // A template can be the only definition a day's slot falls back to, so
    // the first tap only arms it (#101).
    expect(await db.mealTemplates.count()).toBe(1)
    expect(wrapper.text()).toContain('Remove Cheese sandwich?')

    await labelled(wrapper, 'Cancel removing Cheese sandwich').trigger('click')
    expect(optionNamed(wrapper, 'Cheese sandwich')).toBeDefined()
    expect(await db.mealTemplates.count()).toBe(1)
  })

  it('removes a saved meal on the second tap', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    const wrapper = await render()
    await openMeals(wrapper)
    await labelled(wrapper, 'Remove Cheese sandwich').trigger('click')
    await labelled(wrapper, 'Remove Cheese sandwich').trigger('click')

    await vi.waitFor(() => expect(optionNamed(wrapper, 'Cheese sandwich')).toBeUndefined())
    expect(await db.mealTemplates.count()).toBe(0)
  })

  it('arms only the row that was tapped, with more than one meal saved', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    await mealTemplates.put({
      id: 'wrap',
      name: 'Tortilla wrap',
      slots: [
        {
          id: 'shell',
          label: 'Shell',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 60,
        },
      ],
    })
    const wrapper = await render()
    await openMeals(wrapper)
    await labelled(wrapper, 'Remove Tortilla wrap').trigger('click')

    // Two rows can carry the exact same visible "Remove" text; only the
    // aria-label says which one is armed (#112).
    expect(wrapper.text()).toContain('Remove Tortilla wrap?')
    expect(labelled(wrapper, 'Remove Cheese sandwich')).toBeDefined()
    expect(labelled(wrapper, 'Edit Cheese sandwich')).toBeDefined()

    await labelled(wrapper, 'Cancel removing Tortilla wrap').trigger('click')
    await labelled(wrapper, 'Remove Cheese sandwich').trigger('click')

    expect(wrapper.text()).toContain('Remove Cheese sandwich?')
    expect(labelled(wrapper, 'Remove Tortilla wrap')).toBeDefined()
  })

  it('does not stay armed after leaving the meals list without cancelling', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    const wrapper = await render()
    await openMeals(wrapper)
    await labelled(wrapper, 'Remove Cheese sandwich').trigger('click')
    expect(wrapper.text()).toContain('Remove Cheese sandwich?')

    // Left by the top-level back button, not by this row's own Cancel.
    await buttonNamed(wrapper, '← Back to Log').trigger('click')
    await openMeals(wrapper)

    // Coming back should show the ordinary row — a tap here landed on
    // whatever this button now is, not a fresh Remove (#112).
    expect(wrapper.text()).not.toContain('Remove Cheese sandwich?')
    expect(labelled(wrapper, 'Remove Cheese sandwich')).toBeDefined()
  })

  it('clears an armed removal when a different meal is edited and saved', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    await mealTemplates.put({
      id: 'wrap',
      name: 'Tortilla wrap',
      slots: [
        {
          id: 'shell',
          label: 'Shell',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 60,
        },
      ],
    })
    const wrapper = await render()
    await openMeals(wrapper)
    await labelled(wrapper, 'Remove Cheese sandwich').trigger('click')

    // A totally unrelated round trip through the list — edit Tortilla wrap,
    // save it — used to leave Cheese sandwich armed for whoever came back.
    await labelled(wrapper, 'Edit Tortilla wrap').trigger('click')
    await flushPromises()
    await buttonNamed(wrapper, 'Save the changes').trigger('click')
    await vi.waitFor(() => expect(optionNamed(wrapper, 'Tortilla wrap')).toBeDefined())

    expect(wrapper.text()).not.toContain('Remove Cheese sandwich?')
  })

  it('names the days that still use a meal before it is removed', async () => {
    await mealTemplates.put({
      id: 'lunch',
      name: 'Cheese sandwich',
      slots: [
        {
          id: 'bread',
          label: 'Bread',
          kind: 'fixed',
          options: ['oats'],
          defaultOptionId: 'oats',
          defaultGrams: 80,
        },
      ],
    })
    await dayTemplates.put({
      id: 'workday',
      name: 'Workday',
      mealTemplateIds: ['porridge', 'lunch'],
    })
    const wrapper = await render()
    await openMeals(wrapper)
    await labelled(wrapper, 'Remove Cheese sandwich').trigger('click')

    // resolveDayTemplate already reports this gap at run time (§3); saying it
    // here means it is seen before the meal is gone, not after.
    expect(wrapper.text()).toContain('1 day(s) still name it — Workday')
  })

  it('offers no Edit or Remove on a meal that ships with the app', async () => {
    const wrapper = await render()
    await openMeals(wrapper)

    expect(labelled(wrapper, 'Edit Porridge')).toBeUndefined()
    expect(labelled(wrapper, 'Remove Porridge')).toBeUndefined()
  })

  it('requires a second tap before removing a saved day', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)
    await labelled(wrapper, 'Remove Workday').trigger('click')

    expect(await db.dayTemplates.count()).toBe(1)
    expect(wrapper.text()).toContain('Remove Workday?')

    await labelled(wrapper, 'Cancel removing Workday').trigger('click')
    expect(optionNamed(wrapper, 'Workday')).toBeDefined()
  })

  it('removes a saved day on the second tap, leaving its meals alone', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)
    await labelled(wrapper, 'Remove Workday').trigger('click')
    await labelled(wrapper, 'Remove Workday').trigger('click')

    await vi.waitFor(async () => expect(await db.dayTemplates.count()).toBe(0))
    // A day names meals by id; removing it must not touch what it named.
    expect(await db.mealTemplates.count()).toBe(0)
  })

  it('does not stay armed after leaving the days list without cancelling', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)
    await labelled(wrapper, 'Remove Workday').trigger('click')
    expect(wrapper.text()).toContain('Remove Workday?')

    await buttonNamed(wrapper, '← Back to Log').trigger('click')
    await openDays(wrapper)

    expect(wrapper.text()).not.toContain('Remove Workday?')
    expect(labelled(wrapper, 'Remove Workday')).toBeDefined()
  })

  it('goes from building a meal straight into logging it', async () => {
    const wrapper = await render()
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Build a meal').trigger('click')
    await flushPromises()

    await wrapper.find('#template-name').setValue('Second breakfast')
    await wrapper.find('#slot-0-label').setValue('Base')
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Add a food')!
      .trigger('click')
    await flushPromises()
    await wrapper
      .findAll('.results button')
      .find((b) => b.text().includes('Banana'))!
      .trigger('click')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Save the meal')!
      .trigger('click')
    await flushPromises()
    // Thrice: the save reads the stored row, then writes, and the handler then awaits a re-read
    // of the list before switching the view.
    await flushPromises()
    await flushPromises()

    // Someone describing a meal is describing it because they are eating it;
    // sending them back to the list would make them find it again.
    expect(await db.mealTemplates.count()).toBe(1)
    expect(wrapper.text()).toContain('Log meal')
  })

  it('says when the date is not today', async () => {
    const wrapper = await render()
    expect(wrapper.text()).not.toContain('not today')

    await wrapper.find('#log-date').setValue(yesterday())

    // Backdating is deliberate, so it is stated rather than left to be noticed
    // in the log afterwards.
    expect(wrapper.text()).toContain(`Logging against ${yesterday()}`)
  })

  it('refuses to log at all without a usable date', async () => {
    const wrapper = await render()

    await wrapper.find('#log-date').setValue('')

    // A cleared field must block the write rather than fall back to a day the
    // user did not choose.
    expect(wrapper.text()).toContain('Pick a date before logging')
    expect(wrapper.find('.options').exists()).toBe(false)
  })

  it('confirms what was logged and against which day', async () => {
    const wrapper = await render()
    await wrapper.find('#log-date').setValue(yesterday())
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Porridge').trigger('click')
    await flushPromises()

    await buttonNamed(wrapper, 'Log meal').trigger('click')

    await vi.waitFor(() => expect(wrapper.text()).toContain('Logged Porridge'))
    expect(wrapper.text()).toContain(yesterday())
    expect(wrapper.find('.confirmation a').attributes('href')).toBe('/')
  })

  it('returns to the list with the date intact, so a second meal is one tap away', async () => {
    const wrapper = await render()
    await wrapper.find('#log-date').setValue(yesterday())
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Porridge').trigger('click')
    await flushPromises()
    await buttonNamed(wrapper, 'Log meal').trigger('click')

    await vi.waitFor(() => expect(wrapper.find('.options').exists()).toBe(true))
    // Backfilling a day means logging several meals against it in a row.
    expect((wrapper.find('#log-date').element as HTMLInputElement).value).toBe(yesterday())
  })

  describe('the back control at each surface (#95)', () => {
    /**
     * One way out per surface, above the card in the same place and style, named
     * for where it lands — what leaving abandons. #118 had flattened the labels
     * to "← Back" because six different strings for one pattern read as noise;
     * they are one string again here, computed from `parentOf` in one place, so
     * they cannot disagree with where the button actually goes.
     */
    type Wrapper = Awaited<ReturnType<typeof render>>

    const top = '← Back to Log'
    const backs = (wrapper: Wrapper) => wrapper.findAll('.back')

    const surfaces: Array<{
      name: string
      open: (wrapper: Wrapper) => Promise<void>
      label: string
      /** What the one step back lands on: its label, or undefined at the top. */
      then: string | undefined
    }> = [
      { name: 'the meals', open: openMeals, label: top, then: undefined },
      {
        name: 'a meal to log',
        open: async (wrapper) => {
          await openMeals(wrapper)
          await optionNamed(wrapper, 'Porridge').trigger('click')
        },
        label: '← Back to the meals',
        then: top,
      },
      {
        name: 'the meal form',
        open: async (wrapper) => {
          await openMeals(wrapper)
          await optionNamed(wrapper, 'Build a meal').trigger('click')
        },
        label: '← Back to the meals',
        then: top,
      },
      { name: 'the days', open: openDays, label: top, then: undefined },
      {
        name: 'a day being run',
        open: async (wrapper) => {
          await openDays(wrapper)
          await optionNamed(wrapper, 'Workday').trigger('click')
        },
        label: '← Back to the days',
        then: top,
      },
      {
        name: 'the day form',
        open: async (wrapper) => {
          await openDays(wrapper)
          await optionNamed(wrapper, 'Build a day').trigger('click')
        },
        label: '← Back to the days',
        then: top,
      },
      {
        name: 'the picker for a saved food',
        open: async (wrapper) => {
          await optionNamed(wrapper, 'A food you have already').trigger('click')
        },
        label: top,
        then: undefined,
      },
      {
        name: 'the picker for a variation',
        open: async (wrapper) => {
          await optionNamed(wrapper, 'A variation of a food').trigger('click')
        },
        label: top,
        then: undefined,
      },
      {
        name: 'the form for a variation',
        open: async (wrapper) => {
          await optionNamed(wrapper, 'A variation of a food').trigger('click')
          await flushPromises()
          await wrapper
            .findAll('.results button')
            .find((button) => button.text().includes('Banana'))!
            .trigger('click')
        },
        label: '← Back to the foods',
        then: top,
      },
      {
        name: 'the form for a food by hand',
        open: async (wrapper) => {
          await optionNamed(wrapper, 'A food by hand').trigger('click')
        },
        label: top,
        then: undefined,
      },
      {
        name: 'the barcode scanner',
        open: async (wrapper) => {
          await optionNamed(wrapper, 'A food with a barcode').trigger('click')
        },
        label: top,
        then: undefined,
      },
    ]

    it.each(surfaces)('offers one back at $name, named for where it goes', async (surface) => {
      await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
      const wrapper = await render()
      await surface.open(wrapper)
      await flushPromises()

      expect(backs(wrapper).map((back) => back.text())).toEqual([surface.label])
      // Nor a Cancel beside the submit doing the same thing under another name.
      expect(buttonNamed(wrapper, 'Cancel')).toBeUndefined()

      // The same function the gesture goes through, so button and gesture land
      // on the same step and leave the same history behind (#119).
      const before = stepOf()
      await backs(wrapper)[0]!.trigger('click')
      await flushPromises()

      expect(backs(wrapper).map((back) => back.text())).toEqual(
        surface.then === undefined ? [] : [surface.then],
      )
      await vi.waitFor(() => expect(stepOf()).toBe(before - 1))
    })

    it('agrees with the gesture about where each back goes', async () => {
      await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
      const wrapper = await render()
      await openMeals(wrapper)
      await optionNamed(wrapper, 'Build a meal').trigger('click')
      await flushPromises()
      expect(backs(wrapper)[0]!.text()).toBe('← Back to the meals')

      history.back()
      await vi.waitFor(() => expect(wrapper.find('#template-name').exists()).toBe(false))

      // Where the label said it would land.
      expect(optionNamed(wrapper, 'Build a meal')).toBeDefined()
      expect(backs(wrapper)[0]!.text()).toBe(top)
    })
  })

  it('steps back to the meals rather than out of them', async () => {
    const wrapper = await render()
    await openMeals(wrapper)
    await optionNamed(wrapper, 'Porridge').trigger('click')

    // One step out, not two. With the meals behind an entry of their own, a
    // single coarse back button discarded both (#98).
    await buttonNamed(wrapper, '← Back to the meals').trigger('click')

    expect(optionNamed(wrapper, 'Porridge')).toBeDefined()
    expect(optionNamed(wrapper, 'A food by hand')).toBeUndefined()
    expect(await db.logEntries.count()).toBe(0)
  })

  it('steps back from a variation to the picker, not out of the flow', async () => {
    const wrapper = await render()
    await optionNamed(wrapper, 'A variation of a food').trigger('click')
    await flushPromises()

    await wrapper
      .findAll('.results button')
      .find((button) => button.text().includes('Banana'))!
      .trigger('click')
    await flushPromises()

    // Picking the wrong source used to mean going out to the options and
    // losing everything typed — there was no step back at all (#95).
    await buttonNamed(wrapper, '← Back to the foods').trigger('click')
    await flushPromises()

    expect(wrapper.find('#picker-query').exists()).toBe(true)
  })

  it('leaves the options entirely from the top of a flow', async () => {
    const wrapper = await render()
    await optionNamed(wrapper, 'A food by hand').trigger('click')

    await buttonNamed(wrapper, '← Back to Log').trigger('click')

    expect(optionNamed(wrapper, 'A meal')).toBeDefined()
    expect(await db.logEntries.count()).toBe(0)
  })

  it('runs a saved day meal by meal, against the chosen date', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await wrapper.find('#log-date').setValue(yesterday())
    await openDays(wrapper)

    expect(optionNamed(wrapper, 'Workday').text()).toContain('1 meal(s)')
    await optionNamed(wrapper, 'Workday').trigger('click')
    await flushPromises()

    await buttonNamed(wrapper, 'Log meal').trigger('click')
    await vi.waitFor(async () => expect(await db.logEntries.count()).toBe(1))

    // A day is a shortcut through repetitive logging, not a second way of
    // writing entries: the meal went through the ordinary builder and the
    // date came from the log screen as it does everywhere else (#52, #61).
    const [entry] = await db.logEntries.toArray()
    expect(entry!.name).toBe('Porridge')
    expect(entry!.timestamp).toBe(localMiddayFromISODate(yesterday()))
  })

  it('confirms how much of the day was logged, not that the day was logged', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)
    await optionNamed(wrapper, 'Workday').trigger('click')
    await flushPromises()

    await buttonNamed(wrapper, 'Log meal').trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Logged 1 of 1'))

    await buttonNamed(wrapper, 'Done').trigger('click')

    // A day whose lunch was skipped did not log the day, and the confirmation
    // says which day it landed on, as every other path here does (#61).
    expect(wrapper.find('.confirmation').text()).toContain('Logged 1 meal(s) from Workday')
    expect(wrapper.find('.confirmation').text()).toContain(toISODate())
    // Back among the options, so the next thing eaten is one tap away.
    expect(optionNamed(wrapper, 'A usual day')).toBeDefined()
  })

  it('says nothing was logged when every meal of a day was skipped', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)
    await optionNamed(wrapper, 'Workday').trigger('click')
    await flushPromises()

    await buttonNamed(wrapper, 'Skip this meal').trigger('click')
    await buttonNamed(wrapper, 'Done').trigger('click')

    // "Logged 0 meal(s)" over an empty write claims intake that was never
    // recorded (§3).
    expect(wrapper.find('.confirmation').text()).toBe('Nothing logged from Workday.')
    expect(wrapper.find('.confirmation a').exists()).toBe(false)
    expect(await db.logEntries.count()).toBe(0)
  })

  it('goes from building a day straight into running it', async () => {
    const wrapper = await render()
    await openDays(wrapper)
    await optionNamed(wrapper, 'Build a day').trigger('click')
    await flushPromises()

    await wrapper.find('#day-name').setValue('Workday')
    await wrapper.find('#day-add-meal').setValue('porridge')
    await buttonNamed(wrapper, 'Add meal').trigger('click')
    await buttonNamed(wrapper, 'Save the day').trigger('click')
    await flushPromises()
    // Thrice: the save reads the stored row, then writes, and the handler then awaits a re-read
    // of the list before switching the view.
    await flushPromises()
    await flushPromises()

    expect(await db.dayTemplates.count()).toBe(1)
    expect(wrapper.text()).toContain('Meal 1 of 1')
  })

  it('copies a day into a new one rather than editing it', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)

    await wrapper
      .findAll('button')
      .find((button) => button.attributes('aria-label') === 'Copy Workday')!
      .trigger('click')
    await flushPromises()

    // "Like my workday, but" is how the second one gets made (#52).
    expect((wrapper.find('#day-name').element as HTMLInputElement).value).toBe('Workday (copy)')

    await buttonNamed(wrapper, 'Save the day').trigger('click')
    await flushPromises()
    await flushPromises()

    const stored = await db.dayTemplates.toArray()
    expect(stored.map((day) => day.name).sort()).toEqual(['Workday', 'Workday (copy)'])
  })

  it('steps back from a running day to the other days', async () => {
    await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
    const wrapper = await render()
    await openDays(wrapper)
    await optionNamed(wrapper, 'Workday').trigger('click')
    await flushPromises()

    await buttonNamed(wrapper, '← Back to the days').trigger('click')

    // One step out, as everywhere else on this screen (#98, #95).
    expect(optionNamed(wrapper, 'Workday')).toBeDefined()
    expect(optionNamed(wrapper, 'A food by hand')).toBeUndefined()
    expect(await db.logEntries.count()).toBe(0)
  })

  describe('a write that is still in flight (#117)', () => {
    /**
     * Leaving a branch unmounts the child that is writing, and Vue never
     * delivers an emit from an unmounted instance — so the write lands but
     * `logged`/`saved`/`updated` is lost. Each branch holds every way out
     * disabled instead; these hold the write open to look at that window.
     */
    const gate = () => {
      let release!: () => void
      const open = new Promise<void>((resolve) => (release = resolve))

      return { open, release }
    }

    const disabled = (wrapper: Awaited<ReturnType<typeof render>>, selector: string) =>
      wrapper.find(selector).attributes('disabled') !== undefined

    const startPorridge = async (wrapper: Awaited<ReturnType<typeof render>>) => {
      await openMeals(wrapper)
      await optionNamed(wrapper, 'Porridge').trigger('click')
      await flushPromises()
    }

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('holds Back and the date disabled while a meal is being logged, and still confirms it', async () => {
      const pending = gate()
      const store = useLogStore()
      const real = store.logMeal
      vi.spyOn(store, 'logMeal').mockImplementation(async (entry) => {
        await pending.open
        return real(entry)
      })

      const wrapper = await render()
      await startPorridge(wrapper)
      await buttonNamed(wrapper, 'Log meal').trigger('click')

      expect(disabled(wrapper, '.back')).toBe(true)
      expect(disabled(wrapper, '#log-date')).toBe(true)

      pending.release()
      await vi.waitFor(() => expect(wrapper.text()).toContain('Logged Porridge'))
      expect(await db.logEntries.count()).toBe(1)
    })

    it('does not leave Back disabled when the screen is left by a native back mid-write', async () => {
      const pending = gate()
      const store = useLogStore()
      const real = store.logMeal
      vi.spyOn(store, 'logMeal').mockImplementation(async (entry) => {
        await pending.open
        return real(entry)
      })

      const wrapper = await render()
      await startPorridge(wrapper)
      await buttonNamed(wrapper, 'Log meal').trigger('click')
      expect(disabled(wrapper, '.back')).toBe(true)

      // A gesture cannot be disabled. The builder goes with it, and its own
      // `busy: false` is dropped as well, so the view has to clear the flag.
      history.back()
      await vi.waitFor(() => expect(wrapper.text()).not.toContain('Log meal'))
      expect(disabled(wrapper, '.back')).toBe(false)
      expect(disabled(wrapper, '#log-date')).toBe(false)

      pending.release()
      await flushPromises()
    })

    describe('a meal logged inside a day run (#163)', () => {
      const startWorkday = async (wrapper: Awaited<ReturnType<typeof render>>) => {
        await openDays(wrapper)
        await optionNamed(wrapper, 'Workday').trigger('click')
        await flushPromises()
      }

      const holdLogMeal = () => {
        const pending = gate()
        const store = useLogStore()
        const real = store.logMeal
        vi.spyOn(store, 'logMeal').mockImplementation(async (entry) => {
          await pending.open
          return real(entry)
        })

        return pending
      }

      it('holds Back and the date disabled for the write, and still counts the meal', async () => {
        await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
        const pending = holdLogMeal()

        const wrapper = await render()
        await startWorkday(wrapper)
        await buttonNamed(wrapper, 'Log meal').trigger('click')

        // The runner reports to the view like every other branch does; before
        // it did, Back stayed live and leaving unmounted the runner before the
        // builder's `logged` reached it.
        expect(disabled(wrapper, '.back')).toBe(true)
        expect(disabled(wrapper, '#log-date')).toBe(true)

        pending.release()
        await vi.waitFor(() => expect(wrapper.text()).toContain('Logged 1 of 1'))
        expect(await db.logEntries.count()).toBe(1)
        expect(disabled(wrapper, '.back')).toBe(false)
        expect(disabled(wrapper, '#log-date')).toBe(false)
      })

      it('frees Back between meals, and holds it again for the next write', async () => {
        await dayTemplates.put({
          id: 'workday',
          name: 'Workday',
          mealTemplateIds: ['porridge', 'porridge'],
        })

        const wrapper = await render()
        await startWorkday(wrapper)
        await buttonNamed(wrapper, 'Log meal').trigger('click')
        await vi.waitFor(() => expect(wrapper.text()).toContain('Meal 2 of 2'))
        await flushPromises()
        // Not stuck from the first write: the builder keyed away right after
        // emitting `logged`, and its `busy: false` has to have got through.
        expect(disabled(wrapper, '.back')).toBe(false)

        const pending = holdLogMeal()
        await buttonNamed(wrapper, 'Log meal').trigger('click')
        expect(disabled(wrapper, '.back')).toBe(true)

        pending.release()
        await vi.waitFor(() => expect(wrapper.text()).toContain('Logged 2 of 2'))
        expect(disabled(wrapper, '.back')).toBe(false)
      })

      it('does not leave Back disabled when the run is left by a native back mid-write', async () => {
        await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
        const pending = holdLogMeal()

        const wrapper = await render()
        await startWorkday(wrapper)
        await buttonNamed(wrapper, 'Log meal').trigger('click')
        expect(disabled(wrapper, '.back')).toBe(true)

        // A gesture cannot be disabled. The runner goes with it, and so does
        // the builder's `busy: false`, so the view has to clear the flag itself.
        history.back()
        await vi.waitFor(() => expect(wrapper.text()).not.toContain('Log meal'))
        expect(disabled(wrapper, '.back')).toBe(false)
        expect(disabled(wrapper, '#log-date')).toBe(false)

        pending.release()
        await flushPromises()
      })
    })

    it('holds Back and the date disabled while a corrected meal is being saved', async () => {
      await mealTemplates.put({
        id: 'lunch',
        name: 'Cheese sandwich',
        slots: [
          {
            id: 'bread',
            label: 'Bread',
            kind: 'fixed',
            options: ['oats'],
            defaultOptionId: 'oats',
            defaultGrams: 80,
          },
        ],
      })
      const pending = gate()
      const real = mealTemplates.put
      vi.spyOn(mealTemplates, 'put').mockImplementation(async (template) => {
        await pending.open
        return real(template)
      })

      const wrapper = await render()
      await openMeals(wrapper)
      await labelled(wrapper, 'Edit Cheese sandwich').trigger('click')
      await flushPromises()

      // Armed once the form is open, so only the reload after the save is held.
      const reload = gate()
      const realList = mealTemplates.list
      const listing = vi.spyOn(mealTemplates, 'list').mockImplementation(async () => {
        await reload.open
        return realList()
      })

      await wrapper.find('#template-name').setValue('Cheese toastie')
      await buttonNamed(wrapper, 'Save the changes').trigger('click')

      expect(disabled(wrapper, '.back')).toBe(true)
      expect(disabled(wrapper, '#log-date')).toBe(true)

      // The write has landed and the list is still being read. The form is
      // on screen, and the ways out must still be shut: a Back tapped here
      // would be overridden when the reload finishes.
      pending.release()
      await vi.waitFor(() => expect(listing).toHaveBeenCalled())
      await flushPromises()
      expect(wrapper.find('#template-name').exists()).toBe(true)
      expect(disabled(wrapper, '.back')).toBe(true)
      expect(disabled(wrapper, '#log-date')).toBe(true)

      reload.release()
      // The list reloads from the write that was in flight, rather than
      // showing the row as it was before it.
      await vi.waitFor(() => expect(optionNamed(wrapper, 'Cheese toastie')).toBeDefined())
      expect(wrapper.find('#template-name').exists()).toBe(false)
      expect(disabled(wrapper, '.back')).toBe(false)
      expect(disabled(wrapper, '#log-date')).toBe(false)
    })

    it('holds Back and the date disabled while a corrected day is being saved', async () => {
      await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
      const pending = gate()
      const real = dayTemplates.put
      vi.spyOn(dayTemplates, 'put').mockImplementation(async (template) => {
        await pending.open
        return real(template)
      })

      const wrapper = await render()
      await openDays(wrapper)
      await labelled(wrapper, 'Edit Workday').trigger('click')
      await flushPromises()

      const reload = gate()
      const realList = dayTemplates.list
      const listing = vi.spyOn(dayTemplates, 'list').mockImplementation(async () => {
        await reload.open
        return realList()
      })

      await wrapper.find('#day-name').setValue('Office day')
      await buttonNamed(wrapper, 'Save the changes').trigger('click')

      expect(disabled(wrapper, '.back')).toBe(true)
      expect(disabled(wrapper, '#log-date')).toBe(true)

      // Same window as for a meal: written, reloading, form still showing.
      pending.release()
      await vi.waitFor(() => expect(listing).toHaveBeenCalled())
      await flushPromises()
      expect(wrapper.find('#day-name').exists()).toBe(true)
      expect(disabled(wrapper, '.back')).toBe(true)
      expect(disabled(wrapper, '#log-date')).toBe(true)

      reload.release()
      await vi.waitFor(() => expect(optionNamed(wrapper, 'Office day')).toBeDefined())
      expect(wrapper.find('#day-name').exists()).toBe(false)
      expect(disabled(wrapper, '.back')).toBe(false)
      expect(disabled(wrapper, '#log-date')).toBe(false)
    })

    it('does not leave Back disabled when the reload after a save fails', async () => {
      await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })

      const wrapper = await render()
      await openDays(wrapper)
      await labelled(wrapper, 'Edit Workday').trigger('click')
      await flushPromises()

      vi.spyOn(dayTemplates, 'list').mockRejectedValue(new Error('read failed'))
      await wrapper.find('#day-name').setValue('Office day')
      // The rejection surfaces through Vue's error handling; only the flag is
      // under test, so it is swallowed rather than failing the run.
      wrapper.vm.$.appContext.config.errorHandler = () => {}
      await buttonNamed(wrapper, 'Save the changes').trigger('click')

      // The write lands first, then the reload rejects and the flag is released.
      await vi.waitFor(async () =>
        expect((await db.dayTemplates.get('workday'))?.name).toBe('Office day'),
      )
      await vi.waitFor(() => expect(disabled(wrapper, '.back')).toBe(false))
      expect(disabled(wrapper, '#log-date')).toBe(false)
      expect(wrapper.find('#day-name').exists()).toBe(true)
    })
  })

  describe('steps inside a form (#130)', () => {
    /**
     * The food pickers inside the day and meal forms are steps of the same
     * stack as everything else in this view. A native back used to be read as
     * "leave the form" and threw the unsaved work away, while the in-form Back
     * only returned to the form; now both are one step.
     */
    type Wrapper = Awaited<ReturnType<typeof render>>

    const inputValue = (wrapper: Wrapper, selector: string) =>
      (wrapper.find(selector).element as HTMLInputElement).value

    /** Chooses a food by name in whichever picker is showing. */
    const chooseFood = async (wrapper: Wrapper, name: string) => {
      await wrapper
        .findAll('.results button')
        .find((button) => button.text().includes(name))!
        .trigger('click')
      await flushPromises()
    }

    describe('the day form', () => {
      const startDay = async (wrapper: Wrapper) => {
        await openDays(wrapper)
        await optionNamed(wrapper, 'Build a day').trigger('click')
        await flushPromises()
        await wrapper.find('#day-name').setValue('Snack day')
        await buttonNamed(wrapper, 'Add meal').trigger('click')
        await flushPromises()
      }

      const openSingle = async (wrapper: Wrapper) => {
        await buttonNamed(wrapper, 'Add a single food').trigger('click')
        await flushPromises()
      }

      /** What the day held before the sub-step opened. */
      const expectDayIntact = (wrapper: Wrapper) => {
        expect(inputValue(wrapper, '#day-name')).toBe('Snack day')
        expect(wrapper.findAll('.meal-name')).toHaveLength(1)
      }

      const leftTheForm = async (wrapper: Wrapper) => {
        await vi.waitFor(() => expect(wrapper.find('#day-name').exists()).toBe(false))
        expect(optionNamed(wrapper, 'Build a day')).toBeDefined()
      }

      it('returns to the day, name and meals intact, on a native back, and a second back leaves it', async () => {
        const wrapper = await render()
        await startDay(wrapper)
        expect(stepOf()).toBe(2)

        await openSingle(wrapper)
        expect(wrapper.find('#day-name').exists()).toBe(false)
        expect(stepOf()).toBe(3)

        history.back()
        await vi.waitFor(() => expect(wrapper.find('#day-name').exists()).toBe(true))
        expectDayIntact(wrapper)
        expect(stepOf()).toBe(2)

        history.back()
        await leftTheForm(wrapper)
        expect(stepOf()).toBe(1)
      })

      it('does the same from the amount step', async () => {
        const wrapper = await render()
        await startDay(wrapper)
        await openSingle(wrapper)
        await chooseFood(wrapper, 'Banana')
        expect(wrapper.find('#single-grams').exists()).toBe(true)

        history.back()
        await vi.waitFor(() => expect(wrapper.find('#day-name').exists()).toBe(true))
        expectDayIntact(wrapper)
        expect(wrapper.find('#single-grams').exists()).toBe(false)
      })

      it('gives the same result from the Back button as from the gesture', async () => {
        const wrapper = await render()
        await startDay(wrapper)
        await openSingle(wrapper)

        // One control, not the view's and the form's both: they did the same
        // thing, and two of them at the top of one card read as two choices.
        expect(wrapper.findAll('.back').map((back) => back.text())).toEqual(['← Back to the day'])
        expect(wrapper.findAll('button').filter((b) => b.text().startsWith('←'))).toHaveLength(1)

        await buttonNamed(wrapper, '← Back to the day').trigger('click')
        await flushPromises()
        expect(wrapper.find('#day-name').exists()).toBe(true)
        expectDayIntact(wrapper)
        await vi.waitFor(() => expect(stepOf()).toBe(2))

        history.back()
        await leftTheForm(wrapper)
        expect(stepOf()).toBe(1)
      })

      it('names the way out of the amount step for the day too', async () => {
        const wrapper = await render()
        await startDay(wrapper)
        await openSingle(wrapper)
        await chooseFood(wrapper, 'Banana')

        // Past the picker, still one step from the day (#130).
        expect(wrapper.findAll('.back').map((back) => back.text())).toEqual(['← Back to the day'])
      })

      it('lands in the day with the food added, and leaves no phantom step behind', async () => {
        const wrapper = await render()
        await startDay(wrapper)
        await openSingle(wrapper)
        await chooseFood(wrapper, 'Banana')
        await wrapper.find('#single-grams').setValue('120')
        await buttonNamed(wrapper, 'Add to the day').trigger('click')
        await flushPromises()

        expect(inputValue(wrapper, '#day-name')).toBe('Snack day')
        expect(wrapper.findAll('.meal-name')).toHaveLength(2)
        expect(wrapper.text()).toContain('Banana')
        await vi.waitFor(() => expect(stepOf()).toBe(2))

        // One back leaves the form: the sub-step's entry was consumed on add.
        history.back()
        await leftTheForm(wrapper)
        expect(stepOf()).toBe(1)
      })

      it('keeps reusing one stored meal for the same food', async () => {
        const wrapper = await render()
        await startDay(wrapper)

        for (let i = 0; i < 2; i++) {
          await openSingle(wrapper)
          await chooseFood(wrapper, 'Banana')
          await wrapper.find('#single-grams').setValue('120')
          await buttonNamed(wrapper, 'Add to the day').trigger('click')
          await flushPromises()
          await vi.waitFor(() => expect(stepOf()).toBe(2))
        }
        expect(wrapper.findAll('.meal-name')).toHaveLength(3)

        // Wrapped meals are only written with the day (#129).
        expect(await db.mealTemplates.count()).toBe(0)

        await buttonNamed(wrapper, 'Save the day').trigger('click')
        await vi.waitFor(async () => expect(await db.dayTemplates.count()).toBe(1))
        const [day] = await db.dayTemplates.toArray()
        expect(day!.mealTemplateIds[1]).toBe(day!.mealTemplateIds[2])
        expect(await db.mealTemplates.count()).toBe(1)
      })

      it('stores nothing from a food added and then abandoned by Back', async () => {
        const wrapper = await render()
        await startDay(wrapper)
        await openSingle(wrapper)
        await chooseFood(wrapper, 'Banana')
        await buttonNamed(wrapper, 'Add to the day').trigger('click')
        await flushPromises()

        await buttonNamed(wrapper, '← Back to the days').trigger('click')
        await leftTheForm(wrapper)
        expect(await db.mealTemplates.count()).toBe(0)
        expect(await db.dayTemplates.count()).toBe(0)
      })

      it('does not offer the single food while the day is being saved', async () => {
        let release!: () => void
        const pending = new Promise<void>((resolve) => (release = resolve))
        const real = dayTemplates.put
        vi.spyOn(dayTemplates, 'put').mockImplementation(async (template) => {
          await pending
          return real(template)
        })

        const wrapper = await render()
        await startDay(wrapper)
        await buttonNamed(wrapper, 'Save the day').trigger('click')

        // A sub-step is a change of `choice`, which clears `busy` — that would
        // re-enable Back for a write that is still in flight (#117).
        expect(buttonNamed(wrapper, 'Add a single food').attributes('disabled')).toBeDefined()
        expect(wrapper.find('.back').attributes('disabled')).toBeDefined()

        release()
        await vi.waitFor(() => expect(wrapper.find('#day-name').exists()).toBe(false))
        vi.restoreAllMocks()
      })
    })

    describe('the meal form', () => {
      const startMeal = async (wrapper: Wrapper) => {
        await openMeals(wrapper)
        await optionNamed(wrapper, 'Build a meal').trigger('click')
        await flushPromises()
        await wrapper.find('#template-name').setValue('Muesli')
        await wrapper.find('#slot-0-label').setValue('Base')
      }

      const openPicker = async (wrapper: Wrapper, slot = 0) => {
        await wrapper
          .findAll('button')
          .filter((button) => button.text() === 'Add a food')
          [slot]!.trigger('click')
        await flushPromises()
      }

      const expectMealIntact = (wrapper: Wrapper) => {
        expect(inputValue(wrapper, '#template-name')).toBe('Muesli')
        expect(inputValue(wrapper, '#slot-0-label')).toBe('Base')
      }

      const leftTheForm = async (wrapper: Wrapper) => {
        await vi.waitFor(() => expect(wrapper.find('#template-name').exists()).toBe(false))
        expect(optionNamed(wrapper, 'Build a meal')).toBeDefined()
      }

      it('returns to the meal, name and slots intact, on a native back, and a second back leaves it', async () => {
        const wrapper = await render()
        await startMeal(wrapper)
        expect(stepOf()).toBe(2)

        await openPicker(wrapper)
        expect(wrapper.find('#template-name').exists()).toBe(false)
        expect(stepOf()).toBe(3)

        history.back()
        await vi.waitFor(() => expect(wrapper.find('#template-name').exists()).toBe(true))
        expectMealIntact(wrapper)
        expect(stepOf()).toBe(2)

        history.back()
        await leftTheForm(wrapper)
        expect(stepOf()).toBe(1)
      })

      it('gives the same result from the Back button as from the gesture', async () => {
        const wrapper = await render()
        await startMeal(wrapper)
        await openPicker(wrapper)

        expect(wrapper.findAll('.back').map((back) => back.text())).toEqual(['← Back to the meal'])
        expect(wrapper.findAll('button').filter((b) => b.text().startsWith('←'))).toHaveLength(1)

        await buttonNamed(wrapper, '← Back to the meal').trigger('click')
        await flushPromises()
        expect(wrapper.find('#template-name').exists()).toBe(true)
        expectMealIntact(wrapper)
        await vi.waitFor(() => expect(stepOf()).toBe(2))

        history.back()
        await leftTheForm(wrapper)
        expect(stepOf()).toBe(1)
      })

      it('lands in the slot with the food chosen, and leaves no phantom step behind', async () => {
        const wrapper = await render()
        await startMeal(wrapper)
        await openPicker(wrapper)
        await chooseFood(wrapper, 'Banana')

        expectMealIntact(wrapper)
        await vi.waitFor(() => expect(wrapper.find('.slot .options').text()).toContain('Banana'))
        await vi.waitFor(() => expect(stepOf()).toBe(2))

        history.back()
        await leftTheForm(wrapper)
        expect(stepOf()).toBe(1)
      })

      it('picks for the slot that asked, after steps back and forth', async () => {
        const wrapper = await render()
        await startMeal(wrapper)
        await buttonNamed(wrapper, 'Add a slot').trigger('click')
        await wrapper.find('#slot-1-label').setValue('Fruit')

        await openPicker(wrapper, 1)
        history.back()
        await vi.waitFor(() => expect(wrapper.find('#template-name').exists()).toBe(true))
        expect(inputValue(wrapper, '#slot-1-label')).toBe('Fruit')

        await openPicker(wrapper, 1)
        await chooseFood(wrapper, 'Banana')

        await vi.waitFor(() => expect(wrapper.findAll('.slot')[1]!.text()).toContain('Banana'))
        expect(wrapper.findAll('.slot')[0]!.find('.options').exists()).toBe(false)
      })

      it('keeps the edits to a saved meal across the picker, and saves them under its own id', async () => {
        await mealTemplates.put({
          id: 'lunch',
          name: 'Cheese sandwich',
          slots: [
            {
              id: 'bread',
              label: 'Bread',
              kind: 'fixed',
              options: ['oats'],
              defaultOptionId: 'oats',
              defaultGrams: 80,
            },
          ],
        })

        const wrapper = await render()
        await openMeals(wrapper)
        await labelled(wrapper, 'Edit Cheese sandwich').trigger('click')
        await flushPromises()
        await wrapper.find('#template-name').setValue('Cheese toastie')

        await openPicker(wrapper)
        history.back()
        await vi.waitFor(() => expect(wrapper.find('#template-name').exists()).toBe(true))

        // Neither reset to the saved name nor re-read from the draft.
        expect(inputValue(wrapper, '#template-name')).toBe('Cheese toastie')
        expect(inputValue(wrapper, '#slot-0-label')).toBe('Bread')

        await buttonNamed(wrapper, 'Save the changes').trigger('click')
        await vi.waitFor(() => expect(optionNamed(wrapper, 'Cheese toastie')).toBeDefined())
        const stored = await db.mealTemplates.toArray()
        expect(stored).toHaveLength(1)
        expect(stored[0]).toMatchObject({ id: 'lunch', name: 'Cheese toastie' })
        expect(stored[0]!.slots[0]!.id).toBe('bread')
      })

      it('does not offer the picker while the meal is being saved', async () => {
        let release!: () => void
        const pending = new Promise<void>((resolve) => (release = resolve))
        const real = mealTemplates.put
        vi.spyOn(mealTemplates, 'put').mockImplementation(async (template) => {
          await pending
          return real(template)
        })

        const wrapper = await render()
        await startMeal(wrapper)
        await openPicker(wrapper)
        await chooseFood(wrapper, 'Banana')
        await vi.waitFor(() => expect(wrapper.find('.slot .options').exists()).toBe(true))
        await buttonNamed(wrapper, 'Save the meal').trigger('click')

        expect(buttonNamed(wrapper, 'Add a food').attributes('disabled')).toBeDefined()
        expect(wrapper.find('.back').attributes('disabled')).toBeDefined()

        release()
        await vi.waitFor(() => expect(wrapper.find('#template-name').exists()).toBe(false))
        vi.restoreAllMocks()
      })
    })
  })

  describe('the barcode step (#173)', () => {
    const track = { stop: vi.fn() }

    beforeEach(async () => {
      // Step entries an earlier test left on the shared history (#119) would
      // otherwise turn this file's browser back into theirs.
      const leftover = stepOf()
      if (leftover > 0) {
        const settled = new Promise((resolve) =>
          window.addEventListener('popstate', resolve, { once: true }),
        )
        history.go(-leftover)
        await settled
      }

      track.stop.mockClear()
      vi.stubGlobal('isSecureContext', true)
      Object.defineProperty(navigator, 'mediaDevices', {
        value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [track] }) },
        configurable: true,
      })
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
      Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
    })

    const openScanner = async (wrapper: Awaited<ReturnType<typeof render>>) => {
      await optionNamed(wrapper, 'A food with a barcode').trigger('click')
      await flushPromises()
    }

    it('is one of the ways to log, and opens the camera', async () => {
      const wrapper = await render()
      await openScanner(wrapper)

      expect(wrapper.find('video').exists()).toBe(true)
      expect(wrapper.find('[data-test="scanner-status"]').text()).toBe('Looking for a barcode…')
    })

    it('stops the camera when Back returns to the Log page', async () => {
      const wrapper = await render()
      await openScanner(wrapper)
      expect(track.stop).not.toHaveBeenCalled()

      await buttonNamed(wrapper, '← Back to Log').trigger('click')
      await flushPromises()

      expect(track.stop).toHaveBeenCalled()
      expect(wrapper.find('video').exists()).toBe(false)
      expect(optionNamed(wrapper, 'A food with a barcode')).toBeDefined()
    })

    it('stops the camera on a browser back too', async () => {
      const wrapper = await render()
      await openScanner(wrapper)

      history.back()

      await vi.waitFor(() => expect(wrapper.find('video').exists()).toBe(false))
      expect(track.stop).toHaveBeenCalled()
    })

    it('hands over to the existing hand-entry form', async () => {
      const wrapper = await render()
      await openScanner(wrapper)

      await buttonNamed(wrapper, 'Enter the food by hand').trigger('click')
      await flushPromises()

      expect(track.stop).toHaveBeenCalled()
      expect(wrapper.find('#food-name').exists()).toBe(true)
      expect(backs(wrapper).map((back) => back.text())).toEqual(['← Back to Log'])
    })

    const backs = (wrapper: Awaited<ReturnType<typeof render>>) => wrapper.findAll('.back')
  })

  describe('backup prompt (#147)', () => {
    const logPorridge = async (wrapper: Awaited<ReturnType<typeof render>>) => {
      await openMeals(wrapper)
      await optionNamed(wrapper, 'Porridge').trigger('click')
      await flushPromises()
      await buttonNamed(wrapper, 'Log meal').trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).toContain('Logged Porridge'))
    }

    it('is not there before anything has been logged', async () => {
      const wrapper = await render()

      expect(wrapper.find('aside[data-variant]').exists()).toBe(false)
    })

    /** The prompt waits for data a day old; this is a log that has some. */
    const seedOldEntry = () =>
      db.logEntries.add({
        name: 'Earlier',
        timestamp: Date.now() - 3 * 86_400_000,
        createdAt: Date.now() - 3 * 86_400_000,
        updatedAt: Date.now() - 3 * 86_400_000,
        items: [],
        totals: {},
      } as never)

    it('appears after a log when the log has never been backed up', async () => {
      await seedOldEntry()
      const wrapper = await render()
      await logPorridge(wrapper)

      expect(wrapper.find('aside[data-variant="first"]').exists()).toBe(true)
    })

    it('stays away when the last backup of the log is recent', async () => {
      recordBackup(['logEntries'])
      await seedOldEntry()
      const wrapper = await render()
      await logPorridge(wrapper)

      expect(wrapper.find('aside[data-variant]').exists()).toBe(false)
    })

    it('does not appear for a day that logged nothing', async () => {
      await dayTemplates.put({ id: 'workday', name: 'Workday', mealTemplateIds: ['porridge'] })
      const wrapper = await render()
      await openDays(wrapper)
      await optionNamed(wrapper, 'Workday').trigger('click')
      await flushPromises()
      await buttonNamed(wrapper, 'Skip this meal').trigger('click')
      await buttonNamed(wrapper, 'Done').trigger('click')
      expect(wrapper.find('.confirmation').text()).toContain('Nothing logged')

      expect(wrapper.find('aside[data-variant]').exists()).toBe(false)
    })

    it('waits while everything in the log was written today', async () => {
      const wrapper = await render()
      await logPorridge(wrapper)

      expect(wrapper.find('aside[data-variant]').exists()).toBe(false)
    })

    it('goes away on "Not now" and does not return at the next log', async () => {
      await seedOldEntry()
      const wrapper = await render()
      await logPorridge(wrapper)

      await buttonNamed(wrapper, 'Not now').trigger('click')
      expect(wrapper.find('aside[data-variant]').exists()).toBe(false)

      await logPorridge(wrapper)
      expect(wrapper.find('aside[data-variant]').exists()).toBe(false)
    })
  })
})
