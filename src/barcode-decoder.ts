/**
 * The barcode decoder behind the scanner (§12, #7, #173).
 *
 * Native `BarcodeDetector` is a fast path only: Safari has it behind a flag at
 * best, so on iOS the zxing-wasm ponyfill from `barcode-detector` is the real
 * decoder. Both sit behind the same `detect` call, so the scanner never learns
 * which one it got.
 */
// Bundled and precached like any other asset, rather than the jsDelivr URL
// zxing-wasm fills in by default: a CDN fetch at scan time would break offline
// scanning (§13) and tell a third party each time the scanner opens.
//
// barcode-detector bundles its own copy of zxing-wasm's JS glue, and the glue
// only works with the binary of its exact build; both packages are pinned to
// the same zxing-wasm, and barcode-decoder.spec compares the hashes.
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url'

/** Retail codes only: what a food package carries. Fewer formats, fewer false reads. */
export const SCAN_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'] as const

export type ScanFormat = (typeof SCAN_FORMATS)[number]

export interface DetectedCode {
  rawValue: string
  format: string
}

/** What the scanner needs from a decoder: the one method both implementations share. */
export interface Detector {
  detect(source: HTMLVideoElement | Blob): Promise<DetectedCode[]>
}

export type DetectorFactory = (formats: readonly ScanFormat[]) => Promise<Detector>

interface NativeDetectorClass {
  new (options: { formats: string[] }): Detector
  getSupportedFormats(): Promise<string[]>
}

/**
 * Module-level so it is one object for the page's life: zxing-wasm caches its
 * instance per overrides object and compares them shallowly, so a fresh
 * `locateFile` per call would instantiate the module again each time.
 */
const ZXING_OVERRIDES = {
  locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path),
}

async function nativeDetector(formats: readonly ScanFormat[]): Promise<Detector | undefined> {
  const Native = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector

  if (!Native) return undefined

  try {
    // Chrome defines the class on platforms where it detects nothing (desktop
    // Linux and Windows report no formats), so presence alone is not support.
    const supported = await Native.getSupportedFormats()

    if (!formats.every((format) => supported.includes(format))) return undefined

    return new Native({ formats: [...formats] })
  } catch {
    return undefined
  }
}

/**
 * A detector for `formats`, native where it covers them all, the WASM ponyfill
 * otherwise.
 *
 * The ponyfill is loaded here rather than imported at the top so its JS stays
 * out of the entry chunk; the module is instantiated before this resolves, so a
 * binary that fails to load is reported now, as a decoder failure, rather than
 * as a camera that silently never finds anything.
 */
export const createDetector: DetectorFactory = async (formats) => {
  const native = await nativeDetector(formats)

  if (native) return native

  const { BarcodeDetector, prepareZXingModule, purgeZXingModule } =
    await import('barcode-detector/ponyfill')

  try {
    await prepareZXingModule({ overrides: ZXING_OVERRIDES, fireImmediately: true })
  } catch (error) {
    // zxing-wasm caches the rejected instance against these overrides, so
    // without this every retry would replay the same failure without fetching.
    purgeZXingModule()
    throw error
  }

  return new BarcodeDetector({ formats: [...formats] })
}
