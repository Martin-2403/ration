<script setup lang="ts">
/**
 * The barcode step: the live camera, a photo fallback, and what went wrong when
 * neither works (§12, #173).
 *
 * `decoded` is the seam to the rest of the app: LogView moves on to the lookup
 * and quick-log the moment it fires (#174), so the decoded ending below shows
 * only where no host takes the code.
 *
 * No Back of its own: the host's labelled Back is the one control for the page
 * (#95), and leaving by it unmounts this, which stops the camera.
 */
import { computed, onMounted, useTemplateRef, watch } from 'vue'

import { useBarcodeScanner, type ScannedBarcode } from '../composables/useBarcodeScanner'
import { t } from '../i18n'

const emit = defineEmits<{
  decoded: [barcode: ScannedBarcode]
  /** Asks the host for its hand-entry form; this step does not build another. */
  manual: []
}>()

const video = useTemplateRef<HTMLVideoElement>('video')
const fileInput = useTemplateRef<HTMLInputElement>('file')

const { status, start, stop, decodeFile } = useBarcodeScanner(video)

/**
 * Entering the step was the tap that asked for the camera, so it starts here
 * rather than behind a second button. iOS wants the request close to a gesture.
 */
onMounted(start)

watch(status, (now) => {
  if (now.kind === 'decoded') emit('decoded', now.barcode)
})

/** The printed names on the package, not the detector's identifiers. */
const FORMAT_NAMES: Record<string, string> = {
  ean_13: 'EAN-13',
  ean_8: 'EAN-8',
  upc_a: 'UPC-A',
  upc_e: 'UPC-E',
}

const formatName = (format: string) => FORMAT_NAMES[format] ?? format

const live = computed(() => status.value.kind === 'starting' || status.value.kind === 'scanning')

/** One sentence for whatever is on screen, read out by the live region below. */
const message = computed(() => {
  const now = status.value

  switch (now.kind) {
    case 'error':
      return t(`scanner.error.${now.reason}`)
    case 'decoded':
      return t('scanner.status.decoded', {
        format: formatName(now.barcode.format),
        value: now.barcode.value,
      })
    default:
      return t(`scanner.status.${now.kind}`)
  }
})

/**
 * The camera cannot come back in these, so offering to retry would be a button
 * that fails the same way every time.
 */
const cameraUnavailable = computed(
  () =>
    status.value.kind === 'error' &&
    (status.value.reason === 'insecure' || status.value.reason === 'unsupported'),
)

const cameraAction = computed(() => {
  if (live.value || status.value.kind === 'reading' || cameraUnavailable.value) return undefined

  return status.value.kind === 'idle' ? t('scanner.startCamera') : t('scanner.retryCamera')
})

/**
 * The camera is stopped before the picker opens: on a phone the picker is the
 * camera app or the photo library, which cannot open the camera while this
 * page holds it, and hiding the page would stop it anyway.
 */
function choosePhoto() {
  stop()
  fileInput.value?.click()
}

function photoChosen(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]

  // Cleared so choosing the same photo again still fires `change`.
  input.value = ''

  if (file) void decodeFile(file)
  else void start()
}
</script>

<template>
  <section class="card">
    <p v-if="live" class="hint">{{ t('scanner.hint') }}</p>

    <!-- In the DOM throughout, so the stream always has an element to attach to;
         shown only while it has something to show. -->
    <div v-show="live" class="viewport">
      <video ref="video" :aria-label="t('scanner.videoLabel')" muted playsinline autoplay />
      <span class="guide" aria-hidden="true" />
    </div>

    <!-- The one live region: every state change is one sentence here, so a
         screen reader hears "Looking for a barcode", the error, or the code. -->
    <p
      class="status"
      :class="{ problem: status.kind === 'error' }"
      role="status"
      aria-live="polite"
      data-test="scanner-status"
    >
      {{ message }}
    </p>

    <dl v-if="status.kind === 'decoded'" class="result">
      <div>
        <dt>{{ t('scanner.barcode') }}</dt>
        <dd class="code">{{ status.barcode.value }}</dd>
      </div>
      <div>
        <dt>{{ t('scanner.format') }}</dt>
        <dd>{{ formatName(status.barcode.format) }}</dd>
      </div>
    </dl>

    <div class="footer">
      <button v-if="status.kind === 'decoded'" type="button" @click="start">
        {{ t('scanner.scanAgain') }}
      </button>

      <template v-else>
        <button v-if="cameraAction" type="button" @click="start">{{ cameraAction }}</button>
        <!-- Secondary beside a live or retryable camera; the main way in only
             when the camera cannot be had at all. -->
        <button
          type="button"
          :class="{ ghost: !cameraUnavailable }"
          :disabled="status.kind === 'reading'"
          @click="choosePhoto"
        >
          {{ t('scanner.photo') }}
        </button>
      </template>
    </div>

    <!-- A way out in every state, styled as the link it is: the hand-entry form
         is the host's, and this only goes there. -->
    <button type="button" class="link" @click="emit('manual')">{{ t('scanner.byHand') }}</button>

    <!-- The system picker offers both the camera and the library when no
         `capture` is set; with it, phones open the camera only and a photo
         already taken could not be chosen. Kept out of the tab order and the
         accessibility tree: the button above is the control. -->
    <input
      ref="file"
      class="visually-hidden"
      type="file"
      accept="image/*"
      tabindex="-1"
      aria-hidden="true"
      @change="photoChosen"
      @cancel="start"
    />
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

.hint,
.status {
  margin: 0;
  font-size: var(--text-caption);
  color: var(--ink-soft);
}

/* The sentence says what failed; the colour is a second signal, never the
   only one (§15). */
.status.problem {
  color: var(--status-under);
}

.viewport {
  position: relative;
  overflow: hidden;
  border-radius: var(--radius-control);
  background: var(--ink);
  width: 100%;
  aspect-ratio: 4 / 3;
  /* Capped so the actions stay on screen at desktop width; the video is
     cropped to the box (object-fit), never squashed. */
  max-height: min(60vh, 22rem);
}

video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* A wide frame to aim with, the shape of a retail barcode. Decorative: the
   decoder reads the whole frame, not just this box. The accent rather than
   --surface, which is near-black in dark mode while the feed is not. */
.guide {
  position: absolute;
  inset: 30% 12%;
  border: 2px solid var(--primary);
  border-radius: var(--radius-control);
  opacity: 0.8;
  pointer-events: none;
}

/* Sized to content rather than two equal columns, which broke a 13-digit code
   over two lines at 375px. */
.result {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-6);
  margin: 0;
}

.result dt {
  color: var(--ink-soft);
  font-size: var(--text-caption);
  letter-spacing: var(--tracking-eyebrow);
  text-transform: uppercase;
}

.result dd {
  margin: 0;
}

/* A single figure worth reading digit by digit against the package (§15). */
.result .code {
  font-family: var(--font-mono);
  font-size: var(--text-section);
  overflow-wrap: anywhere;
}

/* Stacked at full width on a phone: pills of different lengths wrapped
   right-aligned read as a ragged column. A row once both fit beside each other. */
.footer {
  display: grid;
  gap: var(--space-3);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

@media (min-width: 36rem) {
  .footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
  }
}

button {
  /* The touch-target floor AppNav documents (§15). */
  min-height: 44px;
  font: inherit;
  font-weight: var(--weight-medium);
  color: var(--surface);
  background: var(--primary);
  border: 1px solid var(--primary);
  border-radius: var(--radius-pill);
  padding: var(--space-2) var(--space-5);
  cursor: pointer;
  transition:
    background-color var(--motion-fast) var(--ease-out),
    border-color var(--motion-fast) var(--ease-out);
}

button:hover:not(:disabled) {
  background: var(--primary-strong);
  border-color: var(--primary-strong);
}

button.ghost {
  color: var(--ink-soft);
  background: none;
  border-color: var(--line);
}

button.ghost:hover:not(:disabled) {
  color: var(--ink);
  background: none;
  border-color: var(--ink-soft);
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}

button.link {
  justify-self: end;
  font-weight: var(--weight-regular);
  color: var(--primary);
  background: none;
  border: none;
  padding: var(--space-2) 0;
  text-decoration: underline;
  text-underline-offset: 0.2em;
}

button.link:hover {
  color: var(--primary-strong);
  background: none;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
