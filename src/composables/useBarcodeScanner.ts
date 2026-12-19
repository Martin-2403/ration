/**
 * The camera, the scan loop and the decoder behind the barcode step (§12, #173).
 *
 * Owns the one `MediaStream` and is the only thing that stops it. The stream is
 * a camera light on someone's phone and a battery drain, so it goes the moment
 * it is not needed: on `stop()`, on a decode, when the page is hidden, and when
 * the component using this unmounts — which is how Back and every other
 * navigation away reach it.
 *
 * Each start or photo read takes a new `run`, and anything that resolves for an
 * older one is dropped: a `getUserMedia` that grants after the step was left
 * has its tracks stopped on arrival instead of lighting the camera behind a
 * screen that no longer shows it.
 */
import { onBeforeUnmount, onMounted, shallowRef, type Ref } from 'vue'

import {
  createDetector,
  SCAN_FORMATS,
  type Detector,
  type DetectorFactory,
} from '../barcode-decoder'

/** Why scanning stopped short. Each one has its own copy and its own way out. */
export type ScanErrorReason =
  /** Not HTTPS: browsers hide the camera entirely (`mediaDevices` is undefined). */
  | 'insecure'
  /** No `getUserMedia` at all, in a secure context. */
  | 'unsupported'
  /** Permission refused, or camera use disabled for the page. */
  | 'denied'
  /** No camera, or none that satisfies the constraints. */
  | 'no-camera'
  /** A camera exists but would not start or play — often another app holds it. */
  | 'stream-failed'
  /** The decoder (native or WASM) could not be loaded or keeps failing. */
  | 'decoder'
  /** A photo was read and nothing in it decoded. */
  | 'no-barcode'

export interface ScannedBarcode {
  value: string
  /** The detector's format name, e.g. `ean_13`. */
  format: string
}

export type ScanStatus =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'scanning' }
  /** A photo is being decoded. */
  | { kind: 'reading' }
  | { kind: 'error'; reason: ScanErrorReason }
  | { kind: 'decoded'; barcode: ScannedBarcode }

export interface ScannerOptions {
  /** Defaults to `navigator.mediaDevices`, which is undefined outside a secure context. */
  mediaDevices?: () => Pick<MediaDevices, 'getUserMedia'> | undefined
  isSecureContext?: () => boolean
  createDetector?: DetectorFactory
  /** Pause between one frame's decode finishing and the next starting, in ms. */
  interval?: number
}

/**
 * Consecutive failed frame decodes before the decoder counts as broken. One
 * frame can fail for passing reasons (a video not yet sized); a decoder that
 * never succeeds would otherwise leave a camera that silently finds nothing.
 */
const MAX_FRAME_FAILURES = 10

/** `getUserMedia`'s DOMException names, mapped to what the screen can say about them. */
export function cameraErrorReason(error: unknown): ScanErrorReason {
  const name = (error as { name?: unknown } | null)?.name

  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'no-camera'
    default:
      // NotReadableError (the camera is busy elsewhere), AbortError, and
      // anything a browser invents later: the camera exists and did not start.
      return 'stream-failed'
  }
}

const stopTracks = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop())

export function useBarcodeScanner(
  video: Ref<HTMLVideoElement | null | undefined>,
  options: ScannerOptions = {},
) {
  const mediaDevices =
    options.mediaDevices ?? (() => globalThis.navigator?.mediaDevices as MediaDevices | undefined)
  const isSecureContext = options.isSecureContext ?? (() => globalThis.isSecureContext === true)
  const factory = options.createDetector ?? createDetector
  const interval = options.interval ?? 120

  const status = shallowRef<ScanStatus>({ kind: 'idle' })

  let stream: MediaStream | undefined
  let run = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  /** True when hiding the page stopped a live camera, so showing it again restarts it. */
  let resumeOnVisible = false

  /** Shared by the camera and the photo path; dropped on failure so a retry loads afresh. */
  let detector: Promise<Detector> | undefined

  function loadDetector() {
    detector ??= factory(SCAN_FORMATS).catch((error: unknown) => {
      detector = undefined
      throw error
    })

    return detector
  }

  /** Ends whatever is running — loop, pending start, stream — without touching `status`. */
  function halt() {
    run++
    clearTimeout(timer)
    timer = undefined

    if (stream) stopTracks(stream)
    stream = undefined

    if (video.value) video.value.srcObject = null
  }

  function fail(reason: ScanErrorReason) {
    halt()
    status.value = { kind: 'error', reason }
  }

  const live = () => status.value.kind === 'starting' || status.value.kind === 'scanning'

  /** Stops the camera. An error or a decode on screen stays; a live view goes back to idle. */
  function stop() {
    resumeOnVisible = false
    halt()

    if (live() || status.value.kind === 'reading') status.value = { kind: 'idle' }
  }

  function scanLoop(active: Detector, mine: number, failures = 0) {
    timer = setTimeout(async () => {
      if (mine !== run) return

      const element = video.value
      let failed = failures

      // Before the first frame there is nothing to read, and the native
      // detector throws on an unsized video rather than returning nothing.
      if (element && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        try {
          const [code] = await active.detect(element)

          if (mine !== run) return

          failed = 0

          if (code) {
            halt()
            status.value = {
              kind: 'decoded',
              barcode: { value: code.rawValue, format: code.format },
            }
            return
          }
        } catch {
          if (mine !== run) return
          if (++failed >= MAX_FRAME_FAILURES) return fail('decoder')
        }
      }

      scanLoop(active, mine, failed)
    }, interval)
  }

  async function start() {
    resumeOnVisible = false
    halt()

    const mine = run

    // Checked first: outside a secure context `mediaDevices` is undefined too,
    // and "unsupported" would send someone looking for a different browser
    // when the fix is the address.
    if (!isSecureContext()) return fail('insecure')

    const devices = mediaDevices()

    if (typeof devices?.getUserMedia !== 'function') return fail('unsupported')

    status.value = { kind: 'starting' }

    // Loaded alongside the permission prompt rather than after it.
    const loading = loadDetector()
    loading.catch(() => {})

    let media: MediaStream

    try {
      media = await devices.getUserMedia({
        audio: false,
        // `ideal`, never `exact`: a laptop has no rear camera and should get the
        // one it has rather than an OverconstrainedError. The resolution is a
        // hint for the decoder — a 1D code at arm's length is thin at 480p.
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      })
    } catch (error) {
      if (mine === run) fail(cameraErrorReason(error))
      return
    }

    if (mine !== run) return stopTracks(media)

    stream = media

    let active: Detector

    try {
      active = await loading
    } catch {
      if (mine === run) fail('decoder')
      return
    }

    if (mine !== run) return

    const element = video.value

    if (!element) return fail('stream-failed')

    element.srcObject = media

    try {
      // Muted and playsinline in the markup, so autoplay rules allow this; a
      // rejection here is a stream that will never show a frame.
      await element.play()
    } catch {
      if (mine === run) fail('stream-failed')
      return
    }

    if (mine !== run) return

    status.value = { kind: 'scanning' }
    scanLoop(active, mine)
  }

  /** Decodes a still image with the same decoder and formats as the camera. */
  async function decodeFile(file: Blob) {
    resumeOnVisible = false
    halt()

    const mine = run

    status.value = { kind: 'reading' }

    let active: Detector

    try {
      active = await loadDetector()
    } catch {
      if (mine === run) fail('decoder')
      return
    }

    let codes: Awaited<ReturnType<Detector['detect']>> = []

    try {
      codes = await active.detect(file)
    } catch {
      // A file the decoder cannot open (HEIC where unsupported, a truncated
      // image) has no readable barcode as far as anyone can act on.
    }

    if (mine !== run) return

    const [code] = codes

    if (code)
      status.value = { kind: 'decoded', barcode: { value: code.rawValue, format: code.format } }
    else fail('no-barcode')
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      if (!live()) return

      halt()
      status.value = { kind: 'idle' }
      resumeOnVisible = true
    } else if (resumeOnVisible) {
      void start()
    }
  }

  onMounted(() => document.addEventListener('visibilitychange', onVisibilityChange))

  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    resumeOnVisible = false
    halt()
  })

  return { status, start, stop, decodeFile }
}
