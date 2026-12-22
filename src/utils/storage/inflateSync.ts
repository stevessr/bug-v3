// Zero-dependency RFC 1951 raw DEFLATE decoder (matches fflate.inflateSync / node:zlib inflateRawSync).
// Used only for decode-only compatibility with legacy `eg1:` compressed emoji group records.

const LENGTH_BASE = new Uint16Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258
])

const LENGTH_EXTRA = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
])

const DIST_BASE = new Uint16Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577
])

const DIST_EXTRA = new Uint8Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
])

const CODE_LENGTH_ORDER = new Uint8Array([
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15
])

const MAX_BITS = 15

interface HuffmanTable {
  // Entry encoding: (symbol << 4) | bitLength; 0 means unused/invalid.
  table: Int32Array
  maxBits: number
  mask: number
}

function buildHuffmanTable(lengths: Uint8Array, offset: number, count: number): HuffmanTable {
  let maxBits = 0
  const blCount = new Int32Array(MAX_BITS + 1)

  for (let i = 0; i < count; i++) {
    const len = lengths[offset + i]
    if (len > MAX_BITS) {
      throw new Error('Invalid DEFLATE Huffman code length')
    }
    if (len > 0) {
      blCount[len]++
      if (len > maxBits) maxBits = len
    }
  }

  if (maxBits === 0) {
    return { table: new Int32Array(1), maxBits: 1, mask: 0 }
  }

  const nextCode = new Int32Array(MAX_BITS + 1)
  let code = 0
  for (let bits = 1; bits <= maxBits; bits++) {
    code = (code + blCount[bits - 1]) << 1
    nextCode[bits] = code
  }

  const tableSize = 1 << maxBits
  const table = new Int32Array(tableSize)

  for (let sym = 0; sym < count; sym++) {
    const len = lengths[offset + sym]
    if (len === 0) continue

    const c = nextCode[len]++
    // Reverse bits to match RFC 1951 LSB-first bitstream ordering.
    let reversed = 0
    for (let b = 0; b < len; b++) {
      reversed = (reversed << 1) | ((c >>> b) & 1)
    }

    const entry = (sym << 4) | len
    const step = 1 << len
    for (let idx = reversed; idx < tableSize; idx += step) {
      table[idx] = entry
    }
  }

  return { table, maxBits, mask: tableSize - 1 }
}

const FIXED_LIT_LEN_LENGTHS = new Uint8Array(288)
FIXED_LIT_LEN_LENGTHS.fill(8, 0, 144)
FIXED_LIT_LEN_LENGTHS.fill(9, 144, 256)
FIXED_LIT_LEN_LENGTHS.fill(7, 256, 280)
FIXED_LIT_LEN_LENGTHS.fill(8, 280, 288)

const FIXED_DIST_LENGTHS = new Uint8Array(32)
FIXED_DIST_LENGTHS.fill(5)

const FIXED_LIT_LEN_TABLE = buildHuffmanTable(FIXED_LIT_LEN_LENGTHS, 0, 288)
const FIXED_DIST_TABLE = buildHuffmanTable(FIXED_DIST_LENGTHS, 0, 32)

/**
 * Inflate a raw RFC 1951 DEFLATE byte stream.
 */
export function inflateSync(data: Uint8Array): Uint8Array {
  const inputLen = data.length
  let bytePos = 0
  let bitBuf = 0
  let bitCount = 0

  let out = new Uint8Array(Math.max(256, inputLen * 2))
  let outPos = 0

  const ensureCapacity = (extra: number) => {
    const required = outPos + extra
    if (required <= out.length) return
    let nextLen = out.length * 2
    while (nextLen < required) nextLen *= 2
    const next = new Uint8Array(nextLen)
    next.set(out.subarray(0, outPos))
    out = next
  }

  const fillBits = (needed: number) => {
    while (bitCount < needed && bytePos < inputLen) {
      bitBuf |= data[bytePos++] << bitCount
      bitCount += 8
    }
  }

  const readBits = (n: number): number => {
    if (n === 0) return 0
    fillBits(n)
    if (bitCount < n) {
      throw new Error('Unexpected end of DEFLATE stream')
    }
    const val = bitBuf & ((1 << n) - 1)
    bitBuf >>>= n
    bitCount -= n
    return val
  }

  const decodeSymbol = (huff: HuffmanTable): number => {
    fillBits(huff.maxBits)
    const entry = huff.table[bitBuf & huff.mask]
    if (entry === 0) {
      throw new Error('Invalid DEFLATE Huffman code')
    }
    const len = entry & 0xf
    if (len > bitCount) {
      throw new Error('Unexpected end of DEFLATE stream')
    }
    bitBuf >>>= len
    bitCount -= len
    return entry >>> 4
  }

  const decodeHuffmanBlock = (litLenTable: HuffmanTable, distTable: HuffmanTable) => {
    while (true) {
      const sym = decodeSymbol(litLenTable)
      if (sym < 256) {
        ensureCapacity(1)
        out[outPos++] = sym
      } else if (sym === 256) {
        return
      } else {
        const lenIdx = sym - 257
        if (lenIdx >= LENGTH_BASE.length) {
          throw new Error('Invalid DEFLATE length symbol')
        }
        const length = LENGTH_BASE[lenIdx] + readBits(LENGTH_EXTRA[lenIdx])
        const distSym = decodeSymbol(distTable)
        if (distSym >= DIST_BASE.length) {
          throw new Error('Invalid DEFLATE distance symbol')
        }
        const dist = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym])
        if (dist > outPos) {
          throw new Error('Invalid DEFLATE back-reference distance')
        }
        ensureCapacity(length)
        for (let i = 0; i < length; i++) {
          out[outPos] = out[outPos - dist]
          outPos++
        }
      }
    }
  }

  let isFinal = 0
  do {
    isFinal = readBits(1)
    const btype = readBits(2)

    if (btype === 0) {
      // Align to next byte boundary for stored block.
      const discard = bitCount & 7
      if (discard > 0) {
        bitBuf >>>= discard
        bitCount -= discard
      }
      // Consume remaining buffered whole bytes back into bytePos.
      while (bitCount >= 8) {
        bytePos--
        bitCount -= 8
      }
      bitBuf = 0
      bitCount = 0

      if (bytePos + 4 > inputLen) {
        throw new Error('Unexpected end of DEFLATE stored block header')
      }
      const len = data[bytePos] | (data[bytePos + 1] << 8)
      const nlen = data[bytePos + 2] | (data[bytePos + 3] << 8)
      bytePos += 4
      if ((len ^ 0xffff) !== nlen) {
        throw new Error('Invalid DEFLATE stored block length check')
      }
      if (bytePos + len > inputLen) {
        throw new Error('Unexpected end of DEFLATE stored block data')
      }
      ensureCapacity(len)
      out.set(data.subarray(bytePos, bytePos + len), outPos)
      bytePos += len
      outPos += len
    } else if (btype === 1) {
      decodeHuffmanBlock(FIXED_LIT_LEN_TABLE, FIXED_DIST_TABLE)
    } else if (btype === 2) {
      const hlit = readBits(5) + 257
      const hdist = readBits(5) + 1
      const hclen = readBits(4) + 4
      if (hlit > 286 || hdist > 30) {
        throw new Error('Invalid DEFLATE dynamic Huffman header')
      }

      const codeLenLengths = new Uint8Array(19)
      for (let i = 0; i < hclen; i++) {
        codeLenLengths[CODE_LENGTH_ORDER[i]] = readBits(3)
      }
      const codeLenTable = buildHuffmanTable(codeLenLengths, 0, 19)

      const totalCodes = hlit + hdist
      const lengths = new Uint8Array(totalCodes)
      let idx = 0
      while (idx < totalCodes) {
        const sym = decodeSymbol(codeLenTable)
        if (sym < 16) {
          lengths[idx++] = sym
        } else if (sym === 16) {
          if (idx === 0) {
            throw new Error('Invalid DEFLATE repeat code')
          }
          const repeat = 3 + readBits(2)
          if (idx + repeat > totalCodes) {
            throw new Error('DEFLATE repeat code overflow')
          }
          const prev = lengths[idx - 1]
          lengths.fill(prev, idx, idx + repeat)
          idx += repeat
        } else if (sym === 17) {
          const repeat = 3 + readBits(3)
          if (idx + repeat > totalCodes) {
            throw new Error('DEFLATE zero repeat overflow')
          }
          idx += repeat
        } else {
          const repeat = 11 + readBits(7)
          if (idx + repeat > totalCodes) {
            throw new Error('DEFLATE zero repeat overflow')
          }
          idx += repeat
        }
      }

      const litLenTable = buildHuffmanTable(lengths, 0, hlit)
      const distTable = buildHuffmanTable(lengths, hlit, hdist)
      decodeHuffmanBlock(litLenTable, distTable)
    } else {
      throw new Error('Invalid DEFLATE block type')
    }
  } while (isFinal === 0)

  return out.subarray(0, outPos)
}
