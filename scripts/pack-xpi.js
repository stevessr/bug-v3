#!/usr/bin/env node
/**
 * 打包 Firefox XPI 文件
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createFirefoxManifest } from './firefox-manifest.js'
import { collectDirectoryEntries, writeZipFile } from './lib/zip.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function createXPI({
  distPath = path.resolve(__dirname, '../dist'),
  outputPath = path.resolve(__dirname, '../bug-v3.xpi')
} = {}) {
  console.log('📦 创建 Firefox XPI 文件...')

  if (!fs.existsSync(distPath)) {
    console.error('❌ dist 目录不存在，请先运行构建')
    process.exit(1)
  }

  // Never rewrite dist/manifest.json: loading dist in Chromium after pack:xpi
  // must still use its service worker and Chromium-only keys/permissions.
  const entries = collectDirectoryEntries(distPath, { ignore: ['manifest.json'], dot: true })

  // Firefox 变体 manifest：剔除 Chromium-only 权限（sidePanel 等），
  // 打包时应用 sidebar_action / event page 归一化。
  const manifestSource = path.join(distPath, 'manifest.json')
  if (fs.existsSync(manifestSource)) {
    const sourceManifest = JSON.parse(fs.readFileSync(manifestSource, 'utf8'))
    entries.unshift({
      name: 'manifest.json',
      data: Buffer.from(JSON.stringify(createFirefoxManifest(sourceManifest), null, 2), 'utf8'),
      mtime: fs.statSync(manifestSource).mtime
    })
    console.log('✅ 已应用 Firefox manifest 归一化（剔除 Chromium-only 权限）')
  }

  const { bytes } = writeZipFile(outputPath, entries, { level: 9 })
  const sizeInMB = (bytes / 1024 / 1024).toFixed(2)
  console.log(`✅ XPI 文件已创建：${outputPath}`)
  console.log(`   文件大小：${sizeInMB} MB`)
  return Promise.resolve(outputPath)
}

// 如果直接运行此脚本
if (import.meta.url === `file://${process.argv[1]}`) {
  await createXPI()
}

export { createXPI }
