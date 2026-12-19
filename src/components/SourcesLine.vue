<script setup lang="ts">
/**
 * The "Sources" footer on Day and Evaluation (#78): names only the sources
 * behind the figures on screen, and points to the full notices in Settings.
 * Renders nothing when no shown figure draws on any source.
 */
import { computed, useId } from 'vue'

import { DATA_SOURCES_HASH, sourcesFor, type ShownFigure } from '../data-sources'
import { t } from '../i18n'
import NoticeText from './NoticeText.vue'

const { figures } = defineProps<{ figures: readonly ShownFigure[] }>()

const sources = computed(() => sourcesFor(figures))

/** Unique per instance, so two lines can never share a heading id. */
const headingId = useId()
</script>

<template>
  <footer v-if="sources.length > 0" class="sources" :aria-labelledby="headingId">
    <h2 :id="headingId" class="eyebrow">{{ t('dataSources.footer.heading') }}</h2>

    <ul>
      <li v-for="source in sources" :key="source.id" :data-source="source.id">
        <NoticeText :parts="source.short" />
      </li>
    </ul>

    <p>
      {{ t('dataSources.footer.before')
      }}<RouterLink :to="{ name: 'settings', hash: DATA_SOURCES_HASH }">{{
        t('dataSources.footer.settings')
      }}</RouterLink
      >{{ t('dataSources.footer.after') }}
    </p>
  </footer>
</template>

<style scoped>
.sources {
  display: grid;
  gap: var(--space-2);
  font-size: var(--text-caption);
  color: var(--ink-soft);
  /* A long licence name or URL-like title wraps rather than widening the page. */
  overflow-wrap: anywhere;
}

.eyebrow {
  font-size: var(--text-caption);
  font-weight: var(--weight-medium);
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
}

ul {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

p {
  margin: 0;
}
</style>
