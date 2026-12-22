import type { BrotliWasmType } from 'brotli-wasm'

// Use the non-eager WASM entry: the package root initializes WASM on import.
// A relative package path also bypasses its exports map, which hides this entry.
import initBrotli, * as brotliModule from '../../../node_modules/brotli-wasm/pkg.web/brotli_wasm.js'

const BROTLI_WASM_GZ_PATH = 'assets/brotli_wasm_bg.wasm.gz'

export function hasWasmMagic(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 8) return false
  const bytes = new Uint8Array(buffer, 0, 4)
  return bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d
}

async function resolveBrotliWasmBinary(): Promise<ArrayBuffer | undefined> {
  try {
    const getURL = typeof chrome !== 'undefined' ? chrome.runtime?.getURL : undefined
    const gzUrl =
      typeof getURL === 'function'
        ? getURL(BROTLI_WASM_GZ_PATH)
        : new URL(BROTLI_WASM_GZ_PATH, new URL(/* @vite-ignore */ '../', import.meta.url)).href
    const response = await fetch(gzUrl)
    if (!response.ok) return undefined
    const rawBuffer = await response.arrayBuffer()
    // HTTP preview servers may serve .wasm.gz with Content-Encoding: gzip so fetch()
    // returns already-decompressed WASM bytes; detect magic before piping through gunzip.
    if (hasWasmMagic(rawBuffer)) return rawBuffer
    if (typeof DecompressionStream !== 'function') return undefined
    const buffer = await new Response(
      new Blob([rawBuffer]).stream().pipeThrough(new DecompressionStream('gzip'))
    ).arrayBuffer()
    return hasWasmMagic(buffer) ? buffer : undefined
  } catch {
    // Fall back to uncompressed brotli_wasm_bg.wasm in dev/watch/lib builds.
    return undefined
  }
}

let brotli: BrotliWasmType | undefined
let ready: Promise<BrotliWasmType> | undefined

export function ensureBrotliReady(): Promise<BrotliWasmType> {
  if (!ready) {
    // MV3 service workers prohibit dynamic import(), and Vite's import-preload
    // helper additionally requires document. Keep the WASM module import static.
    ready = resolveBrotliWasmBinary()
      .then(binary => initBrotli(binary))
      .then(() => {
        brotli = brotliModule
        return brotli
      })
      .catch(error => {
        ready = undefined
        throw error
      })
  }
  return ready
}

export function getLoadedBrotli(): BrotliWasmType {
  if (!brotli) throw new Error('Storage codec must be initialized before use')
  return brotli
}

export async function decompressBrotli(bytes: Uint8Array): Promise<Uint8Array> {
  const br = await ensureBrotliReady()
  return br.decompress(bytes)
}
