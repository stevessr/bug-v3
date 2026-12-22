#!/usr/bin/env node

import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import crypto from 'crypto'
import { packCrx3 } from './lib/crx3.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function parseArgs() {
  const argv = process.argv.slice(2)
  const res = { build: true, key: process.env.CRX_KEY_PATH || process.env.CRX_KEY || '', out: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--no-build') res.build = false
    else if (a === '--key' || a === '--key-path') res.key = argv[++i]
    else if (a === '--out' || a === '-o') res.out = argv[++i]
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/pack-crx.js [--no-build] [--key <path>] [--out <file.crx>]')
      process.exit(0)
    }
  }
  return res
}

function runBuild() {
  console.log('🔨 Running build...')
  const res = spawnSync('node', ['./scripts/build.js', 'build:minimal'], {
    stdio: 'inherit',
    shell: false
  })
  if (res.status !== 0) {
    console.error('Build failed. Aborting pack.')
    process.exit(res.status || 1)
  }
}

function ensureDistExists() {
  const d = path.resolve(__dirname, '..', 'dist')
  if (!fs.existsSync(d)) {
    console.error('dist/ not found. Run build first.')
    process.exit(1)
  }
  return d
}

function ensureKey(keyPath) {
  if (keyPath && fs.existsSync(keyPath)) return path.resolve(keyPath)

  // 使用固定的扩展密钥
  const fixedKeyPath = path.resolve(__dirname, 'extension-key.pem')
  if (fs.existsSync(fixedKeyPath)) {
    console.log('✅ 使用固定私钥:', fixedKeyPath)
    return fixedKeyPath
  }

  // 生成固定密钥
  console.log('🔑 生成固定的扩展签名密钥...')
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicExponent: 0x10001,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
  fs.writeFileSync(fixedKeyPath, privateKey, { mode: 0o600 })
  console.log('✅ 固定密钥已生成:', fixedKeyPath)
  console.log('⚠️  请备份此密钥文件，丢失将无法更新扩展！')

  return fixedKeyPath
}

async function packWithCrx(distPath, keyPath, outPath) {
  const outFile = outPath || path.resolve(process.cwd(), 'dist.crx')
  console.log(`📦 Packing ${distPath} -> ${outFile}`)

  try {
    const { appId, bytes } = packCrx3({
      distPath,
      keyPath,
      outputPath: outFile
    })

    console.log(`✅ .crx created at ${outFile} (${bytes} bytes, appId=${appId})`)
  } catch (error) {
    console.error('Failed to pack CRX3:', error.message)
    process.exit(1)
  }
}

async function main() {
  const opts = parseArgs()
  if (opts.build) runBuild()
  const distPath = ensureDistExists()
  const key = ensureKey(opts.key)
  const out = opts.out
    ? path.resolve(opts.out)
    : path.resolve(process.cwd(), `${path.basename(process.cwd())}.crx`)
  await packWithCrx(distPath, key, out)
}

main()
