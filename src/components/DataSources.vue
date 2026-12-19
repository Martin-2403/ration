<script setup lang="ts">
/**
 * Settings' "Data sources" section (#78): every source the app uses, with its
 * full notice or citation. The footer lines on Day and Evaluation link here by
 * the section's id; the heading takes focus when they do (see SettingsView).
 */
import { DATA_SOURCES, DATA_SOURCES_SECTION_ID } from '../data-sources'
import { t } from '../i18n'
import NoticeText from './NoticeText.vue'
</script>

<template>
  <section :id="DATA_SOURCES_SECTION_ID" class="card" aria-labelledby="data-sources-heading">
    <h2 id="data-sources-heading" tabindex="-1">{{ t('dataSources.settings.heading') }}</h2>
    <p class="intro">{{ t('dataSources.settings.intro') }}</p>

    <div v-for="source in DATA_SOURCES" :key="source.id" class="source" :data-source="source.id">
      <h3>{{ t(source.name) }}</h3>
      <p v-for="(paragraph, index) in source.full" :key="index">
        <NoticeText :parts="paragraph" />
      </p>
    </div>
  </section>
</template>

<style scoped>
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  padding: var(--space-5);
  overflow-wrap: anywhere;
  /* Clear of the top edge when the footer link scrolls it into view. */
  scroll-margin-top: var(--space-4);
}

/* AppNav becomes a sticky top bar at this width: its 44px links plus their
   12px padding either side, and the hairline, sit above the margin. */
@media (min-width: 30rem) {
  .card {
    scroll-margin-top: calc(2.75rem + 2 * var(--space-3) + 1px + var(--space-4));
  }
}

h2 {
  margin: 0 0 var(--space-3);
  font-size: var(--text-section);
  font-weight: var(--weight-medium);
}

/* Focused only as the target of the footer link, so a screen reader starts
   reading here; it is not a control, so no ring on that programmatic focus. */
h2:focus:not(:focus-visible) {
  outline: none;
}

.intro {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--ink-soft);
}

.source {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
}

h3 {
  font-size: var(--text-body);
  font-weight: var(--weight-medium);
}

.source p {
  margin: 0;
}
</style>
