import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDetector, SCAN_FORMATS } from '../barcode-decoder'

/**
 * The ponyfill is mocked: jsdom cannot instantiate the WASM, and what matters
 * here is the wiring — which decoder is picked, and where the binary is loaded
 * from — not zxing's decoding.
 */
const ponyfill = vi.hoisted(() => ({
  BarcodeDetector: vi.fn(function (this: { options: unknown }, options: unknown) {
    this.options = options
  }),
  prepareZXingModule: vi.fn(),
  purgeZXingModule: vi.fn(),
}))

vi.mock('barcode-detector/ponyfill', () => ponyfill)

type Overrides = { locateFile: (path: string, prefix: string) => string }

const lastOverrides = () =>
  (ponyfill.prepareZXingModule.mock.lastCall?.[0] as { overrides: Overrides }).overrides

beforeEach(() => {
  ponyfill.prepareZXingModule.mockResolvedValue({})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const stubNative = (supported: string[]) => {
  const Native = vi.fn(function (this: { native: boolean }) {
    this.native = true
  }) as unknown as { getSupportedFormats: () => Promise<string[]> }
  Native.getSupportedFormats = () => Promise.resolve(supported)
  vi.stubGlobal('BarcodeDetector', Native)
  return Native
}

describe('createDetector', () => {
  it('uses the native detector when it covers every format', async () => {
    const Native = stubNative(['qr_code', ...SCAN_FORMATS])

    const detector = await createDetector(SCAN_FORMATS)

    expect(detector).toMatchObject({ native: true })
    expect(Native).toHaveBeenCalledWith({ formats: [...SCAN_FORMATS] })
    expect(ponyfill.prepareZXingModule).not.toHaveBeenCalled()
  })

  it.each([
    ['is absent', () => {}],
    ['supports no formats on this platform', () => stubNative([])],
    ['lacks one of the formats', () => stubNative(['ean_13', 'ean_8', 'upc_a'])],
  ])('falls back to the WASM ponyfill when the native detector %s', async (_, arrange) => {
    arrange()

    const detector = await createDetector(SCAN_FORMATS)

    expect(detector).toMatchObject({ options: { formats: [...SCAN_FORMATS] } })
  })

  it('loads the binary from the app, never the CDN default', async () => {
    await createDetector(SCAN_FORMATS)

    const { locateFile } = lastOverrides()
    const url = locateFile('zxing_reader.wasm', 'https://fastly.jsdelivr.net/npm/zxing-wasm/')

    expect(url).not.toMatch(/jsdelivr|unpkg|^https?:/)
    expect(url).toMatch(/zxing_reader.*\.wasm/)
    expect(ponyfill.prepareZXingModule).toHaveBeenCalledWith(
      expect.objectContaining({ fireImmediately: true }),
    )
  })

  it('reports a binary that fails to load, and clears it so a retry fetches again', async () => {
    ponyfill.prepareZXingModule.mockRejectedValue(new Error('404'))

    await expect(createDetector(SCAN_FORMATS)).rejects.toThrow('404')
    expect(ponyfill.purgeZXingModule).toHaveBeenCalled()
  })
})

describe('the hosted binary', () => {
  it('is the one the ponyfill was built against', async () => {
    // barcode-detector bundles zxing-wasm's JS glue, while the .wasm the app
    // serves comes from the zxing-wasm package. A mismatched pair fails at
    // instantiation on a phone, so the pinned versions are checked byte for byte.
    const actual = await vi.importActual<typeof import('barcode-detector/ponyfill')>(
      'barcode-detector/ponyfill',
    )
    const wasm = readFileSync(
      fileURLToPath(import.meta.resolve('zxing-wasm/reader/zxing_reader.wasm')),
    )

    expect(createHash('sha256').update(wasm).digest('hex')).toBe(actual.ZXING_WASM_SHA256)
  })
})
