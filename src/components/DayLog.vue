<script setup lang="ts">
import { Trash2 } from '@lucide/vue'
import { ref } from 'vue'

import type { NutrientTotal } from '../data/nutrients'
import { formatAmount, hasNoData } from '../nutrient-display'
import type { LogEntry, StoredLogEntry } from '../types'
import EditCloseIcon from './EditCloseIcon.vue'
import EntryEditor from './EntryEditor.vue'
import IconAction from './IconAction.vue'

const { entries } = defineProps<{ entries: LogEntry[] }>()

const emit = defineEmits<{
  remove: [id: number]
  /** The open editor's kcal preview, passed up for the sources line (#78). */
  editing: [energy: NutrientTotal | undefined]
}>()

const editingId = ref<number | null>(null)

const time = (ts: number) =>
  new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/**
 * Passes an editor's kcal preview up (#78). A closing editor's `undefined` is
 * dropped when another editor is already open: switching from one entry's
 * editor to an earlier one's mounts the new editor, which sends its preview,
 * before the old one unmounts — and the old one's clear would then wipe it.
 */
function forwardShown(id: number, energy: NutrientTotal | undefined) {
  if (energy === undefined && editingId.value !== null && editingId.value !== id) return

  emit('editing', energy)
}

/** Entries always have an id once stored; narrowing it keeps the editor honest. */
const stored = (entry: LogEntry) => entry as StoredLogEntry
</script>

<template>
  <section class="card">
    <p class="eyebrow">Logged</p>

    <p v-if="entries.length === 0" class="empty">
      Nothing logged yet. An empty day is not a zero-intake day.
    </p>

    <ul v-else>
      <li v-for="entry in entries" :key="entry.id">
        <div class="summary">
          <span class="time">{{ time(entry.timestamp) }}</span>
          <span class="name">{{ entry.name }}</span>
          <span class="kcal">
            {{
              entry.totals.energy && !hasNoData(entry.totals.energy)
                ? `${formatAmount('energy', entry.totals.energy.amount)} kcal`
                : 'No data'
            }}
          </span>
          <span class="entry-actions">
            <!-- Still one control that toggles the inline editor: the Pencil
                 morphs into an X in the same slot while it is open. The accessible
                 name stays "Edit ..." and aria-expanded carries the state;
                 title is only the tooltip. -->
            <IconAction
              variant="edit"
              :title="editingId === entry.id ? 'Close' : 'Edit'"
              :aria-label="`Edit ${entry.name}`"
              :aria-expanded="editingId === entry.id"
              @click="editingId = editingId === entry.id ? null : entry.id!"
            >
              <EditCloseIcon :open="editingId === entry.id" />
            </IconAction>
            <IconAction
              variant="danger"
              title="Remove"
              :aria-label="`Remove ${entry.name}`"
              @click="emit('remove', entry.id!)"
            >
              <Trash2 :size="20" :stroke-width="1.5" aria-hidden="true" />
            </IconAction>
          </span>
        </div>

        <EntryEditor
          v-if="editingId === entry.id"
          :entry="stored(entry)"
          @done="editingId = null"
          @shown="forwardShown(entry.id!, $event)"
        />
      </li>
    </ul>
  </section>
</template>

<style scoped>
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}

.eyebrow {
  margin: 0 0 var(--space-3);
  font-size: var(--text-caption);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
  color: var(--ink-soft);
}

.empty {
  margin: 0;
  color: var(--ink-soft);
}

ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

li {
  padding: var(--space-3) 0;
  border-top: 1px solid var(--line);
}

.summary {
  display: grid;
  grid-template-columns: auto 1fr auto auto;
  align-items: center;
  gap: var(--space-4);
}

/* A grid item is min-width: auto, so the name's own longest word set a floor
   and the row could not shrink below the sum of the row's tracks — which
   widened the whole page rather than clipping (#109, the same fault #102
   fixed on the log screen). overflow-wrap covers a single word too long for
   the column on its own, which a phone-length dish name can still manage. */
.name {
  min-width: 0;
  overflow-wrap: anywhere;
}

.time,
.kcal {
  color: var(--ink-soft);
  font-feature-settings: var(--figures-tabular);
}

.kcal {
  text-align: right;
}

.entry-actions {
  display: flex;
  gap: var(--space-1);
}

/* The row's four tracks need about 430px with their gaps, which a phone does
   not have: below that it folds to three lines — time and kcal share the
   top one as a meta row, the name gets its own, and the actions sit
   right-aligned on a third. Measured against this row rather than reused
   from elsewhere — the same reasoning as MealBuilder's 34rem (#102): a
   breakpoint guessed from a different row is a coincidence, not a fit. */
@media (max-width: 30rem) {
  .summary {
    grid-template-columns: auto 1fr;
    grid-template-areas:
      'time kcal'
      'name name'
      'actions actions';
    row-gap: var(--space-2);
  }

  .time {
    grid-area: time;
  }

  .kcal {
    grid-area: kcal;
  }

  .name {
    grid-area: name;
  }

  .entry-actions {
    grid-area: actions;
    justify-content: flex-end;
  }
}
</style>
