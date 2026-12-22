import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function computeCrc32(buffer) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buffer) >>> 0
  }
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function toDosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()))
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const seconds = Math.floor(date.getSeconds() / 2)
  return {
    dosTime: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    dosDate: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f)
  }
}

function toPosixRelative(rootDir, fullPath) {
  return path.relative(rootDir, fullPath).split(path.sep).join('/')
}

/**
 * Recursively collect files in deterministic sorted order.
 * @param {string} rootDir
 * @param {{ ignore?: Iterable<string>, dot?: boolean }} [options]
 * @returns {Array<{ name: string, data: Buffer, mtime: Date }>}
 */
export function collectDirectoryEntries(rootDir, { ignore = [], dot = true } = {}) {
  const ignoreSet = ignore instanceof Set ? ignore : new Set(ignore)
  const entries = []

  const walk = currentDir => {
    const dirents = fs.readdirSync(currentDir, { withFileTypes: true })
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

    for (const dirent of dirents) {
      if (!dot && dirent.name.startsWith('.')) continue
      const fullPath = path.join(currentDir, dirent.name)
      const relPath = toPosixRelative(rootDir, fullPath)
      if (ignoreSet.has(relPath)) continue

      if (dirent.isDirectory()) {
        walk(fullPath)
      } else if (dirent.isFile()) {
        const stat = fs.statSync(fullPath)
        entries.push({
          name: relPath,
          data: fs.readFileSync(fullPath),
          mtime: stat.mtime
        })
      }
    }
  }

  walk(rootDir)
  return entries
}

/**
 * Create a standard ZIP buffer using only Node built-in zlib.
 * Uses DEFLATE when smaller than raw bytes; otherwise stores uncompressed.
 * @param {Array<{ name: string, data: Buffer | Uint8Array | string, mtime?: Date }>} entries
 * @param {{ level?: number }} [options]
 * @returns {Buffer}
 */
export function createZipBuffer(entries, { level = 9 } = {}) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8')
    const rawData = Buffer.isBuffer(entry.data)
      ? entry.data
      : typeof entry.data === 'string'
        ? Buffer.from(entry.data, 'utf8')
        : Buffer.from(entry.data)
    const crc = computeCrc32(rawData)
    const deflated = rawData.length > 0 ? zlib.deflateRawSync(rawData, { level }) : Buffer.alloc(0)
    const useDeflate = deflated.length < rawData.length
    const payload = useDeflate ? deflated : rawData
    const method = useDeflate ? 8 : 0
    const { dosTime, dosDate } = toDosDateTime(entry.mtime || new Date())
    const flags = 0x0800 // UTF-8 filename

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(flags, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(payload.length, 18)
    localHeader.writeUInt32LE(rawData.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28) // extra length

    localParts.push(localHeader, nameBuf, payload)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4) // version made by
    centralHeader.writeUInt16LE(20, 6) // version needed
    centralHeader.writeUInt16LE(flags, 8)
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(payload.length, 20)
    centralHeader.writeUInt32LE(rawData.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30) // extra length
    centralHeader.writeUInt16LE(0, 32) // comment length
    centralHeader.writeUInt16LE(0, 34) // disk number
    centralHeader.writeUInt16LE(0, 36) // internal attrs
    centralHeader.writeUInt32LE(0, 38) // external attrs
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + payload.length
  }

  const centralDirOffset = offset
  let centralDirSize = 0
  for (const part of centralParts) centralDirSize += part.length

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4) // disk number
  eocd.writeUInt16LE(0, 6) // central dir start disk
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirSize, 12)
  eocd.writeUInt32LE(centralDirOffset, 16)
  eocd.writeUInt16LE(0, 20) // comment length

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

/**
 * Write entries to a ZIP file on disk.
 * @param {string} outputPath
 * @param {Array<{ name: string, data: Buffer | Uint8Array | string, mtime?: Date }>} entries
 * @param {{ level?: number }} [options]
 * @returns {{ outputPath: string, bytes: number }}
 */
export function writeZipFile(outputPath, entries, options = {}) {
  const buffer = createZipBuffer(entries, options)
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  fs.writeFileSync(outputPath, buffer)
  return { outputPath, bytes: buffer.length }
}
