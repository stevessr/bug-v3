import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createCrx3Buffer, packCrx3 } from '../lib/crx3.js'
import { collectDirectoryEntries, createZipBuffer, writeZipFile } from '../lib/zip.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')

function decodeVarint(buffer, offset) {
  let result = 0
  let shift = 0
  let pos = offset
  while (pos < buffer.length) {
    const byte = buffer[pos++]
    result |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) return { value: result >>> 0, nextOffset: pos }
    shift += 7
  }
  throw new Error('Truncated varint')
}

function parseLengthDelimitedFields(buffer) {
  const fields = []
  let pos = 0
  while (pos < buffer.length) {
    const tag = decodeVarint(buffer, pos)
    pos = tag.nextOffset
    const fieldNumber = tag.value >>> 3
    const wireType = tag.value & 7
    assert.equal(wireType, 2, `unexpected wire type ${wireType}`)
    const len = decodeVarint(buffer, pos)
    pos = len.nextOffset
    const payload = buffer.subarray(pos, pos + len.value)
    pos += len.value
    fields.push({ fieldNumber, payload })
  }
  return fields
}

test('zero-dependency zip helper produces valid archives verified by unzip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-helper-test-'))
  try {
    const srcDir = path.join(dir, 'src')
    fs.mkdirSync(path.join(srcDir, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(srcDir, 'manifest.json'), '{"name":"test"}')
    fs.writeFileSync(path.join(srcDir, 'nested', '表情.txt'), 'hello utf8 🌍')
    const bin = crypto.randomBytes(256)
    fs.writeFileSync(path.join(srcDir, 'nested', 'random.bin'), bin)

    const zipPath = path.join(dir, 'out.zip')
    const entries = collectDirectoryEntries(srcDir, { dot: true })
    assert.equal(entries.length, 3)
    writeZipFile(zipPath, entries, { level: 9 })

    execFileSync('unzip', ['-t', zipPath], { stdio: 'pipe' })
    assert.equal(
      execFileSync('unzip', ['-p', zipPath, 'manifest.json'], { encoding: 'utf8' }),
      '{"name":"test"}'
    )
    assert.deepEqual(execFileSync('unzip', ['-p', zipPath, 'nested/random.bin']), bin)
    // Verify UTF-8 filename flag (0x0800) with Python's zipfile (Info-ZIP 6.0 may misdecode as CP866)
    const utf8Check = execFileSync(
      'python3',
      [
        '-c',
        `import json, zipfile; z=zipfile.ZipFile(${JSON.stringify(zipPath)}); print(json.dumps({'names': z.namelist(), 'text': z.read('nested/表情.txt').decode('utf-8')}))`
      ],
      { encoding: 'utf8' }
    )
    const parsed = JSON.parse(utf8Check)
    assert.ok(parsed.names.includes('nested/表情.txt'))
    assert.equal(parsed.text, 'hello utf8 🌍')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('zero-dependency crx3 helper produces valid signed CRX3 packages', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crx3-helper-test-'))
  try {
    const distPath = path.join(dir, 'dist')
    fs.mkdirSync(distPath, { recursive: true })
    fs.writeFileSync(path.join(distPath, 'manifest.json'), '{"manifest_version":3,"name":"demo"}')
    fs.writeFileSync(path.join(distPath, 'bg.js'), 'console.log(1)')

    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicExponent: 0x10001,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    })
    const keyPath = path.join(dir, 'key.pem')
    fs.writeFileSync(keyPath, privateKey)

    const crxPath = path.join(dir, 'test.crx')
    const { appId } = packCrx3({ distPath, keyPath, outputPath: crxPath })
    assert.match(appId, /^[a-p]{32}$/)

    const crx = fs.readFileSync(crxPath)
    assert.equal(crx.subarray(0, 4).toString('utf8'), 'Cr24')
    assert.equal(crx.readUInt32LE(4), 3)
    const headerLen = crx.readUInt32LE(8)
    const header = crx.subarray(12, 12 + headerLen)
    const zipBuffer = crx.subarray(12 + headerLen)

    const headerFields = parseLengthDelimitedFields(header)
    const proofPayload = headerFields.find(f => f.fieldNumber === 2)?.payload
    const signedHeaderData = headerFields.find(f => f.fieldNumber === 10000)?.payload
    assert.ok(proofPayload && signedHeaderData)

    const proofFields = parseLengthDelimitedFields(proofPayload)
    const publicKeyDer = proofFields.find(f => f.fieldNumber === 1)?.payload
    const signature = proofFields.find(f => f.fieldNumber === 2)?.payload
    assert.ok(publicKeyDer && signature)

    const sizeBuf = Buffer.allocUnsafe(4)
    sizeBuf.writeUInt32LE(signedHeaderData.length, 0)
    const verifier = crypto.createVerify('sha256')
    verifier.update(Buffer.from('CRX3 SignedData\0', 'utf8'))
    verifier.update(sizeBuf)
    verifier.update(signedHeaderData)
    verifier.update(zipBuffer)
    const pubKeyObj = crypto.createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' })
    assert.equal(verifier.verify(pubKeyObj, signature), true)

    // Verify embedded ZIP payload extracts cleanly
    const zipPath = path.join(dir, 'embedded.zip')
    fs.writeFileSync(zipPath, zipBuffer)
    execFileSync('unzip', ['-t', zipPath], { stdio: 'pipe' })
    assert.equal(
      execFileSync('unzip', ['-p', zipPath, 'manifest.json'], { encoding: 'utf8' }),
      '{"manifest_version":3,"name":"demo"}'
    )

    // Direct createCrx3Buffer smoke test matches appId
    const direct = createCrx3Buffer({
      zipBuffer: createZipBuffer([{ name: 'manifest.json', data: '{}' }]),
      privateKeyPem: privateKey
    })
    assert.equal(direct.appId, appId)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('package.json removes archiver, crx3, jsonc-eslint-parser, and terser', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  for (const name of ['archiver', 'crx3', 'jsonc-eslint-parser', 'terser']) {
    assert.equal(name in (pkg.dependencies || {}), false, `${name} still in dependencies`)
    assert.equal(name in (pkg.devDependencies || {}), false, `${name} still in devDependencies`)
  }
})
