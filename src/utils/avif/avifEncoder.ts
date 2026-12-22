import {
  encodeAvifInThread,
  ensureLocalAvifEncoderReady,
  stripAlphaChannel,
  type AvifEncodeOptions
} from './avifCore'

import { decompressBrotli, hasWasmMagic } from '@/utils/storage/brotliRuntime'

export { stripAlphaChannel, type AvifEncodeOptions }

const AVIF_WASM_BR_PATH = 'assets/avif_enc.wasm.br'

const resolveAvifWasmBrUrl = (): string => {
  const getURL = typeof chrome !== 'undefined' ? chrome.runtime?.getURL : undefined
  if (typeof getURL === 'function') {
    return getURL(AVIF_WASM_BR_PATH)
  }
  return new URL(AVIF_WASM_BR_PATH, new URL(/* @vite-ignore */ '../', import.meta.url)).href
}

let cachedWasmBinaryPromise: Promise<ArrayBuffer | undefined> | null = null

function resolveAvifWasmBinary(): Promise<ArrayBuffer | undefined> {
  if (!cachedWasmBinaryPromise) {
    cachedWasmBinaryPromise = (async () => {
      try {
        const response = await fetch(resolveAvifWasmBrUrl())
        if (!response.ok) return undefined
        const rawBuffer = await response.arrayBuffer()
        if (hasWasmMagic(rawBuffer)) return rawBuffer
        const decompressed = await decompressBrotli(new Uint8Array(rawBuffer))
        const buffer =
          decompressed.byteOffset === 0 &&
          decompressed.byteLength === decompressed.buffer.byteLength
            ? (decompressed.buffer as ArrayBuffer)
            : new Uint8Array(decompressed).buffer
        return hasWasmMagic(buffer) ? buffer : undefined
      } catch {
        // Fall back to default uncompressed avif_enc.wasm in dev/watch builds.
        return undefined
      }
    })()
  }
  return cachedWasmBinaryPromise
}

interface PendingJob {
  resolve: (buffer: ArrayBuffer | undefined) => void
  reject: (error: Error) => void
}

let avifWorker: Worker | null = null
let workerDisabled = false
let workerInitialized = false
let nextJobId = 1
const pendingJobs = new Map<number, PendingJob>()

function resetAvifWorker(reason?: unknown) {
  if (avifWorker) {
    try {
      avifWorker.terminate()
    } catch {
      // ignore terminate errors
    }
    avifWorker = null
  }
  workerInitialized = false

  const err =
    reason instanceof Error ? reason : new Error(String(reason || 'AVIF worker terminated'))
  for (const job of pendingJobs.values()) {
    job.reject(err)
  }
  pendingJobs.clear()
}

function getOrCreateAvifWorker(): Worker | null {
  if (workerDisabled || typeof Worker !== 'function') return null
  if (avifWorker) return avifWorker

  try {
    const worker = new Worker(new URL('./avifWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (
      event: MessageEvent<{ id: number; ok: boolean; buffer?: ArrayBuffer; error?: string }>
    ) => {
      const { id, ok, buffer, error } = event.data || {}
      const job = pendingJobs.get(id)
      if (!job) return
      pendingJobs.delete(id)
      if (ok) {
        job.resolve(buffer)
      } else {
        job.reject(new Error(error || 'AVIF worker encoding error'))
      }
    }
    worker.onerror = event => {
      // If the worker fails before completing any job (e.g., restricted test env),
      // disable worker mode so fallback executes cleanly.
      const hadPending = pendingJobs.size > 0
      if (!hadPending) {
        workerDisabled = true
      }
      resetAvifWorker(new Error(event.message || 'AVIF worker failed'))
    }
    avifWorker = worker
    return worker
  } catch {
    workerDisabled = true
    return null
  }
}

function postWorkerJob(
  worker: Worker,
  message: Record<string, unknown>,
  transfer: Transferable[] = [],
  signal?: AbortSignal
): Promise<ArrayBuffer | undefined> {
  signal?.throwIfAborted()
  const id = nextJobId++
  return new Promise<ArrayBuffer | undefined>((resolve, reject) => {
    const onAbort = () => {
      if (pendingJobs.delete(id)) {
        resetAvifWorker(signal?.reason ?? new DOMException('AVIF encoding aborted', 'AbortError'))
        reject(signal?.reason ?? new DOMException('AVIF encoding aborted', 'AbortError'))
      }
    }
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }

    pendingJobs.set(id, {
      resolve: buffer => {
        cleanup()
        resolve(buffer)
      },
      reject: err => {
        cleanup()
        reject(err)
      }
    })
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      worker.postMessage({ ...message, id }, transfer)
    } catch (error) {
      pendingJobs.delete(id)
      cleanup()
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export async function ensureAvifEncoderReady(): Promise<void> {
  const wasmBinary = await resolveAvifWasmBinary()
  const worker = getOrCreateAvifWorker()
  if (worker) {
    try {
      if (!workerInitialized) {
        const wasmCopy = wasmBinary?.slice(0)
        await postWorkerJob(
          worker,
          { type: 'init', wasmBinary: wasmCopy },
          wasmCopy ? [wasmCopy] : []
        )
        workerInitialized = true
      }
      return
    } catch {
      workerDisabled = true
      resetAvifWorker()
    }
  }
  await ensureLocalAvifEncoderReady(wasmBinary)
}

export async function encodeAvif(
  data: ImageData,
  options?: AvifEncodeOptions,
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  signal?.throwIfAborted()
  const wasmBinary = await resolveAvifWasmBinary()
  const worker = getOrCreateAvifWorker()
  if (worker) {
    // Copy pixel bytes into an owned ArrayBuffer so transferring does not detach caller's ImageData.
    const ownedBuffer =
      data.data.byteOffset === 0 && data.data.byteLength === data.data.buffer.byteLength
        ? data.data.buffer.slice(0)
        : new Uint8Array(data.data).buffer
    const needsWasm = !workerInitialized
    const wasmCopy = needsWasm ? wasmBinary?.slice(0) : undefined
    const transfer: Transferable[] = wasmCopy ? [ownedBuffer, wasmCopy] : [ownedBuffer]
    try {
      const encoded = await postWorkerJob(
        worker,
        {
          type: 'encode',
          wasmBinary: wasmCopy,
          width: data.width,
          height: data.height,
          buffer: ownedBuffer,
          options
        },
        transfer,
        signal
      )
      if (needsWasm) workerInitialized = true
      if (encoded) return encoded
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        throw error
      }
      workerDisabled = true
      resetAvifWorker()
    }
  }

  return encodeAvifInThread(data, wasmBinary, options)
}
