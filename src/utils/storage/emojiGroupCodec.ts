import type { BrotliWasmType } from 'brotli-wasm'

import { packFavoriteGroup } from '../favoriteReferences'
// Use the non-eager WASM entry: the package root initializes WASM on import.
// A relative package path also bypasses its exports map, which hides this entry.
import initBrotli, * as brotliModule from '../../../node_modules/brotli-wasm/pkg.web/brotli_wasm.js'

import { inflateSync } from './inflateSync'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

const COMPACT_KEYS = new Set([
  'appSettings',
  'favorites',
  'archivedGroupIds',
  'discourseDomains',
  'emojiGroupIndex',
  'telegramBotToken'
])
export const isEmojiGroupStorageKey = (key: string) => key.startsWith('emojiGroup_')
export const isCompactStorageKey = (key: string) =>
  isEmojiGroupStorageKey(key) || COMPACT_KEYS.has(key)

export function isBr2CompactValue(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value[0] === 'br2' &&
    typeof value[1] === 'number' &&
    Array.isArray(value[2])
  )
}

function uint32DecimalLength(n: number): number {
  if (n < 10) return 1
  if (n < 100) return 2
  if (n < 1000) return 3
  if (n < 10000) return 4
  if (n < 100000) return 5
  if (n < 1000000) return 6
  if (n < 10000000) return 7
  if (n < 100000000) return 8
  if (n < 1000000000) return 9
  return 10
}

const BROTLI_WASM_GZ_PATH = 'assets/brotli_wasm_bg.wasm.gz'

const hasWasmMagic = (buffer: ArrayBuffer): boolean => {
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
let ready: Promise<void> | undefined
export function initializeStorageCodec(): Promise<void> {
  if (!ready) {
    // MV3 service workers prohibit dynamic import(), and Vite's import-preload
    // helper additionally requires document. Keep the WASM module import static.
    ready = resolveBrotliWasmBinary()
      .then(binary => initBrotli(binary))
      .then(() => {
        brotli = brotliModule
      })
      .catch(error => {
        ready = undefined
        throw error
      })
  }
  return ready
}

function getBrotli() {
  if (!brotli) throw new Error('Storage codec must be initialized before use')
  return brotli
}

// Chrome storage is JSON-only. Persist compressed bytes directly as unsigned integer words,
// not Base64 (or another textual binary encoding). Tiny values remain plain JSON.
export function decodeStorageValue(key: string, value: unknown): any {
  let unpacked =
    value && typeof value === 'object' && 'data' in value
      ? (value as { data: unknown }).data
      : value
  if (isCompactStorageKey(key) && Array.isArray(unpacked) && unpacked[0] === 'br2') {
    const [, byteLength, words] = unpacked
    if (
      unpacked.length !== 3 ||
      !Number.isInteger(byteLength) ||
      byteLength < 0 ||
      !Array.isArray(words) ||
      words.length !== Math.ceil(byteLength / 4) ||
      !words.every(
        (word: unknown) => Number.isInteger(word) && Number(word) >= 0 && Number(word) <= 0xffffffff
      )
    ) {
      throw new Error('Invalid compressed storage words')
    }
    const bytes = new Uint8Array(words.length * 4)
    const view = new DataView(bytes.buffer)
    words.forEach((word: number, i: number) => view.setUint32(i * 4, word, true))
    unpacked = JSON.parse(textDecoder.decode(getBrotli().decompress(bytes.subarray(0, byteLength))))
  } else if (isEmojiGroupStorageKey(key) && typeof unpacked === 'string') {
    // Decode-only compatibility for the old Base64 + DEFLATE format.
    if (unpacked.startsWith('eg1:')) {
      const bytes = Uint8Array.from(atob(unpacked.slice(4)), char => char.charCodeAt(0))
      unpacked = JSON.parse(textDecoder.decode(inflateSync(bytes)))
    } else if (/^eg\d+:/.test(unpacked)) throw new Error('Unsupported emoji group storage version')
  }
  return unpacked ?? null
}

export function encodeEmojiGroupValue(value: unknown): unknown {
  return encodeCompactValue(value)
}

function encodeCompactValue(value: unknown): unknown {
  if (value == null) return value
  const json = JSON.stringify(value)
  if (json === undefined) return null
  const bytes = textEncoder.encode(json)
  if (bytes.length < 256) return value
  const binary = getBrotli().compress(bytes, { quality: 9 })
  // JSON cannot store ArrayBuffer. Four bytes per unsigned integer avoids both
  // textual encodings and the overhead of serializing every byte separately.
  const padded = new Uint8Array(Math.ceil(binary.length / 4) * 4)
  padded.set(binary)
  const view = new DataView(padded.buffer)
  const words = new Array<number>(padded.length / 4)
  let wordsJsonLength = 0
  for (let i = 0; i < words.length; i++) {
    const word = view.getUint32(i * 4, true)
    words[i] = word
    wordsJsonLength += uint32DecimalLength(word)
  }
  const compressed = ['br2', binary.length, words]
  // Exact ASCII byte length of JSON.stringify(["br2",byteLength,[w0,w1,...]])
  // without allocating an intermediate serialized string.
  const compressedJsonBytes =
    11 + String(binary.length).length + wordsJsonLength + Math.max(0, words.length - 1)
  return compressedJsonBytes < bytes.length ? compressed : value
}

export function encodeStorageValue(key: string, value: unknown, timestamp = Date.now()): unknown {
  if (isCompactStorageKey(key)) {
    const decoded = decodeStorageValue(key, value)
    return encodeCompactValue(key === 'emojiGroup_favorites' ? packFavoriteGroup(decoded) : decoded)
  }
  return { data: value, timestamp }
}
