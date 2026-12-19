import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Detector } from '../../barcode-decoder'
import { en } from '../../i18n/en'
import BarcodeScanner from '../BarcodeScanner.vue'

/**
 * The decoder module is replaced: jsdom cannot run the WASM, and the camera is
 * a stubbed `navigator.mediaDevices`. What is asserted is the rendered copy and
 * the ways out of each state, not decoding.
 */
const decoder = vi.hoisted(() => ({
  detector: { detect: vi.fn() },
  createDetector: vi.fn(),
}))

vi.mock('../../barcode-decoder', () => ({
  SCAN_FORMATS: ['ean_13', 'ean_8', 'upc_a', 'upc_e'],
  createDetector: decoder.createDetector,
}))

const copy = en.scanner

const track = { stop: vi.fn() }
const getUserMedia = vi.fn()

const stubCamera = (devices: object | undefined) =>
  Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true })

const mounted: VueWrapper[] = []

const render = async () => {
  const wrapper = mount(BarcodeScanner, { attachTo: document.body })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

const buttons = (wrapper: VueWrapper) => wrapper.findAll('button').map((button) => button.text())

const buttonNamed = (wrapper: VueWrapper, label: string) =>
  wrapper.findAll('button').find((button) => button.text() === label)!

const status = (wrapper: VueWrapper) => wrapper.get('[data-test="scanner-status"]')

const choosePhoto = async (wrapper: VueWrapper, file?: File) => {
  const input = wrapper.get('input[type="file"]')
  Object.defineProperty(input.element, 'files', {
    value: file ? [file] : [],
    configurable: true,
  })
  await input.trigger('change')
  await flushPromises()
}

beforeEach(() => {
  vi.stubGlobal('isSecureContext', true)
  stubCamera({ getUserMedia })
  getUserMedia.mockResolvedValue({ getTracks: () => [track] })
  decoder.detector.detect.mockResolvedValue([])
  decoder.createDetector.mockResolvedValue(decoder.detector as Detector)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(4)
})

afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  track.stop.mockClear()
  getUserMedia.mockReset()
})

describe('BarcodeScanner', () => {
  it('starts the camera on entry and names the video', async () => {
    const wrapper = await render()

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(wrapper.get('video').attributes('aria-label')).toBe(copy.videoLabel)
    expect(wrapper.get('.viewport').isVisible()).toBe(true)
    expect(status(wrapper).text()).toBe(copy.status.scanning)
    expect(buttons(wrapper)).toEqual([copy.photo, copy.byHand])
  })

  it('announces state changes politely', async () => {
    const wrapper = await render()

    expect(status(wrapper).attributes()).toMatchObject({ role: 'status', 'aria-live': 'polite' })
  })

  it('stops the camera when it unmounts', async () => {
    const wrapper = await render()

    wrapper.unmount()
    mounted.pop()

    expect(track.stop).toHaveBeenCalled()
  })

  describe('when the camera cannot be used', () => {
    it.each([
      {
        reason: 'denied',
        arrange: () => getUserMedia.mockRejectedValue(new DOMException('', 'NotAllowedError')),
        retry: true,
      },
      {
        reason: 'no-camera',
        arrange: () => getUserMedia.mockRejectedValue(new DOMException('', 'NotFoundError')),
        retry: true,
      },
      {
        reason: 'stream-failed',
        arrange: () => getUserMedia.mockRejectedValue(new DOMException('', 'NotReadableError')),
        retry: true,
      },
      {
        reason: 'insecure',
        arrange: () => vi.stubGlobal('isSecureContext', false),
        retry: false,
      },
      { reason: 'unsupported', arrange: () => stubCamera(undefined), retry: false },
    ] as const)('says so for $reason and keeps a way out', async ({ reason, arrange, retry }) => {
      arrange()

      const wrapper = await render()

      expect(status(wrapper).text()).toBe(copy.error[reason])
      expect(wrapper.get('.viewport').isVisible()).toBe(false)
      // A retry only where the camera could come back; the photo and hand
      // entry always.
      expect(buttons(wrapper)).toEqual(
        retry ? [copy.retryCamera, copy.photo, copy.byHand] : [copy.photo, copy.byHand],
      )
    })

    it('says so when the decoder fails to load, and offers hand entry', async () => {
      decoder.createDetector.mockRejectedValue(new Error('offline'))

      const wrapper = await render()

      expect(status(wrapper).text()).toBe(copy.error.decoder)
      expect(buttons(wrapper)).toContain(copy.byHand)
    })
  })

  describe('a decode', () => {
    beforeEach(() => {
      decoder.detector.detect.mockResolvedValue([{ rawValue: '4006381333931', format: 'ean_13' }])
    })

    const decode = async () => {
      const wrapper = await render()
      await vi.waitFor(() => expect(wrapper.emitted('decoded')).toBeTruthy())
      await flushPromises()
      return wrapper
    }

    it('is emitted once, with the barcode', async () => {
      const wrapper = await decode()

      expect(wrapper.emitted('decoded')).toEqual([[{ value: '4006381333931', format: 'ean_13' }]])
    })

    it('shows the code and its printed format, and announces it', async () => {
      const wrapper = await decode()

      expect(wrapper.get('.code').text()).toBe('4006381333931')
      expect(wrapper.get('.result').text()).toContain('EAN-13')
      expect(status(wrapper).text()).toBe('Found EAN-13 barcode 4006381333931.')
      expect(wrapper.get('.viewport').isVisible()).toBe(false)
      expect(track.stop).toHaveBeenCalled()
    })

    it('offers to scan another, which starts the camera again', async () => {
      const wrapper = await decode()
      decoder.detector.detect.mockResolvedValue([])

      await buttonNamed(wrapper, copy.scanAgain).trigger('click')
      await flushPromises()

      expect(getUserMedia).toHaveBeenCalledTimes(2)
      expect(status(wrapper).text()).toBe(copy.status.scanning)
    })
  })

  describe('a photo', () => {
    const photo = new File(['jpeg'], 'label.jpg', { type: 'image/jpeg' })

    it('opens the system picker for any image, offering the library as well as the camera', async () => {
      const wrapper = await render()
      const input = wrapper.get('input[type="file"]')
      const click = vi.spyOn(input.element as HTMLInputElement, 'click')

      await buttonNamed(wrapper, copy.photo).trigger('click')

      expect(click).toHaveBeenCalled()
      expect(track.stop).toHaveBeenCalled()
      expect(input.attributes('accept')).toBe('image/*')
      expect(input.attributes('capture')).toBeUndefined()
    })

    it('decodes the chosen photo', async () => {
      const wrapper = await render()
      decoder.detector.detect.mockResolvedValue([{ rawValue: '96385074', format: 'ean_8' }])

      await choosePhoto(wrapper, photo)

      expect(decoder.detector.detect).toHaveBeenLastCalledWith(photo)
      expect(wrapper.emitted('decoded')).toEqual([[{ value: '96385074', format: 'ean_8' }]])
      expect(wrapper.get('.result').text()).toContain('EAN-8')
    })

    it('says when the photo has no readable barcode, with the camera and hand entry as ways out', async () => {
      const wrapper = await render()

      await choosePhoto(wrapper, photo)

      expect(status(wrapper).text()).toBe(copy.error['no-barcode'])
      expect(buttons(wrapper)).toEqual([copy.retryCamera, copy.photo, copy.byHand])
      expect(wrapper.emitted('decoded')).toBeUndefined()
    })

    it('goes back to the camera when no photo was chosen', async () => {
      const wrapper = await render()

      await choosePhoto(wrapper)

      expect(getUserMedia).toHaveBeenCalledTimes(2)
      expect(status(wrapper).text()).toBe(copy.status.scanning)
    })
  })

  it('asks the host for hand entry', async () => {
    const wrapper = await render()

    await buttonNamed(wrapper, copy.byHand).trigger('click')

    expect(wrapper.emitted('manual')).toHaveLength(1)
  })
})
