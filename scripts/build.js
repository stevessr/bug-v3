#!/usr/bin/env node
// 跨平台构建脚本
import { spawn } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import { createRequire } from 'module'
import path from 'path'
import { promisify } from 'util'
import zlib from 'zlib'

const gzipAsync = promisify(zlib.gzip)
const brotliCompressAsync = promisify(zlib.brotliCompress)

// 定义环境变量配置
const configs = {
  dev: {
    ENABLE_LOGGING: 'true',
    NODE_ENV: 'development'
  },

  build: {
    ENABLE_LOGGING: 'false',
    NODE_ENV: 'production'
  },

  'build:prod': {
    ENABLE_LOGGING: 'false',
    NODE_ENV: 'production'
  },
  'build:minimal': {
    ENABLE_LOGGING: 'false',
    NODE_ENV: 'production',
    BUILD_FAST: 'true'
  },
  // 本地迭代专用：保留全部入口，但关闭压缩、代码分割和 tree-shaking。
  // 产物不可用于发布；发布请使用 build 或 build:prod。
  'build:fast': {
    ENABLE_LOGGING: 'false',
    NODE_ENV: 'production',
    BUILD_FAST: 'true',
    BUILD_MINIFIED: 'false'
  },
  // 新增：仅编译、不混淆（调试用）
  'build:debug': {
    ENABLE_LOGGING: 'true',
    NODE_ENV: 'production',
    BUILD_MINIFIED: 'false',
    BUILD_FAST: 'true'
  },
  'build:perf': {
    ENABLE_LOGGING: 'false',
    NODE_ENV: 'production',
    BUILD_MANIFEST: 'true'
  }
}

// 解析命令行参数
const args = process.argv.slice(2)
// 移除变体选择功能：不再把首个参数解释为变体。
// 用法现在为：node scripts/build.js <buildType>
let buildType = 'dev'

if (args.length === 0) {
  buildType = 'dev'
} else {
  if (Object.prototype.hasOwnProperty.call(configs, args[0])) {
    buildType = args[0]
  } else {
    console.error(`未知的构建类型或不再支持变体参数：${args[0]}`)
    console.error(`可用的构建类型：${Object.keys(configs).join(', ')}`)
    process.exit(1)
  }
}

const config = configs[buildType]
if (!config) {
  console.error(`未知的构建类型：${buildType}`)
  console.error(`可用的构建类型：${Object.keys(configs).join(', ')}`)
  process.exit(1)
}

const disableForumBrowser =
  args.includes('--no-browser') ||
  process.env.npm_config_no_browser === 'true' ||
  process.env.npm_config_browser === 'false'
const buildEnv = {
  ...config,
  ENABLE_FORUM_BROWSER: disableForumBrowser ? 'false' : 'true',
  ENABLE_LOCAL_MCP_BRIDGE: disableForumBrowser ? 'false' : 'true'
}

// 设置环境变量
Object.assign(process.env, buildEnv)

// Note: JSON asset preparation has been moved to a separate script.
// Run `node scripts/prepare-json-assets.js` to generate CloudFlare Worker JSON assets.
// This is only needed when updating defaultEmojiGroups for the CF Worker deployment.

// 打印配置信息
console.log(`🚀 开始构建 (${buildType})`)
console.log(`📋 配置:`)
Object.entries(buildEnv).forEach(([key, value]) => {
  console.log(`   ${key}: ${value}`)
})

// 检查命令行参数是否包含 --no-eslint
const skipEslint = args.includes('--no-eslint')
const watchBuild = args.includes('--watch')

// Copy WASM files to public/wasm before build/dev starts
// This ensures they are available for both dev server and production build
try {
  const wasmSource = path.resolve(process.cwd(), 'scripts', 'wasm')
  const wasmPublicDest = path.resolve(process.cwd(), 'public', 'wasm')

  if (fs.existsSync(wasmSource)) {
    if (!fs.existsSync(wasmPublicDest)) {
      fs.mkdirSync(wasmPublicDest, { recursive: true })
    }

    const files = ['perceptual_hash.js', 'perceptual_hash.wasm', 'color_quantization.wasm']
    let copiedCount = 0

    files.forEach(file => {
      const srcPath = path.join(wasmSource, file)
      const destPath = path.join(wasmPublicDest, file)

      if (fs.existsSync(srcPath)) {
        const srcStat = fs.statSync(srcPath)
        const destStat = fs.existsSync(destPath) ? fs.statSync(destPath) : null
        if (!destStat || destStat.size !== srcStat.size || destStat.mtimeMs < srcStat.mtimeMs) {
          fs.copyFileSync(srcPath, destPath)
          copiedCount++
        }
      }
    })

    if (copiedCount > 0) {
      console.log(`✨ Pre-copied ${copiedCount} WASM files to public/wasm/`)
    }
  }
} catch (e) {
  console.warn('⚠️ Failed to pre-copy WASM files:', e)
}

// 执行 vite（开发或构建）。直接启动 Vite 的 Node CLI，避免每次构建都再
// 启动一次 pnpm exec（在短迭代构建中可省掉约 0.3~0.5 秒）。依赖仍由
// pnpm 管理，只有运行时的 CLI 调度改为直接调用。
function resolveViteCli() {
  const viteCli = path.resolve(process.cwd(), 'node_modules', 'vite', 'bin', 'vite.js')
  if (!fs.existsSync(viteCli)) {
    throw new Error('Unable to find Vite CLI. Run `pnpm install` before building.')
  }
  return viteCli
}

// 构建后把 dist/assets/{ffmpeg-core.wasm,avif_enc.wasm} 压成 *.wasm.gz（gzip -9）。
// 运行时通过 DecompressionStream 解压——全本地解压、离线可用，大幅压缩包体积。
// dev 构建不产出 dist；--watch 进程不退出（gzip 永不执行），运行时检测不到 gz 会
// 自动回退到未压缩 wasm，行为一致。
async function compressWasmAssets() {
  const assetsDir = path.resolve(process.cwd(), 'dist', 'assets')
  const cacheDir = path.resolve(process.cwd(), 'node_modules', '.cache', 'bug-v3-wasm-cache')
  const targets = [
    { fileName: 'ffmpeg-core.wasm', format: 'br' },
    { fileName: 'avif_enc.wasm', format: 'br' },
    { fileName: 'brotli_wasm_bg.wasm', format: 'gz' }
  ]
  const toMb = bytes => `${(bytes / 1024 / 1024).toFixed(1)}MB`

  try {
    fs.mkdirSync(cacheDir, { recursive: true })
  } catch {
    // Ignore read-only cache directories; fall back to uncached compression.
  }

  await Promise.all(
    targets.map(async ({ fileName, format }) => {
      const wasmPath = path.join(assetsDir, fileName)
      if (!fs.existsSync(wasmPath)) {
        console.log(`ℹ️ dist/assets/${fileName} 不存在，跳过 wasm 压缩`)
        return
      }
      const startedAt = Date.now()
      const raw = fs.readFileSync(wasmPath)
      const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16)
      const cachePath = path.join(cacheDir, `${fileName}.${raw.length}.${hash}.${format}`)
      const outPath = `${wasmPath}.${format}`

      if (fs.existsSync(cachePath)) {
        fs.copyFileSync(cachePath, outPath)
        const cachedSize = fs.statSync(outPath).size
        fs.rmSync(wasmPath)
        console.log(
          `🗜️ ${fileName} → ${fileName}.${format}: ${toMb(raw.length)} → ${toMb(cachedSize)} (cached, ${Date.now() - startedAt}ms)`
        )
        return
      }

      const compressed =
        format === 'br'
          ? await brotliCompressAsync(raw, {
              params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 }
            })
          : await gzipAsync(raw, { level: 9 })
      fs.writeFileSync(outPath, compressed)
      try {
        fs.writeFileSync(cachePath, compressed)
      } catch {
        // Best-effort cache write; never fail the build if node_modules is read-only.
      }
      fs.rmSync(wasmPath)
      console.log(
        `🗜️ ${fileName} → ${fileName}.${format}: ${toMb(raw.length)} → ${toMb(
          compressed.length
        )} (${Date.now() - startedAt}ms)`
      )
    })
  )
}

async function minifyFfmpegCoreJs() {
  const targetPath = path.resolve(process.cwd(), 'dist', 'assets', 'ffmpeg-core.js')
  if (!fs.existsSync(targetPath)) return

  const startedAt = Date.now()
  const raw = fs.readFileSync(targetPath)
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16)
  const cacheDir = path.resolve(process.cwd(), 'node_modules', '.cache', 'bug-v3-wasm-cache')
  const cachePath = path.join(cacheDir, `ffmpeg-core.js.${raw.length}.${hash}.min.js`)

  try {
    fs.mkdirSync(cacheDir, { recursive: true })
  } catch {
    // Ignore read-only cache directories.
  }

  if (fs.existsSync(cachePath)) {
    fs.copyFileSync(cachePath, targetPath)
    const cachedSize = fs.statSync(targetPath).size
    console.log(
      `✨ ffmpeg-core.js minified: ${(raw.length / 1024).toFixed(1)} KiB → ${(cachedSize / 1024).toFixed(1)} KiB (cached, ${Date.now() - startedAt}ms)`
    )
    return
  }

  const req = createRequire(import.meta.url)
  const viteReq = createRequire(req.resolve('vite'))
  const { rolldown } = await import(viteReq.resolve('rolldown'))
  const bundle = await rolldown({ input: targetPath, treeshake: false })
  try {
    const out = await bundle.generate({ format: 'es', minify: true, comments: false })
    const minified = out.output[0].code
    fs.writeFileSync(targetPath, minified)
    try {
      fs.writeFileSync(cachePath, minified)
    } catch {
      // Best-effort cache write.
    }
    console.log(
      `✨ ffmpeg-core.js minified: ${(raw.length / 1024).toFixed(1)} KiB → ${(Buffer.byteLength(minified, 'utf8') / 1024).toFixed(1)} KiB (${Date.now() - startedAt}ms)`
    )
  } finally {
    await bundle.close()
  }
}

function minifyDistLocales() {
  const localesDir = path.resolve(process.cwd(), 'dist', '_locales')
  if (!fs.existsSync(localesDir)) return

  let rawTotal = 0
  let minTotal = 0
  let count = 0

  for (const entry of fs.readdirSync(localesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const messagesPath = path.join(localesDir, entry.name, 'messages.json')
    if (!fs.existsSync(messagesPath)) continue

    const rawText = fs.readFileSync(messagesPath, 'utf8')
    const parsed = JSON.parse(rawText)
    const slim = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (value && typeof value === 'object' && 'message' in value) {
        slim[key] = value.placeholders
          ? { message: value.message, placeholders: value.placeholders }
          : { message: value.message }
      }
    }
    const minified = JSON.stringify(slim)
    fs.writeFileSync(messagesPath, minified)
    rawTotal += Buffer.byteLength(rawText, 'utf8')
    minTotal += Buffer.byteLength(minified, 'utf8')
    count++
  }

  if (count > 0) {
    console.log(
      `🌐 _locales minified (${count} files): ${(rawTotal / 1024).toFixed(1)} KiB → ${(minTotal / 1024).toFixed(1)} KiB`
    )
  }
}

const viteArgs = buildType === 'dev' ? [] : ['build', ...(watchBuild ? ['--watch'] : [])]
const viteCli = resolveViteCli()
console.log(`⚡ Vite CLI: ${viteCli}`)

const child = spawn(process.execPath, [viteCli, ...viteArgs], {
  stdio: 'inherit',
  env: { ...process.env, SKIP_ESLINT: skipEslint ? 'true' : process.env.SKIP_ESLINT },
  shell: false
})

child.on('error', error => {
  console.error('❌ Failed to start Vite:', error)
  process.exit(1)
})

child.on('exit', async code => {
  if (code === 0 && buildType !== 'dev') {
    try {
      await Promise.all([compressWasmAssets(), minifyFfmpegCoreJs()])
      minifyDistLocales()
    } catch (error) {
      console.error('❌ Failed to post-process build assets:', error)
      process.exit(1)
    }
    console.log('✅ Build completed!')
  }
  process.exit(code)
})
