<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'

import { seedFood } from '../data/foods'
import { DECLARATION_NUTRIENTS, type NutrientKey } from '../data/nutrients'
import { labelFor, unitFor } from '../nutrient-display'
import { parseAmount } from '../parse-amount'
import type { NewFood } from '../types'
import { buildUserFood, reviseFood } from '../user-food'

const { source, barcode } = defineProps<{
  /**
   * A food to start from (#51). Present for a clone or a correction, absent
   * when entering something new.
   */
  source?: NewFood
  /**
   * A scanned barcode the lookup could not log (#174). The new food is saved
   * with it, so the next scan of the package finds it in the cache.
   */
  barcode?: string
}>()

const emit = defineEmits<{
  submit: [food: NewFood, grams: number]
  /**
   * A correction stored without logging it (#93): a food and nothing else.
   *
   * `settle` is how the host reports the write: true once it landed, false if it
   * failed. The form keeps what was typed until then, so a failed write loses
   * nothing.
   */
  save: [food: NewFood, settle: (saved: boolean) => void]
}>()

// The seven a label declares, not every nutrient the registry tracks (#56).
// This form is for transcribing a panel, and nobody types 34 values off one;
// micronutrients arrive from the resolver or the generic table (§4). Recording
// them by hand is #80.
const keys: NutrientKey[] = [...DECLARATION_NUTRIENTS]

// Raw strings, because the fields are text inputs and we do the parsing (see
// parse-amount.ts for why a number input is not used here).
const name = ref('')
const grams = ref('')
const values = ref<Record<string, string>>({})

/**
 * Prefills from the source so only the figures that differ have to be typed.
 *
 * `String(value)` rather than formatAmount: display rounding would change a
 * value on the way in, and reviseFood decides what counts as edited by
 * comparing against the original — so a rounded prefill would silently retag
 * every rounded figure as the user's own.
 */
watchEffect(() => {
  if (!source) return

  name.value = source.name
  values.value = Object.fromEntries(
    keys.map((key) => {
      const stored = source.per100g[key]

      // An unknown value is stored as 0; showing that would put a zero in front
      // of the user for a figure nobody knows (§3).
      return [key, stored && stored.source !== 'unknown' ? String(stored.value) : '']
    }),
  )
})

/**
 * A clone under the source's own name is the duplicate #40 set out to remove,
 * arriving by another route — two "Milk, 3.5%" in the picker, distinguishable
 * only by their nutrients.
 */
const nameIsUnchanged = computed(() => source !== undefined && name.value.trim() === source.name)

const parsedGrams = computed(() => parseAmount(grams.value))

const parsedValues = computed(() =>
  keys.map((key) => ({ key, parsed: parseAmount(values.value[key] ?? '') })),
)

/** Value fields holding something that is not a number at all. */
const notNumericValues = computed(() =>
  parsedValues.value
    .filter((entry) => entry.parsed.kind === 'not-a-number')
    .map((entry) => labelFor(entry.key)),
)

const negativeValues = computed(() =>
  parsedValues.value
    .filter((entry) => entry.parsed.kind === 'number' && entry.parsed.value < 0)
    .map((entry) => labelFor(entry.key)),
)

/**
 * What is shown: the value fields plus the amount, which blocks logging only.
 * Built from the two above so what blocks saving the food and what is reported
 * cannot drift apart.
 */
const notNumeric = computed(() =>
  parsedGrams.value.kind === 'not-a-number'
    ? ['Eaten', ...notNumericValues.value]
    : notNumericValues.value,
)

const negative = computed(() =>
  parsedGrams.value.kind === 'number' && parsedGrams.value.value < 0
    ? ['Eaten', ...negativeValues.value]
    : negativeValues.value,
)

const isBad = (key: NutrientKey) => {
  const parsed = parseAmount(values.value[key] ?? '')

  return parsed.kind === 'not-a-number' || (parsed.kind === 'number' && parsed.value < 0)
}

/**
 * Whether the food itself can be stored: a name, and every value either blank
 * or a number. The amount eaten is deliberately not part of it — it describes
 * a meal, not the food, so a correction must not wait on it (#93).
 */
const canSave = computed(
  () =>
    name.value.trim().length > 0 &&
    notNumericValues.value.length === 0 &&
    negativeValues.value.length === 0,
)

const canSubmit = computed(() => {
  if (!canSave.value) return false

  // An amount eaten has no meaningful blank: it is what everything is scaled by.
  return parsedGrams.value.kind === 'number' && parsedGrams.value.value > 0
})

/**
 * Whether correcting the source in place can be stored without logging.
 *
 * Not for a food that ships with the app: seeds are never read back from the
 * store (§13, findFood checks them first), so a stored correction would be
 * shadowed and "updated" would be a claim about nothing.
 */
const canSaveOnly = computed(() => source !== undefined && seedFood(source.id) === undefined)

/** The food as edited, under `id` when it is a revision of the source. */
function editedFood(id?: string): NewFood {
  // Only fields that parsed to a number are passed on. A blank becomes an absent
  // key, recorded as unknown — never as zero (§3).
  const per100g: Partial<Record<NutrientKey, number>> = {}
  for (const { key, parsed } of parsedValues.value) {
    if (parsed.kind === 'number') per100g[key] = parsed.value
  }

  // `keys` is passed as what was asked: this form offers the seven a label
  // declares, so a micronutrient it never showed must carry over rather than
  // be erased (§3, #51).
  return source
    ? reviseFood(source, { name: name.value, asked: keys, per100g }, id ?? crypto.randomUUID())
    : buildUserFood({ name: name.value, per100g, ...(barcode === undefined ? {} : { barcode }) })
}

function reset() {
  name.value = ''
  grams.value = ''
  values.value = {}
}

function submit(mode: 'new' | 'update' = 'new') {
  if (!canSubmit.value) return
  if (mode === 'new' && nameIsUnchanged.value) return

  const amount = parsedGrams.value
  if (amount.kind !== 'number') return

  emit('submit', editedFood(mode === 'update' ? source?.id : undefined), amount.value)
  reset()
}

/** True from the emit until the host settles, so a second press cannot write twice. */
const saving = ref(false)
const saveFailed = ref(false)

/** Stores the correction and nothing else: no amount is read, no entry written (#93). */
function saveOnly() {
  if (!source || !canSaveOnly.value || !canSave.value || saving.value) return

  saving.value = true
  saveFailed.value = false

  emit('save', editedFood(source.id), (saved) => {
    saving.value = false

    if (saved) reset()
    else saveFailed.value = true
  })
}
</script>

<template>
  <div class="card">
    <form novalidate @submit.prevent="submit('new')">
      <!-- Saying this explicitly matters: a blank field becoming a zero is the
           mistake §3 exists to prevent, and the user is the one supplying the
           gap here. -->
      <p class="hint">
        Values are per 100 g. Leave a field blank if you do not know it — blank is recorded as no
        data, never as zero. A comma or a dot both work as the decimal separator.
        <!-- Said where the field's two meanings could be confused: it is an
             amount only when something is being logged (#93). -->
        <template v-if="source">Eaten is only needed to log, not to update a food.</template>
      </p>

      <!-- Shown, not editable: it is what the scan read, and what the next
           scan of the package looks the food up by. -->
      <div v-if="barcode" class="row">
        <span class="label">Barcode</span>
        <span class="barcode" data-test="food-barcode">{{ barcode }}</span>
      </div>

      <div class="row">
        <label for="food-name">Name</label>
        <input id="food-name" v-model="name" type="text" autocomplete="off" />
      </div>

      <div class="row">
        <label for="food-grams">Eaten</label>
        <span class="amount">
          <!-- text, not number: see parse-amount.ts. inputmode keeps the numeric
               keypad on a phone. -->
          <input
            id="food-grams"
            v-model="grams"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            :aria-invalid="parsedGrams.kind === 'not-a-number' || undefined"
          />
          g
        </span>
      </div>

      <div v-for="key in keys" :key="key" class="row">
        <label :for="`food-${key}`">{{ labelFor(key) }}</label>
        <span class="amount">
          <input
            :id="`food-${key}`"
            v-model="values[key]"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            :aria-invalid="isBad(key) || undefined"
          />
          {{ unitFor(key) }} / 100 g
        </span>
      </div>

      <div class="footer">
        <!-- A blocked submit always names what is wrong and where. -->
        <p v-if="notNumeric.length > 0" class="problem" role="status">
          Not a number: {{ notNumeric.join(', ') }}
        </p>
        <p v-else-if="negative.length > 0" class="problem" role="status">
          Cannot be negative: {{ negative.join(', ') }}
        </p>
        <p v-else-if="nameIsUnchanged" class="problem" role="status">
          Give the copy its own name, or update {{ source!.name }} instead.
        </p>
        <p v-if="saveFailed" class="problem" role="status">
          Could not save the correction. Try again.
        </p>

        <!-- Three outcomes from one screen, named at the moment the user knows
             which they meant. Correcting is safe: log entries snapshot their
             totals (§9), so it changes what future logs resolve to and rewrites
             no history. Only the first logs a copy; the second logs against the
             corrected food; the third logs nothing, which is the whole point of
             it (#93).

             Stacked, one to a row: the labels carry the source's name and run
             long, and three pills side by side wrap mid-label at 375px. The
             filled pill stays with the one action most people came for, and the
             two secondaries differ by what they say, not by colour (§15). -->
        <div v-if="source" class="actions">
          <button type="submit" :disabled="!canSubmit || nameIsUnchanged">
            Save as new and log
          </button>
          <button type="button" class="ghost" :disabled="!canSubmit" @click="submit('update')">
            Update {{ source.name }} and log
          </button>
          <button
            v-if="canSaveOnly"
            type="button"
            class="ghost"
            :disabled="!canSave || saving"
            @click="saveOnly"
          >
            Update {{ source.name }} without logging
          </button>
        </div>
        <button v-else type="submit" :disabled="!canSubmit">Save and log</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}

.hint {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--ink-soft);
}

.row {
  display: grid;
  grid-template-columns: 8rem 1fr;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) 0;
  border-top: 1px solid var(--line);
}

.row:first-of-type {
  margin-top: var(--space-4);
}

label,
.label {
  color: var(--ink-soft);
  font-size: var(--text-caption);
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
}

/* A figure read digit by digit against the package. */
.barcode {
  font-feature-settings: var(--figures-tabular);
  overflow-wrap: anywhere;
}

input {
  font: inherit;
  color: var(--ink);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  padding: var(--space-2) var(--space-3);
  transition: border-color var(--motion-fast) var(--ease-out);
}

input:hover {
  border-color: var(--ink-soft);
}

input[type='number'] {
  width: 6rem;
  text-align: right;
  font-feature-settings: var(--figures-tabular);
}

input[type='text'] {
  width: 100%;
}

.amount {
  color: var(--ink-soft);
  font-size: var(--text-caption);
}

.footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  /* Wraps because the variation footer carries a message above its buttons. */
  flex-wrap: wrap;
  gap: var(--space-3) var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

/* Paired with text, never colour alone (§15). */
.problem {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--status-under);
}

input[aria-invalid='true'] {
  border-color: var(--status-under);
}

button {
  font: inherit;
  font-weight: var(--weight-medium);
  color: var(--surface);
  background: var(--primary);
  border: none;
  border-radius: var(--radius-pill);
  padding: var(--space-2) var(--space-5);
  cursor: pointer;
  transition: background var(--motion-fast) var(--ease-out);
}

button:hover:not(:disabled) {
  background: var(--primary-strong);
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}

/* Each action on its own row, the width of the card. A long food name wraps
   inside its own button rather than pushing a neighbour off the screen. */
.actions {
  display: grid;
  flex: 1 1 100%;
  gap: var(--space-2);
}

.actions button {
  overflow-wrap: anywhere;
}

/* Secondary, because correcting the source is the rarer intent and §15 reserves
   the filled pill for the primary action on a surface. */
.ghost {
  color: var(--ink-soft);
  background: none;
  border: 1px solid var(--line);
}

.ghost:hover:not(:disabled) {
  color: var(--ink);
  background: none;
  border-color: var(--ink-soft);
}
</style>
