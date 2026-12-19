<script setup lang="ts">
/**
 * What follows a decoded barcode: the lookup, then the food it found and an
 * amount to log, or why nothing can be logged and the way on (#174).
 *
 * The lookup runs here rather than in LogView so that leaving drops it: Back
 * unmounts this step, and a result that arrives afterwards is ignored. Nothing
 * is logged without a tap on "Log it", so a late result can neither write an
 * entry nor move the page.
 *
 * Logging itself is the host's: it emits `log` and LogView writes the entry
 * through the same guards as every other surface. No Back of its own (#95).
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { DECLARATION_NUTRIENTS, type NutrientKey, type NutrientValue } from '../data/nutrients'
import { t } from '../i18n'
import { formatAmount, labelFor, unitFor } from '../nutrient-display'
import { ODBL_URL, offProductPageUrl } from '../off'
import { parseAmount } from '../parse-amount'
import { resolveBarcode, type Incomplete, type ResolveResult } from '../resolver'
import { useConfigStore } from '../stores/config'
import type { Food } from '../types'

const { barcode, writing = false } = defineProps<{
  barcode: string
  /** True while the host is writing the entry; the log button waits for it. */
  writing?: boolean
}>()

const emit = defineEmits<{
  log: [food: Food, grams: number]
  /** Hand entry for this barcode, which the food is then saved with. */
  manual: [barcode: string]
}>()

const config = useConfigStore()

type State =
  | { kind: 'resolving' }
  | { kind: 'resolved'; result: ResolveResult; retryTime?: string }
  /** `resolveBarcode` threw: a storage failure on this device, not an OFF answer. */
  | { kind: 'error' }

const state = ref<State>({ kind: 'resolving' })

/** Typed, not a number: the field is text and we parse it (see parse-amount.ts). */
const gramsInput = ref('')

/**
 * Which lookup is current. Bumped by each new one and by leaving, so a result
 * for a lookup that has been replaced or abandoned is dropped on arrival.
 */
let run = 0

/** When a rate-limited lookup may be retried, as a local time. */
function retryTimeOf(reason: ResolveResult | Incomplete | undefined): string | undefined {
  if (reason?.kind !== 'rate-limited') return undefined

  return new Date(reason.retryAt).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

async function lookUp() {
  const mine = ++run
  state.value = { kind: 'resolving' }

  let result: ResolveResult
  try {
    result = await resolveBarcode(barcode, config.trackedNutrients)
  } catch {
    if (mine === run) state.value = { kind: 'error' }
    return
  }

  if (mine !== run) return

  const reason = result.kind === 'found' ? result.incomplete : result
  state.value = { kind: 'resolved', result, retryTime: retryTimeOf(reason) }

  // The package's own serving when OFF states one in grams; otherwise blank,
  // so an amount nobody chose is never logged.
  if (result.kind === 'found' && result.food.servingWeight !== undefined) {
    gramsInput.value = String(result.food.servingWeight)
  }
}

onMounted(lookUp)
onBeforeUnmount(() => {
  run++
})

const found = computed(() =>
  state.value.kind === 'resolved' && state.value.result.kind === 'found'
    ? state.value.result
    : undefined,
)

/** A value that says something: present and not `unknown`. A known 0 counts (§3). */
const isKnown = (value: NutrientValue | undefined): value is NutrientValue =>
  value !== undefined && value.source !== 'unknown'

/** Tracked nutrients the found food has no value for — shown and logged as no data. */
const missing = computed(() => {
  const food = found.value?.food
  if (!food) return 0

  return config.trackedNutrients.filter((key) => !isKnown(food.per100g[key])).length
})

/**
 * Whether there is anything to log. With every tracked value unknown an entry
 * would add a food to the day that counts as nothing eaten, so it is refused
 * and hand entry offered instead (§3).
 */
const loggable = computed(
  () => found.value !== undefined && missing.value < config.trackedNutrients.length,
)

/** The label's own declaration, per 100 g, like the day summary shows (#56). */
const rows = computed(() => {
  const food = found.value?.food
  if (!food) return []

  return DECLARATION_NUTRIENTS.map((key: NutrientKey) => ({ key, value: food.per100g[key] }))
})

const anyEstimated = computed(() => rows.value.some((row) => row.value?.source === 'off-estimated'))

/**
 * Whether any value came from Open Food Facts, which is what obliges the
 * notice (ODbL §4.3, #78). Read off the values rather than `origin`: a cached
 * food may be the user's own, and a seed carries no OFF data.
 */
const fromOff = computed(() =>
  Object.values(found.value?.food.per100g ?? {}).some((value) => value?.source.startsWith('off-')),
)

const amount = computed(() => parseAmount(gramsInput.value))
/** Zero parses as a number but is not an amount of food, so it is refused here. */
const grams = computed(() =>
  amount.value.kind === 'number' && amount.value.value > 0 ? amount.value.value : undefined,
)

/** The sentence for whatever stopped the lookup short of a loggable food. */
const problem = computed(() => {
  const now = state.value

  if (now.kind === 'error') return t('scanResult.failure.error')
  if (now.kind !== 'resolved') return undefined

  const result = now.result

  switch (result.kind) {
    case 'found':
      return loggable.value ? undefined : t('scanResult.allUnknown', { name: result.food.name })
    case 'not-found':
      return t('scanResult.notFound')
    case 'rejected':
      return t('scanResult.failure.rejected', { status: result.status })
    case 'rate-limited':
      return t('scanResult.failure.rate-limited', { time: now.retryTime })
    default:
      return t(`scanResult.failure.${result.kind}`)
  }
})

/** Why some values are missing for now, when the lookup could not fill them. */
const incompleteNote = computed(() => {
  const now = state.value
  const reason = found.value?.incomplete
  if (!reason || now.kind !== 'resolved') return undefined

  if (reason.kind === 'rejected') {
    return t('scanResult.incomplete.rejected', { status: reason.status })
  }
  if (reason.kind === 'rate-limited') {
    return t('scanResult.incomplete.rate-limited', { time: now.retryTime })
  }
  return t(`scanResult.incomplete.${reason.kind}`)
})

/**
 * Another lookup could turn out differently: OFF was not heard, or this device
 * failed. Not offered after OFF answered, which a repeat would only repeat.
 */
const canRetry = computed(() => {
  const now = state.value
  if (now.kind === 'error') return true
  if (now.kind !== 'resolved') return false

  const reason = now.result.kind === 'found' ? now.result.incomplete : now.result
  return (
    reason !== undefined && reason.kind !== 'not-found' && reason.kind !== 'unreadable-nutrition'
  )
})

function log() {
  const food = found.value?.food
  if (food && loggable.value && grams.value !== undefined && !writing) {
    emit('log', food, grams.value)
  }
}
</script>

<template>
  <section class="card" :aria-busy="state.kind === 'resolving' || undefined">
    <p v-if="state.kind === 'resolving'" class="status" role="status">
      {{ t('scanResult.looking', { barcode }) }}
    </p>

    <template v-else-if="found && loggable">
      <div class="head">
        <p class="name">{{ found.food.name }}</p>
        <p class="code">{{ t('scanResult.barcode') }} {{ barcode }}</p>
      </div>

      <div>
        <p class="eyebrow">{{ t('scanResult.per100g') }}</p>
        <dl class="rows">
          <template v-for="row in rows" :key="row.key">
            <dt>{{ labelFor(row.key) }}</dt>
            <dd>
              <!-- An unknown is stored as 0; showing that would put a zero in
                   front of the user for a figure nobody knows (§3). -->
              <span v-if="!isKnown(row.value)" class="muted">{{ t('scanResult.noData') }}</span>
              <template v-else>
                <span :class="{ estimated: row.value.source === 'off-estimated' }">
                  {{ formatAmount(row.key, row.value.value) }} {{ unitFor(row.key) }}
                </span>
                <!-- Provenance in words, not only the underline (§15). -->
                <span v-if="row.value.source === 'off-estimated'" class="note">{{
                  ` ${t('scanResult.estimated')}`
                }}</span>
              </template>
            </dd>
          </template>
        </dl>
        <p v-if="anyEstimated" class="note legend">{{ t('scanResult.estimatedLegend') }}</p>
      </div>

      <p v-if="missing > 0" class="note" data-test="scan-missing">
        {{ t('scanResult.missing', { missing, tracked: config.trackedNutrients.length }) }}
      </p>
      <p v-if="incompleteNote" class="note" data-test="scan-incomplete">{{ incompleteNote }}</p>

      <div class="row">
        <label for="scan-grams">{{ t('scanResult.eaten') }}</label>
        <span class="amount">
          <!-- text, not number: see parse-amount.ts. -->
          <input
            id="scan-grams"
            v-model="gramsInput"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            :aria-invalid="amount.kind === 'not-a-number' || undefined"
          />
          g
        </span>
      </div>

      <div class="footer">
        <p v-if="grams === undefined" class="problem" role="status">
          {{ t('scanResult.needsAmount') }}
        </p>
        <button type="button" :disabled="grams === undefined || writing" @click="log">
          {{ t('scanResult.log') }}
        </button>
      </div>

      <!-- Wherever OFF's figures are shown (ODbL §4.3); the product page is
           what OFF's terms ask a single product's data to link to (#78). -->
      <p v-if="fromOff" class="attribution" data-test="off-attribution">
        {{ t('scanResult.attribution.before')
        }}<a :href="offProductPageUrl(barcode)" target="_blank" rel="noopener noreferrer">{{
          t('scanResult.attribution.off')
        }}</a
        >{{ t('scanResult.attribution.middle')
        }}<a :href="ODBL_URL" target="_blank" rel="noopener noreferrer">{{
          t('scanResult.attribution.odbl')
        }}</a
        >{{ t('scanResult.attribution.after') }}
      </p>
    </template>

    <template v-else>
      <p class="code">{{ t('scanResult.barcode') }} {{ barcode }}</p>
      <p class="problem" role="status" data-test="scan-problem">{{ problem }}</p>
      <p v-if="incompleteNote" class="note" data-test="scan-incomplete">{{ incompleteNote }}</p>

      <div class="footer">
        <button v-if="canRetry" type="button" class="ghost" @click="lookUp">
          {{ t('scanResult.tryAgain') }}
        </button>
        <button type="button" @click="emit('manual', barcode)">{{ t('scanResult.byHand') }}</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.card {
  display: grid;
  gap: var(--space-4);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}

p {
  margin: 0;
}

.status,
.note,
.attribution {
  font-size: var(--text-caption);
  color: var(--ink-soft);
}

.head {
  display: grid;
  gap: var(--space-1);
}

.name {
  font-size: var(--text-section);
  font-weight: var(--weight-medium);
  overflow-wrap: anywhere;
}

/* Read digit by digit against the package. */
.code {
  font-size: var(--text-caption);
  color: var(--ink-soft);
  font-feature-settings: var(--figures-tabular);
  overflow-wrap: anywhere;
}

.eyebrow,
label {
  color: var(--ink-soft);
  font-size: var(--text-caption);
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
}

.eyebrow {
  margin-bottom: var(--space-2);
  font-weight: var(--weight-medium);
}

.rows {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--space-2) var(--space-4);
  margin: 0;
  font-feature-settings: var(--figures-tabular);
}

dt {
  color: var(--ink-soft);
}

dd {
  margin: 0;
  text-align: right;
}

/* Provenance without relying on colour (§15), paired with the "est." tag. */
.estimated {
  border-bottom: 1px dotted var(--ink-soft);
}

.muted {
  color: var(--ink-soft);
}

.legend {
  margin-top: var(--space-2);
}

.row {
  display: grid;
  grid-template-columns: 5rem 1fr;
  align-items: center;
  gap: var(--space-3);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

.amount {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--ink-soft);
}

input {
  font: inherit;
  color: var(--ink);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  padding: var(--space-2) var(--space-3);
  width: 5rem;
  min-width: 0;
  min-height: 44px;
  box-sizing: border-box;
  text-align: right;
  font-feature-settings: var(--figures-tabular);
  transition: border-color var(--motion-fast) var(--ease-out);
}

input:hover {
  border-color: var(--ink-soft);
}

input[aria-invalid='true'] {
  border-color: var(--status-under);
}

.footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-3);
}

/* Paired with text, never colour alone (§15). */
.problem {
  font-size: var(--text-caption);
  color: var(--status-under);
}

.footer .problem {
  margin-right: auto;
}

button {
  font: inherit;
  font-weight: var(--weight-medium);
  color: var(--surface);
  background: var(--primary);
  border: none;
  border-radius: var(--radius-pill);
  padding: var(--space-2) var(--space-5);
  min-height: 44px;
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

.attribution a {
  color: var(--primary);
}
</style>
