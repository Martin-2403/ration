<script setup lang="ts">
/**
 * One notice from data-sources.ts, rendered inline: plain runs as text, linked
 * runs as links out of the app (#78). External, so each opens in a new tab with
 * no opener and no referrer.
 */
import type { NoticePart } from '../data-sources'
import { t } from '../i18n'

defineProps<{ parts: readonly NoticePart[] }>()
</script>

<template>
  <template v-for="(part, index) in parts" :key="index">
    <a v-if="part.href" :href="part.href" target="_blank" rel="noopener noreferrer">{{
      t(part.text)
    }}</a>
    <template v-else>{{ t(part.text) }}</template>
  </template>
</template>
