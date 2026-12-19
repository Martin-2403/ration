<script setup lang="ts">
/**
 * The one place anything is logged from (#53, #62).
 *
 * A route rather than the overlay it started as: an overlay needed a focus
 * trap, Escape handling and an inert page behind it, all hand-rolled because
 * jsdom implements no <dialog>. A route needs none of that.
 *
 * The date is explicit here. It used to be inferred from whichever day the
 * summary screen happened to be showing, which meant viewing the 27th and
 * logging wrote the entry against today without saying so (#61).
 */
import { Copy, Pencil, Trash2 } from '@lucide/vue'
import { computed, onMounted, ref, watch } from 'vue'

import { useStepHistory } from '../composables/useStepHistory'
import BarcodeScanner from '../components/BarcodeScanner.vue'
import BackupNudge from '../components/BackupNudge.vue'
import DayRunner from '../components/DayRunner.vue'
import DayTemplateForm from '../components/DayTemplateForm.vue'
import FoodForm from '../components/FoodForm.vue'
import FoodPicker from '../components/FoodPicker.vue'
import IconAction from '../components/IconAction.vue'
import MealBuilder from '../components/MealBuilder.vue'
import MealTemplateForm from '../components/MealTemplateForm.vue'
import ScanResultStep from '../components/ScanResultStep.vue'
import { dayTemplates, mealTemplates } from '../db'
import { t } from '../i18n'
import { localMiddayFromISODate, toISODate } from '../dates'
import { cloneDayTemplate, daysUsingMeal, listDayTemplates } from '../day-templates'
import { useLogStore } from '../stores/log'
import { listMealTemplates, type MealTemplateMatch } from '../template-lookup'
import type { DayTemplate, Food, NewDayTemplate, NewFood, NewMealTemplate } from '../types'

const store = useLogStore()

/**
 * Seeds and stored templates together (§13, #96). Read rather than imported:
 * this used SEED_TEMPLATES directly, so a template the user built was as
 * unreachable as a saved food was before #40.
 */
const templates = ref<MealTemplateMatch[]>([])

async function loadTemplates() {
  templates.value = await listMealTemplates()
}

/** Days have no seed path, so this is the store's list and nothing else (#52). */
const days = ref<DayTemplate[]>([])

async function loadDays() {
  days.value = await listDayTemplates()
}

onMounted(() => Promise.all([loadTemplates(), loadDays()]))

/**
 * Defaults to today on every visit rather than remembering the last pick. A
 * remembered date is the same trap as #61 from the other direction: come back an
 * hour later, log lunch, and it lands silently on a day chosen long ago.
 */
const date = ref(toISODate())

/** Future dates are refused: an entry that has not happened is a plan, not intake. */
const today = toISODate()

/** The steps a form takes inside itself, which the step history has to see (#130). */
type DayFormSub = 'single-food'
type MealFormSub = { picking: number }

const choice = ref<
  | { kind: 'template'; template: NewMealTemplate }
  /** The saved days, one step in, and then one of them running (#52). */
  | { kind: 'days' }
  | { kind: 'day'; template: NewDayTemplate }
  /**
   * The day form: nothing to build one, a clone to start from, or a saved day
   * to correct in place (#101).
   *
   * `sub` is a step inside the form (#130). It stays on this choice rather than
   * becoming a kind of its own so the form's branch is the same one before and
   * after: the form instance, and the unsaved day it holds, is kept.
   */
  | { kind: 'day-form'; draft?: NewDayTemplate; existing?: boolean; sub?: DayFormSub }
  /** Hand entry; `barcode` when a scan could not log, so the food is saved with it (#174). */
  | { kind: 'food'; barcode?: string }
  | { kind: 'stored' }
  /** Cloning or correcting: pick a source, then the form prefilled from it (#51). */
  | { kind: 'variation'; source?: Food }
  /** The list of saved meals, one step in from the options (#98). */
  | { kind: 'meals' }
  /**
   * The meal form: building one (#96), or correcting a saved one (#101). `sub`
   * is the food picker for one slot (#130), as for the day form.
   */
  | { kind: 'meal-form'; draft?: NewMealTemplate; sub?: MealFormSub }
  /** The camera and photo scanner (#173). */
  | { kind: 'scan' }
  /** A decoded barcode: its lookup, then logging what it found (#174). */
  | { kind: 'scanned'; barcode: string }
  | undefined
>()
/**
 * What the last flow produced. `logged: false` is a real outcome, not an empty
 * state: a day whose every meal was skipped wrote nothing, and saying "Logged"
 * over it would claim intake that was never recorded (§3).
 *
 * `corrected` is the other way to write nothing to the log: a food was stored
 * on its own (#93), so the outcome names the food rather than a meal.
 */
const outcome = ref<
  { logged: boolean; what: string; date: string; corrected?: boolean } | undefined
>()

/**
 * True while the form or builder on screen is mid-write, and for the reload
 * that follows a saved template.
 *
 * Every way out of that branch is held disabled for as long as it is: leaving
 * unmounts the child, and Vue never delivers an emit from an unmounted
 * instance, so the write lands but `logged`/`saved`/`updated` is lost — no
 * confirmation, or a list that never reloads and a stale row whose next save
 * silently reverts it (#117, the same race as #108).
 *
 * Who clears it: MealBuilder emits `busy: false` itself when its write ends, and
 * DayRunner passes that on for the meal it is running (#163).
 * The template and day forms emit it only when a save fails; after a
 * successful one the handlers below clear it once their reload has finished
 * and `choice` has moved on, since the form is still on screen until then.
 * `watch(choice)` clears it too, for a step taken that no child could veto.
 */
const busy = ref(false)

const validDate = computed(() => localMiddayFromISODate(date.value) !== undefined)

/**
 * The timestamp to record, or undefined for today.
 *
 * Undefined is not a gap: every logging path already defaults to the moment of
 * the write, which is exactly right for today and keeps the day's log reading as
 * a timeline. Handing down a "now" computed here instead would freeze the time
 * the screen opened, so a meal logged ten minutes later would carry the wrong
 * one. Any other day lands at midday, where a time of day would mean nothing.
 */
const backdatedTo = computed(() =>
  date.value === today ? undefined : localMiddayFromISODate(date.value),
)

function finish(what: string, logged = true) {
  outcome.value = { logged, what, date: date.value }
  choice.value = undefined
}

/**
 * A saved template goes straight into the builder rather than back to the list:
 * someone who just described a meal is describing it because they are eating
 * it, and the list would make them find it again.
 */
async function savedTemplate(template: NewMealTemplate) {
  try {
    await loadTemplates()
    choice.value = { kind: 'template', template }
  } finally {
    // Released here rather than by the form, so Back stays disabled through
    // the reload; in a finally so a failed read cannot leave it stuck.
    busy.value = false
  }
}

/**
 * A correction goes back to the list instead. Whoever fixed a wrong amount was
 * correcting the meal, not about to eat it, and dropping them into the builder
 * would read as though the fix had logged something (#101).
 */
async function updatedTemplate() {
  try {
    await loadTemplates()
    choice.value = { kind: 'meals' }
  } finally {
    busy.value = false
  }
}

/**
 * What a finished day says, given how much of it was actually logged — a day
 * whose lunch was skipped did not log the day.
 *
 * Reads the running day off `choice` rather than taking it as an argument: a
 * template expression cannot narrow the union inside an event handler, and the
 * alternative is a ternary in the markup.
 */
function finishDay(count: number) {
  const current = choice.value
  const name = current?.kind === 'day' ? current.template.name : 'the day'

  if (count === 0) finish(name, false)
  else finish(`${count} meal(s) from ${name}`)
}

/** Same reasoning for a day: whoever just described one is about to eat it. */
async function savedDay(template: NewDayTemplate) {
  try {
    await loadDays()
    choice.value = { kind: 'day', template }
  } finally {
    busy.value = false
  }
}

/** And the same for a correction: back to the days, having logged nothing. */
async function updatedDay() {
  try {
    await loadDays()
    choice.value = { kind: 'days' }
  } finally {
    busy.value = false
  }
}

/**
 * Which saved meal or day is armed for removal, if any (#101).
 *
 * A second tap rather than an immediate delete, unlike a logged entry's own
 * Remove: a template can be the only definition a day's slot falls back to,
 * and deleting one on the first tap gives no chance to see that first.
 */
const removingMealId = ref<string | undefined>()
const removingDayId = ref<string | undefined>()

/**
 * Removing is cleared only after the reload, not before.
 *
 * Clearing it first left a window between the write resolving and the list
 * catching up where `templates`/`days` still held the just-deleted record —
 * the armed row would flip back to its ordinary Edit/Remove buttons for
 * something no longer in Dexie, and tapping Edit there opened a form whose
 * Save is a blind upsert (#101): it would have written the deleted record
 * straight back, undoing the removal without a word.
 */
async function removeTemplate(id: string) {
  await mealTemplates.remove(id)
  await loadTemplates()
  removingMealId.value = undefined
}

async function removeDay(id: string) {
  await dayTemplates.remove(id)
  await loadDays()
  removingDayId.value = undefined
}

/**
 * Clears whichever removal is armed whenever the screen moves to something
 * else — including back to the same list by another route, such as saving an
 * edit to a different row.
 *
 * Without this, arming Remove on one item and then leaving the list any way
 * other than its own Cancel or Remove left the id armed. Coming back to the
 * list — even for something unrelated — dropped the user straight back into
 * that row's confirm panel with no fresh tap of their own, one accidental tap
 * on a relocated Remove button away from deleting something they only meant
 * to look at.
 */
watch(choice, () => {
  removingMealId.value = undefined
  removingDayId.value = undefined
  // A step that leaves while a child is mid-write (a native back gesture, which
  // cannot be disabled) takes the child's own `busy: false` with it, so this is
  // the only thing that can clear the flag then. A step inside a form lands here
  // too; the forms hold their ways into one shut while saving, so it never
  // clears a write that is really in flight (#130).
  busy.value = false
})

/**
 * One step out rather than all the way out.
 *
 * With the meals behind an entry of their own (#98) a single coarse back button
 * throws away two steps at once, and the variation flow had no way back to the
 * picker at all once a source was chosen — pick the wrong food and the only
 * route was out to the options, losing everything typed (#95).
 */
function goBack() {
  const current = choice.value

  choice.value = current && parentOf(current)
}

type Choice = NonNullable<typeof choice.value>

/** The choices that are a form with steps of its own, and what a step of each looks like. */
type FormChoice = Extract<Choice, { sub?: unknown }>
type FormChoiceOf<K extends FormChoice['kind']> = Extract<FormChoice, { kind: K }>

/**
 * A form opening or finishing a step of its own (#130).
 *
 * Spreads the current choice, so `draft`/`existing` stay exactly what the form
 * was opened with: the form keeps the working copy, and a new object here must
 * not look like a different form.
 *
 * Keyed on `kind` so a form that is not the one on screen cannot move it: an
 * update from a form that has since been left is dropped, not applied to
 * whatever replaced it.
 */
function setSub<K extends FormChoice['kind']>(kind: K, sub: FormChoiceOf<K>['sub']) {
  const current = choice.value

  if (current?.kind !== kind) return

  const form = current as FormChoiceOf<K>

  if (form.sub === sub) return

  choice.value = { ...form, sub } as Choice
}

/** Where one step back from `current` lands: the single place that knows the flow's shape. */
function parentOf(current: Choice): Choice | undefined {
  // A step inside a form leaves to the form itself, as it was opened; leaving
  // the form is the step after that (#130).
  if (current.kind === 'day-form' && current.sub) {
    return { kind: 'day-form', draft: current.draft, existing: current.existing }
  }
  if (current.kind === 'meal-form' && current.sub) {
    return { kind: 'meal-form', draft: current.draft }
  }
  if (current.kind === 'template' || current.kind === 'meal-form') return { kind: 'meals' }
  if (current.kind === 'day' || current.kind === 'day-form') return { kind: 'days' }
  if (current.kind === 'variation' && current.source) return { kind: 'variation' }
  if (current.kind === 'scanned') return { kind: 'scan' }

  return undefined
}

/**
 * What the one Back control abandons, named by where it lands (#95).
 *
 * The single label for every step, computed from `parentOf` like `goBack` and
 * `depth` are, so the words cannot say one place while the button goes to
 * another. It is the only back control on any surface that takes input: the
 * forms used to carry one of their own in a sub-step, which did the same thing
 * as this one and put two of them above the same card.
 */
const backLabel = computed(() => {
  const at = choice.value && parentOf(choice.value)

  switch (at?.kind) {
    case undefined:
      return '← Back to Log'
    case 'meals':
      return '← Back to the meals'
    case 'days':
      return '← Back to the days'
    case 'meal-form':
      return '← Back to the meal'
    case 'day-form':
      return '← Back to the day'
    case 'variation':
      return '← Back to the foods'
    case 'scan':
      return '← Back to the scanner'
    default:
      return '← Back'
  }
})

/**
 * How many steps deep `choice` is, counted by walking `parentOf` to the options.
 * Only used to keep browser history in step with the view (#119); derived from
 * the same function as `goBack` so the two cannot drift apart.
 */
const depth = computed(() => {
  let steps = 0

  for (let at = choice.value; at; at = parentOf(at)) steps++

  return steps
})

useStepHistory(() => depth.value, goBack)

/**
 * A count and the first couple of names. Naming them all would reintroduce the
 * unbounded growth this entry exists to contain, one line further down.
 */
const summarise = (names: string[]) => {
  const shown = names.slice(0, 2).join(', ')

  return `${names.length} saved${shown ? ` · ${shown}` : ''}${names.length > 2 ? '…' : ''}`
}

const mealsSummary = computed(() => summarise(templates.value.map((match) => match.template.name)))

/** Nothing ships, so an empty list is the normal first state, not a fault. */
const daysSummary = computed(() =>
  days.value.length === 0
    ? 'None yet · build one from your meals'
    : summarise(days.value.map((template) => template.name)),
)

/**
 * True while an entry is being written.
 *
 * The guard lives here rather than in the pickers because this is where the
 * await is: FoodPicker keeps its chosen food and amount after emitting, so two
 * taps on its log button emitted twice and wrote two entries (#106). FoodForm
 * clears itself on submit and was already safe, but it submits through the
 * same path and gains nothing by being the exception.
 */
const writing = ref(false)

/**
 * Stores a corrected food without logging it (#93).
 *
 * Lands on the picker the source was chosen from — the step Back goes to — rather
 * than on the options. Whoever fixed a figure was correcting the food, not eating
 * it, so this is the same call `updatedTemplate` and `updatedDay` make for a meal
 * and a day: back to the list it came from, where the corrected food is still
 * findable and another can be fixed next. Finishing to the options instead would
 * read as a logging flow that ended.
 *
 * Holds `busy` for the write like every other branch does (#117): leaving
 * unmounts the form, and the confirmation is set here after the await, so Back
 * and the date stay disabled until it has landed.
 */
async function correctFood(food: NewFood, settle: (saved: boolean) => void) {
  if (writing.value) return settle(false)

  writing.value = true
  busy.value = true

  try {
    await store.saveFood(food)
    settle(true)
    outcome.value = { logged: false, corrected: true, what: food.name, date: date.value }
    choice.value = { kind: 'variation' }
  } catch {
    // The form keeps what was typed and says so; nothing else changes.
    settle(false)
  } finally {
    writing.value = false
    busy.value = false
  }
}

/** `write` is the store call; a scanned food takes the one that does not re-store it. */
async function logFood(food: NewFood, grams: number, write = store.logFood) {
  if (!validDate.value || writing.value) return

  writing.value = true

  try {
    // Same reasoning as backdatedTo: today falls through to the store's own
    // default, which stamps the write time rather than a stale one.
    await write(food, grams, backdatedTo.value ?? Date.now())
    finish(food.name)
  } finally {
    writing.value = false
  }
}

/**
 * A scanned food (#174): the entry only, since the resolver has already stored
 * what it may (see `logResolvedFood`). Holds `busy` for the write so Back and
 * the date cannot leave or change it mid-write (#117).
 */
async function logScanned(food: Food, grams: number) {
  // A second call mid-write must not release the first one's hold below.
  if (writing.value) return

  busy.value = true

  try {
    await logFood(food, grams, store.logResolvedFood)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page">
    <h1>Log</h1>

    <section class="card">
      <div class="row">
        <label for="log-date">Eaten on</label>
        <!-- Disabled mid-write: clearing it makes the date invalid, and the
             whole branch below goes with it (#117). -->
        <input id="log-date" v-model="date" type="date" :max="today" :disabled="busy" />
      </div>

      <p v-if="!validDate" class="problem" role="status">Pick a date before logging.</p>
      <p v-else-if="date !== today" class="note">Logging against {{ date }}, not today.</p>
    </section>

    <p v-if="outcome" class="confirmation" role="status">
      <!-- Says nothing was logged rather than only that something changed: the
           user pressed a button on a screen whose other buttons log, and a
           correction that read like intake would put a meal in their head that
           is not in their day (§3, #93). -->
      <template v-if="outcome.corrected">Updated {{ outcome.what }}. Nothing was logged.</template>
      <template v-else-if="outcome.logged">
        Logged {{ outcome.what }} on {{ outcome.date }}.
        <RouterLink to="/">See the day</RouterLink>
      </template>
      <!-- No reason given: the count does not carry one, and a run reaches zero
           by skipping every meal or by finding none of them still saved. The
           runner's closing panel names the meals it could not log. -->
      <template v-else>Nothing logged from {{ outcome.what }}.</template>
    </p>

    <!-- Only after something was actually written, and beside the confirmation
         rather than over the page: it asks, it never gets in the way of logging. -->
    <BackupNudge v-if="outcome?.logged" />

    <template v-if="validDate">
      <!-- One home for everything that adds to a day, so a picker (#40), a
           clone (#51) and a barcode scan (#15) each become an entry here
           rather than another block on the summary screen. -->
      <ul v-if="!choice" class="options">
        <li>
          <!-- Above the meals because a day is made of them, and because
               reaching for the whole day is the shortcut worth finding
               first (#52). -->
          <button type="button" class="option-link" @click="choice = { kind: 'days' }">
            A usual day
            <span class="detail">{{ daysSummary }}</span>
          </button>
        </li>
        <li>
          <!-- One entry rather than one per template: a meal is a thing and the
               rest of this list is verbs, and the templates grow without limit
               while the actions do not — at a dozen saved meals they pushed
               every action off the screen (#98). -->
          <button type="button" class="option-link" @click="choice = { kind: 'meals' }">
            A meal
            <span class="detail">{{ mealsSummary }}</span>
          </button>
        </li>
        <li>
          <button type="button" class="option-link" @click="choice = { kind: 'scan' }">
            {{ t('scanner.option') }}
            <span class="detail">{{ t('scanner.optionDetail') }}</span>
          </button>
        </li>
        <li>
          <!-- Above hand entry on purpose: reaching for the form first is what
               fills the cache with copies of the same apple (#40). -->
          <button type="button" class="option-link" @click="choice = { kind: 'stored' }">
            A food you have already
            <span class="detail">Search what is saved</span>
          </button>
        </li>
        <li>
          <button type="button" class="option-link" @click="choice = { kind: 'variation' }">
            A variation of a food
            <span class="detail">Copy one and change what differs</span>
          </button>
        </li>
        <li>
          <button type="button" class="option-link" @click="choice = { kind: 'food' }">
            A food by hand
            <span class="detail">Type in the values yourself</span>
          </button>
        </li>
      </ul>

      <template v-else>
        <button type="button" class="back" :disabled="busy" @click="goBack">{{ backLabel }}</button>

        <ul v-if="choice.kind === 'meals'" class="options">
          <li v-for="match in templates" :key="match.template.id">
            <div v-if="removingMealId !== match.template.id" class="row-card">
              <button
                type="button"
                class="row-main"
                @click="choice = { kind: 'template', template: match.template }"
              >
                {{ match.template.name }}
                <span class="detail">
                  {{ match.origin === 'seed' ? 'Comes with the app' : 'Yours' }} ·
                  {{ match.template.slots.length }} slot(s)
                </span>
              </button>
              <!-- Only what the user owns: a seed is corrected by a release,
                   and a stored copy of one would be shadowed by it anyway
                   (§13). -->
              <span v-if="match.origin === 'stored'" class="row-actions">
                <IconAction
                  variant="edit"
                  title="Edit"
                  :aria-label="`Edit ${match.template.name}`"
                  @click="choice = { kind: 'meal-form', draft: match.template }"
                >
                  <Pencil :size="20" :stroke-width="1.5" aria-hidden="true" />
                </IconAction>
                <IconAction
                  variant="danger"
                  title="Remove"
                  :aria-label="`Remove ${match.template.name}`"
                  @click="removingMealId = match.template.id"
                >
                  <Trash2 :size="20" :stroke-width="1.5" aria-hidden="true" />
                </IconAction>
              </span>
            </div>
            <!-- A second tap, not the first: a template can be the only
                 definition a day's slot falls back to, and the day names
                 still using it are worth seeing before it is gone (#101). -->
            <div v-else class="confirm-remove">
              <!-- Computed once rather than the three separate calls this
                   replaced (guard, count, names) — the array itself, so the
                   template reads its length and its names off one result. -->
              <p>
                Remove {{ match.template.name }}?
                <template v-if="daysUsingMeal(days, match.template.id).length > 0">
                  {{ daysUsingMeal(days, match.template.id).length }} day(s) still name it —
                  {{
                    daysUsingMeal(days, match.template.id)
                      .map((day) => day.name)
                      .join(', ')
                  }}
                  — and will show a gap where it was.
                </template>
              </p>
              <span class="confirm-actions">
                <!-- Named like every other row action (Edit, Copy, the arm
                     button this replaces), so two stored items never share a
                     button's visible text and a screen reader says which one
                     is about to go. -->
                <button
                  type="button"
                  class="ghost small"
                  :aria-label="`Cancel removing ${match.template.name}`"
                  @click="removingMealId = undefined"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  class="danger small"
                  :aria-label="`Remove ${match.template.name}`"
                  @click="removeTemplate(match.template.id)"
                >
                  Remove
                </button>
              </span>
            </div>
          </li>
          <li>
            <!-- Beside the meals it makes rather than at the end of the options:
                 noticing a meal is missing happens while looking for it (#96). -->
            <button type="button" class="option-link" @click="choice = { kind: 'meal-form' }">
              Build a meal
              <span class="detail">Save a set of slots to log again later</span>
            </button>
          </li>
        </ul>

        <ul v-else-if="choice.kind === 'days'" class="options">
          <li v-for="template in days" :key="template.id">
            <div v-if="removingDayId !== template.id" class="row-card">
              <button type="button" class="row-main" @click="choice = { kind: 'day', template }">
                {{ template.name }}
                <span class="detail">{{ template.mealTemplateIds.length }} meal(s)</span>
              </button>
              <span class="row-actions">
                <IconAction
                  variant="edit"
                  title="Edit"
                  :aria-label="`Edit ${template.name}`"
                  @click="choice = { kind: 'day-form', draft: template, existing: true }"
                >
                  <Pencil :size="20" :stroke-width="1.5" aria-hidden="true" />
                </IconAction>
                <!-- Beside the day it copies: "like my workday, but" is how the
                     second one gets made (#52). -->
                <IconAction
                  title="Copy"
                  :aria-label="`Copy ${template.name}`"
                  @click="
                    choice = {
                      kind: 'day-form',
                      draft: cloneDayTemplate(template, `${template.name} (copy)`),
                    }
                  "
                >
                  <Copy :size="20" :stroke-width="1.5" aria-hidden="true" />
                </IconAction>
                <IconAction
                  variant="danger"
                  title="Remove"
                  :aria-label="`Remove ${template.name}`"
                  @click="removingDayId = template.id"
                >
                  <Trash2 :size="20" :stroke-width="1.5" aria-hidden="true" />
                </IconAction>
              </span>
            </div>
            <div v-else class="confirm-remove">
              <!-- No day names another day, so nothing else can be orphaned
                   by this — unlike a meal, which a day can still name
                   (#101). -->
              <p>Remove {{ template.name }}? Its meals stay saved on their own.</p>
              <span class="confirm-actions">
                <button
                  type="button"
                  class="ghost small"
                  :aria-label="`Cancel removing ${template.name}`"
                  @click="removingDayId = undefined"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  class="danger small"
                  :aria-label="`Remove ${template.name}`"
                  @click="removeDay(template.id)"
                >
                  Remove
                </button>
              </span>
            </div>
          </li>
          <li>
            <button type="button" class="option-link" @click="choice = { kind: 'day-form' }">
              Build a day
              <span class="detail">Put your meals in the order you eat them</span>
            </button>
          </li>
        </ul>

        <DayRunner
          v-else-if="choice.kind === 'day'"
          :template="choice.template"
          :eaten-at="backdatedTo"
          @done="finishDay"
          @busy="busy = $event"
        />

        <DayTemplateForm
          v-else-if="choice.kind === 'day-form'"
          :draft="choice.draft"
          :existing="choice.existing"
          :sub="choice.sub"
          @update:sub="setSub('day-form', $event)"
          @saved="savedDay"
          @updated="updatedDay"
          @busy="busy = $event"
        />

        <MealBuilder
          v-else-if="choice.kind === 'template'"
          :template="choice.template"
          :eaten-at="backdatedTo"
          @logged="finish(choice.kind === 'template' ? choice.template.name : '')"
          @busy="busy = $event"
        />

        <FoodPicker v-else-if="choice.kind === 'stored'" @submit="logFood" />

        <template v-else-if="choice.kind === 'variation'">
          <FoodPicker
            v-if="!choice.source"
            purpose="choose"
            @select="choice = { kind: 'variation', source: $event }"
          />
          <FoodForm v-else :source="choice.source" @submit="logFood" @save="correctFood" />
        </template>

        <MealTemplateForm
          v-else-if="choice.kind === 'meal-form'"
          :draft="choice.draft"
          :sub="choice.sub"
          @update:sub="setSub('meal-form', $event)"
          @saved="savedTemplate"
          @updated="updatedTemplate"
          @busy="busy = $event"
        />

        <!-- Hand entry is the existing form, reached as its own choice, so
             Back from it goes to the options like it does from there. -->
        <BarcodeScanner
          v-else-if="choice.kind === 'scan'"
          @decoded="choice = { kind: 'scanned', barcode: $event.value }"
          @manual="choice = { kind: 'food' }"
        />

        <ScanResultStep
          v-else-if="choice.kind === 'scanned'"
          :barcode="choice.barcode"
          :writing="writing"
          @log="logScanned"
          @manual="choice = { kind: 'food', barcode: $event }"
        />

        <FoodForm v-else :barcode="choice.barcode" @submit="logFood" />
      </template>
    </template>
  </div>
</template>

<style scoped>
.page {
  display: grid;
  gap: var(--space-5);
  max-width: 40rem;
  margin: 0 auto;
  padding: var(--space-5) var(--space-4) var(--space-7);
}

/* A grid item is min-width: auto, so a child too wide for the column widens
   the column rather than shrinking — which is how the meal builder took the
   whole log screen sideways at 375px, date picker and all (#102). */
.page > * {
  min-width: 0;
}

h1 {
  margin: 0;
  font-size: var(--text-section);
  font-weight: var(--weight-medium);
}

.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}

.row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

label {
  color: var(--ink-soft);
  font-size: var(--text-caption);
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
}

input {
  font: inherit;
  color: var(--ink);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  padding: var(--space-2) var(--space-3);
  font-feature-settings: var(--figures-tabular);
  transition: border-color var(--motion-fast) var(--ease-out);
}

input:hover {
  border-color: var(--ink-soft);
}

.options {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

/* Scoped to its own class rather than every button under .options: that
   used to be "every button", which meant row-main below and
   IconAction each had to fight free of a grid/width/border/background meant for a
   plain option row, not for a button sharing a card with other controls.
   The five top-level choices and the two "Build a ..." rows are the only
   buttons actually shaped like this. */
.options .option-link {
  display: grid;
  gap: var(--space-1);
  width: 100%;
  font: inherit;
  text-align: left;
  color: var(--ink);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  padding: var(--space-4);
  cursor: pointer;
  transition: border-color var(--motion-fast) var(--ease-out);
}

.options .option-link:hover {
  border-color: var(--primary);
}

/* A row that carries one or more icon actions beside its main button, both
   inside the same bordered card rather than as separate boxes beside it
   (#121) — the border moves here, off the row's own buttons. */
.row-card {
  display: flex;
  align-items: stretch;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  transition: border-color var(--motion-fast) var(--ease-out);
}

.row-card:hover {
  border-color: var(--primary);
}

.row-main {
  display: grid;
  gap: var(--space-1);
  flex: 1;
  min-width: 0;
  font: inherit;
  text-align: left;
  color: var(--ink);
  background: none;
  border: none;
  padding: var(--space-4);
  cursor: pointer;
}

/* The 44px buttons in here come from IconAction. */
.row-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 var(--space-3);
  border-left: 1px solid var(--line);
}

.detail {
  font-size: var(--text-caption);
  color: var(--ink-soft);
}

/* Replaces the row-card while a removal is armed, at the same width as the
   row it stands in for — the row's own icon actions are gone, not shrunk. */
.confirm-remove {
  display: grid;
  gap: var(--space-3);
  width: 100%;
  border: 1px solid var(--status-under);
  border-radius: var(--radius-control);
  padding: var(--space-4);
}

.confirm-remove p {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--ink);
}

.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

/* The confirm panel's own look: inline, centred, pill-shaped — nothing here
   escapes a competing rule, since no other .options selector reaches a plain
   button inside .confirm-remove. flex: none is still needed in its own
   right, for .confirm-actions' flex layout, not as an override of anything. */
.confirm-remove .confirm-actions button {
  display: inline-flex;
  flex: none;
  align-items: center;
  width: auto;
  font: inherit;
  text-align: center;
  background: none;
  cursor: pointer;
  padding: var(--space-1) var(--space-3);
  font-size: var(--text-caption);
  border-radius: var(--radius-pill);
  transition: border-color var(--motion-fast) var(--ease-out);
}

.confirm-remove .confirm-actions .ghost {
  color: var(--ink-soft);
  border: 1px solid var(--line);
}

.confirm-remove .confirm-actions .ghost:hover {
  color: var(--ink);
  border-color: var(--ink-soft);
}

/* Text carries the meaning, not the colour alone (§15) — this only adds a
   second signal for the one action here that cannot be undone. */
.confirm-remove .confirm-actions .danger {
  color: var(--status-under);
  border: 1px solid var(--status-under);
}

.confirm-remove .confirm-actions .danger:hover {
  color: var(--surface);
  background: var(--status-under);
}

.back {
  font: inherit;
  justify-self: start;
  font-size: var(--text-caption);
  color: var(--ink-soft);
  background: none;
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
  padding: var(--space-1) var(--space-3);
  cursor: pointer;
}

.back:hover:not(:disabled) {
  color: var(--ink);
  border-color: var(--ink-soft);
}

.back:disabled {
  opacity: 0.5;
  cursor: default;
}

/* Paired with text, never colour alone (§15). */
.problem {
  margin: var(--space-3) 0 0;
  font-size: var(--text-caption);
  color: var(--status-under);
}

.note {
  margin: var(--space-3) 0 0;
  font-size: var(--text-caption);
  color: var(--ink-soft);
}

.confirmation {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--ink-soft);
}

.confirmation a {
  color: var(--primary);
}
</style>
