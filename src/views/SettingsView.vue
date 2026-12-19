<script setup lang="ts">
import { nextTick, watch } from 'vue'
import { useRoute } from 'vue-router'

import { focusBackupForm } from '../backup/focus-export'
import { BACKUP_SECTION_HASH } from '../backup/nudge'
import BackupExport from '../components/BackupExport.vue'
import BackupRestore from '../components/BackupRestore.vue'
import DataSources from '../components/DataSources.vue'
import GoalForm from '../components/GoalForm.vue'
import StoragePanel from '../components/StoragePanel.vue'
import { DATA_SOURCES_HASH, DATA_SOURCES_SECTION_ID } from '../data-sources'

const route = useRoute()

/**
 * Sent here to a section by its hash. From the backup prompt (#147): bring the
 * export form into view and put the cursor in its first field, so the passphrase
 * is the next thing to do. Watched as well as read on arrival, because tapping
 * the prompt's button while Settings is already mounted changes only the hash.
 */
watch(
  () => route.hash,
  async (hash) => {
    if (hash === BACKUP_SECTION_HASH) {
      await nextTick()
      focusBackupForm()
    } else if (hash === DATA_SOURCES_HASH) {
      // From a sources footer on Day or Evaluation (#78). The router has no
      // scrollBehavior, so the section is brought into view here, and its
      // heading takes focus so reading continues from it.
      await nextTick()
      const section = document.getElementById(DATA_SOURCES_SECTION_ID)
      section?.scrollIntoView?.({ block: 'start' })
      section?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
    }
  },
  { immediate: true, flush: 'post' },
)
</script>

<template>
  <div class="page">
    <h1>Settings</h1>

    <GoalForm />

    <StoragePanel>
      <BackupExport />
      <BackupRestore />
    </StoragePanel>

    <DataSources />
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
   the column rather than shrinking — the log screen's #102 and the day
   screen's #109, guarded here before a wide row can trigger it (#114). The
   goal rows are folded below 38rem in GoalForm.vue so the guard does not turn
   an overflow into a clip. */
.page > * {
  min-width: 0;
}

h1 {
  margin: 0;
  font-size: var(--text-section);
  font-weight: var(--weight-medium);
}
</style>
