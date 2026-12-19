import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'

import type { DetectedCode, Detector } from '../../barcode-decoder'
import { useBarcodeScanner, type ScannerOptions } from '../useBarcodeScanner'

/**
 * jsdom has no camera, no decoder and a video that never plays, so all three
 * are fakes: a stream whose tracks record `stop`, a detector whose answers each
 * test sets, and a video stubbed to report a frame and to play.
 */
const fakeStream = () => {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]

  return {
    stream: { getTracks: () => tracks } as unknown as MediaStream,
    stopped: () => tracks.every((track) => track.stop.mock.calls.length > 0),
  }
}

const INTERVAL = 50

const setup = (overrides: Partial<ScannerOptions> = {}) => {
  const camera = fakeStream()
  const detector = { detect: vi.fn<Detector['detect']>().mockResolvedValue([]) }
  const getUserMedia = vi.fn().mockResolvedValue(camera.stream)
  const createDetector = vi.fn().mockResolvedValue(detector)

  let scanner!: ReturnType<typeof useBarcodeScanner>

  const Harness = defineComponent({
    setup() {
      const video = ref<HTMLVideoElement>()
      scanner = useBarcodeScanner(video, {
        mediaDevices: () => ({ getUserMedia }),
        isSecureContext: () => true,
        createDetector,
        interval: INTERVAL,
        ...overrides,
      })
      return () => h('video', { ref: video })
    },
  })

  const wrapper = mount(Harness, { attachTo: document.body })

  return { wrapper, scanner, camera, detector, getUserMedia, createDetector }
}

/** Runs one turn of the scan loop: the timer, then the detect it awaits. */
const tick = async () => {
  await vi.advanceTimersByTimeAsync(INTERVAL)
  await flushPromises()
}

const code = (rawValue: string, format = 'ean_13'): DetectedCode => ({ rawValue, format })

const setVisibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(
    HTMLMediaElement.HAVE_ENOUGH_DATA,
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

describe('useBarcodeScanner', () => {
  it('asks for the rear camera, without audio, and scans', async () => {
    const { scanner, getUserMedia } = setup()

    await scanner.start()

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: expect.objectContaining({ facingMode: 'environment' }),
    })
    expect(scanner.status.value).toEqual({ kind: 'scanning' })
  })

  it('restricts the decoder to retail formats', async () => {
    const { scanner, createDetector } = setup()

    await scanner.start()

    expect(createDetector).toHaveBeenCalledWith(['ean_13', 'ean_8', 'upc_a', 'upc_e'])
  })

  it.each([
    ['NotAllowedError', 'denied'],
    ['SecurityError', 'denied'],
    ['NotFoundError', 'no-camera'],
    ['OverconstrainedError', 'no-camera'],
    ['NotReadableError', 'stream-failed'],
    ['AbortError', 'stream-failed'],
  ])('reports %s from getUserMedia as %s', async (name, reason) => {
    const { scanner, getUserMedia } = setup()
    getUserMedia.mockRejectedValue(new DOMException('refused', name))

    await scanner.start()

    expect(scanner.status.value).toEqual({ kind: 'error', reason })
  })

  it('reports a missing mediaDevices as unsupported', async () => {
    const { scanner } = setup({ mediaDevices: () => undefined })

    await scanner.start()

    expect(scanner.status.value).toEqual({ kind: 'error', reason: 'unsupported' })
  })

  it('reports an insecure context before asking for anything', async () => {
    const { scanner, getUserMedia } = setup({ isSecureContext: () => false })

    await scanner.start()

    expect(scanner.status.value).toEqual({ kind: 'error', reason: 'insecure' })
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('reports a decoder that fails to load, and stops the camera it opened', async () => {
    const { scanner, camera, createDetector } = setup()
    createDetector.mockRejectedValue(new Error('wasm fetch failed'))

    await scanner.start()

    expect(scanner.status.value).toEqual({ kind: 'error', reason: 'decoder' })
    expect(camera.stopped()).toBe(true)
  })

  it('loads the decoder afresh on a retry after it failed', async () => {
    const { scanner, createDetector } = setup()
    createDetector.mockRejectedValueOnce(new Error('offline'))

    await scanner.start()
    await scanner.start()

    expect(createDetector).toHaveBeenCalledTimes(2)
    expect(scanner.status.value).toEqual({ kind: 'scanning' })
  })

  it('reports a stream that will not play', async () => {
    const { scanner, camera } = setup()
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValue(new DOMException('', 'AbortError'))

    await scanner.start()

    expect(scanner.status.value).toEqual({ kind: 'error', reason: 'stream-failed' })
    expect(camera.stopped()).toBe(true)
  })

  it('reports a decoder that fails on every frame instead of scanning forever', async () => {
    const { scanner, detector, camera } = setup()
    detector.detect.mockRejectedValue(new Error('broken'))

    await scanner.start()
    for (let i = 0; i < 10; i++) await tick()

    expect(scanner.status.value).toEqual({ kind: 'error', reason: 'decoder' })
    expect(camera.stopped()).toBe(true)
  })

  it.each([
    ['stop()', ({ scanner }: ReturnType<typeof setup>) => scanner.stop()],
    ['unmount', ({ wrapper }: ReturnType<typeof setup>) => wrapper.unmount()],
    ['the page being hidden', () => setVisibility('hidden')],
  ])('stops every track on %s', async (_, leave) => {
    const harness = setup()

    await harness.scanner.start()
    expect(harness.camera.stopped()).toBe(false)

    leave(harness)

    expect(harness.camera.stopped()).toBe(true)

    // And the loop with it: no frame is read once the camera is gone.
    harness.detector.detect.mockClear()
    await tick()
    await tick()
    expect(harness.detector.detect).not.toHaveBeenCalled()
  })

  it('stops the camera on a decode and reads no further frame', async () => {
    const { scanner, detector, camera } = setup()
    detector.detect.mockResolvedValueOnce([]).mockResolvedValue([code('4006381333931')])

    await scanner.start()
    await tick()
    await tick()

    expect(scanner.status.value).toEqual({
      kind: 'decoded',
      barcode: { value: '4006381333931', format: 'ean_13' },
    })
    expect(camera.stopped()).toBe(true)

    const calls = detector.detect.mock.calls.length
    await tick()
    await tick()
    expect(detector.detect).toHaveBeenCalledTimes(calls)
  })

  it('restarts the camera when the page is shown again', async () => {
    const { scanner, getUserMedia } = setup()

    await scanner.start()
    setVisibility('hidden')
    expect(scanner.status.value).toEqual({ kind: 'idle' })

    setVisibility('visible')
    await flushPromises()

    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(scanner.status.value).toEqual({ kind: 'scanning' })
  })

  it('does not restart a camera that was not running when the page was hidden', async () => {
    const { scanner, getUserMedia, detector } = setup()
    detector.detect.mockResolvedValue([code('4006381333931')])

    await scanner.start()
    await tick()
    setVisibility('hidden')
    setVisibility('visible')
    await flushPromises()

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(scanner.status.value.kind).toBe('decoded')
  })

  it('stops a stream granted after the step was left', async () => {
    const { wrapper, scanner, camera, getUserMedia } = setup()
    let grant!: (stream: MediaStream) => void
    getUserMedia.mockReturnValue(new Promise((resolve) => (grant = resolve)))

    const starting = scanner.start()
    wrapper.unmount()
    grant(camera.stream)
    await starting

    expect(camera.stopped()).toBe(true)
  })

  describe('a photo', () => {
    const photo = new Blob(['not really a jpeg'], { type: 'image/jpeg' })

    it('decodes with the same decoder and stops the camera first', async () => {
      const { scanner, detector, camera } = setup()
      await scanner.start()
      detector.detect.mockResolvedValue([code('96385074', 'ean_8')])

      await scanner.decodeFile(photo)

      expect(camera.stopped()).toBe(true)
      expect(detector.detect).toHaveBeenLastCalledWith(photo)
      expect(scanner.status.value).toEqual({
        kind: 'decoded',
        barcode: { value: '96385074', format: 'ean_8' },
      })
    })

    it.each([
      ['finds nothing', () => Promise.resolve([])],
      ['cannot be opened', () => Promise.reject(new Error('unsupported image'))],
    ])('reports no barcode when the decoder %s', async (_, answer) => {
      const { scanner, detector } = setup()
      detector.detect.mockImplementation(answer)

      await scanner.decodeFile(photo)

      expect(scanner.status.value).toEqual({ kind: 'error', reason: 'no-barcode' })
    })

    it('reports a decoder that fails to load', async () => {
      const { scanner, createDetector } = setup()
      createDetector.mockRejectedValue(new Error('offline'))

      await scanner.decodeFile(photo)

      expect(scanner.status.value).toEqual({ kind: 'error', reason: 'decoder' })
    })
  })
})
