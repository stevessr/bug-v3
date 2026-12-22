import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { collectDirectoryEntries, createZipBuffer } from './zip.js'

const CRX_MAGIC = Buffer.from('Cr24', 'utf8')
const CRX_VERSION = u32le(3)
const SIGNATURE_CONTEXT = Buffer.from('CRX3 SignedData\0', 'utf8')
const CRX_ID_SIZE = 16

function u32le(value) {
  const buf = Buffer.allocUnsafe(4)
  buf.writeUInt32LE(value >>> 0, 0)
  return buf
}

export function encodeVarint(value) {
  let v = value >>> 0
  const bytes = []
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80)
    v >>>= 7
  }
  bytes.push(v)
  return Buffer.from(bytes)
}

export function encodeBytesField(fieldNumber, payload) {
  const tag = (fieldNumber << 3) | 2 // wire type 2: length-delimited
  return Buffer.concat([encodeVarint(tag), encodeVarint(payload.length), payload])
}

function encodeAppId(crxId) {
  let id = ''
  const hex = crxId.toString('hex')
  for (let i = 0; i < hex.length; i++) {
    id += (parseInt(hex[i], 16) + 0x0a).toString(26)
  }
  return id
}

/**
 * Wrap a ZIP buffer into a signed Chromium CRX3 package using Node's crypto module.
 * Matches Chromium's `components/crx_file/crx3.proto` wire format.
 */
export function createCrx3Buffer({ zipBuffer, privateKeyPem }) {
  const privateKey = crypto.createPrivateKey(privateKeyPem)
  const publicKey = crypto.createPublicKey(privateKey)
  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' })

  const crxId = crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, CRX_ID_SIZE)
  const appId = encodeAppId(crxId)

  // SignedData { optional bytes crx_id = 1; }
  const signedHeaderData = encodeBytesField(1, crxId)

  const signer = crypto.createSign('sha256')
  signer.update(SIGNATURE_CONTEXT)
  signer.update(u32le(signedHeaderData.length))
  signer.update(signedHeaderData)
  signer.update(zipBuffer)
  const signature = signer.sign(privateKey)

  // AsymmetricKeyProof { optional bytes public_key = 1; optional bytes signature = 2; }
  const proof = Buffer.concat([encodeBytesField(1, publicKeyDer), encodeBytesField(2, signature)])

  // CrxFileHeader { repeated AsymmetricKeyProof sha256_with_rsa = 2; optional bytes signed_header_data = 10000; }
  const header = Buffer.concat([
    encodeBytesField(2, proof),
    encodeBytesField(10000, signedHeaderData)
  ])

  const crxBuffer = Buffer.concat([CRX_MAGIC, CRX_VERSION, u32le(header.length), header, zipBuffer])

  return { crxBuffer, appId }
}

/**
 * Pack an extension directory into a signed CRX3 file.
 */
export function packCrx3({ distPath, keyPath, outputPath }) {
  const manifestPath = path.join(distPath, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`"${manifestPath}" file is missing`)
  }
  const privateKeyPem = fs.readFileSync(keyPath)
  const entries = collectDirectoryEntries(distPath, { dot: true })
  const zipBuffer = createZipBuffer(entries, { level: 9 })
  const { crxBuffer, appId } = createCrx3Buffer({ zipBuffer, privateKeyPem })

  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  fs.writeFileSync(outputPath, crxBuffer)
  return { outputPath, bytes: crxBuffer.length, appId }
}
