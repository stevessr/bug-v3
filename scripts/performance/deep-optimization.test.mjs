import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants as zlibConstants,
  deflateRawSync
} from 'node:zlib'
import ts from 'typescript'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')

const read = relativePath => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')

function loadInflateSync() {
  const source = read('src/utils/storage/inflateSync.ts')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  })
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', outputText)
  fn(
    specifier => {
      throw new Error(`Unexpected import in inflateSync.ts: ${specifier}`)
    },
    mod,
    mod.exports
  )
  return mod.exports.inflateSync
}

test('zero-dep inflateSync matches node:zlib deflateRawSync across block types', () => {
  const inflateSync = loadInflateSync()

  const assertRoundTrip = (name, buf, levels) => {
    for (const level of levels) {
      const deflated = deflateRawSync(buf, { level })
      const inflated = Buffer.from(inflateSync(new Uint8Array(deflated)))
      assert.deepEqual(inflated, buf, `Mismatch for ${name} at level ${level}`)
    }
  }

  assertRoundTrip('empty', Buffer.alloc(0), [0, 1, 6, 9])
  assertRoundTrip('short-ascii', Buffer.from('Hello, emoji-extension DEFLATE!'), [0, 1, 6, 9])
  assertRoundTrip('repeat-dist-1', Buffer.from('a'.repeat(4096)), [1, 6, 9])
  assertRoundTrip('repeat-dist-3', Buffer.from('abc'.repeat(2048)), [1, 6, 9])

  const group = {
    id: 'fixture',
    name: '测试表情包😀',
    emojis: Array.from({ length: 500 }, (_, i) => ({
      id: `fixture_${i}`,
      name: `表情 ${i}`,
      url: `https://linux.do/uploads/default/original/3X/abc/fixture-${i}.webp`,
      customOutput: `![表情 ${i}|32x32](upload://fixture${i}.webp)`,
      tags: ['动画', '😀']
    }))
  }
  assertRoundTrip('emoji-group-500', Buffer.from(JSON.stringify(group), 'utf8'), [0, 6, 9])

  // Deterministic 64 KiB incompressible payload (exercises multi-block stored/dynamic paths).
  const randomBuf = Buffer.alloc(65536)
  let state = 0x12345678
  for (let i = 0; i < randomBuf.length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0
    randomBuf[i] = state >>> 24
  }
  assertRoundTrip('incompressible-64k', randomBuf, [0, 6])

  // Invalid block type (BFINAL=1, BTYPE=11 -> 0b111 = 0x07).
  assert.throws(() => inflateSync(new Uint8Array([0x07])), /Invalid DEFLATE block type/)
})

test('package.json no longer includes @ffmpeg/util, fflate, or eslint-plugin-prettier', () => {
  const pkg = JSON.parse(read('package.json'))
  for (const dep of ['@ffmpeg/util', 'fflate', 'eslint-plugin-prettier']) {
    assert.equal(dep in (pkg.dependencies || {}), false, `${dep} still in dependencies`)
    assert.equal(dep in (pkg.devDependencies || {}), false, `${dep} still in devDependencies`)
  }
})

test('Tailwind v4 scanning is scoped and duplicate CSS @imports are removed', () => {
  const mainCss = read('src/styles/main.css')
  assert.match(mainCss, /@import\s+['"]tailwindcss['"]\s+source\(none\);/)
  assert.match(mainCss, /@source\s+/)

  const composerCss = read('src/options/components/discourse/css/Composer.css')
  assert.doesNotMatch(composerCss, /@import\s+['"]katex\/dist\/katex\.min\.css['"]/)

  const optionsCss = read('src/styles/options.css')
  assert.doesNotMatch(optionsCss, /@import\s+['"]\.\/antdOverrides\.css['"]/)
})

test('dist CSS, fonts, highlight.js, and fflate chunks meet deep-optimization targets', t => {
  const distDir = path.join(repoRoot, 'dist')
  const assetsDir = path.join(distDir, 'assets')
  if (!fs.existsSync(assetsDir)) {
    t.skip('dist/assets not present yet')
    return
  }

  const faCssPath = path.join(assetsDir, 'FaIcon.css')
  assert.ok(fs.existsSync(faCssPath), 'dist/assets/FaIcon.css should exist')
  const faCss = fs.readFileSync(faCssPath, 'utf8')
  const faCssBytes = Buffer.byteLength(faCss, 'utf8')
  assert.ok(faCssBytes < 10 * 1024, `FaIcon.css too large: ${faCssBytes} bytes`)
  for (const icon of ['magnifying-glass', 'bookmark', 'rocket', 'bell', 'chevron-down']) {
    assert.ok(faCss.includes(`.fa-${icon}`), `FaIcon.css missing .fa-${icon}`)
  }

  const cssFilesWithKatex = fs
    .readdirSync(assetsDir)
    .filter(name => name.endsWith('.css'))
    .filter(name => fs.readFileSync(path.join(assetsDir, name), 'utf8').includes('KaTeX_AMS'))
  assert.equal(
    cssFilesWithKatex.length,
    0,
    `Unexpected KaTeX CSS emitted: ${cssFilesWithKatex.join(', ')}`
  )

  const katexFonts = fs.readdirSync(assetsDir).filter(name => /^KaTeX_.*\.(woff2?|ttf)$/.test(name))
  assert.deepEqual(katexFonts, [], `Unexpected KaTeX font files emitted: ${katexFonts.join(', ')}`)
  assert.equal(fs.existsSync(path.join(assetsDir, 'vendor-katex.css')), false)

  // Brotli-compressed WASM assets + gzip-compressed brotli bootstrapper.
  assert.ok(fs.existsSync(path.join(assetsDir, 'ffmpeg-core.wasm.br')))
  assert.ok(fs.existsSync(path.join(assetsDir, 'avif_enc.wasm.br')))
  assert.ok(fs.existsSync(path.join(assetsDir, 'brotli_wasm_bg.wasm.gz')))
  assert.equal(fs.existsSync(path.join(assetsDir, 'ffmpeg-core.wasm.gz')), false)
  assert.equal(fs.existsSync(path.join(assetsDir, 'avif_enc.wasm.gz')), false)

  // Minified _locales messages.json files.
  let localesTotal = 0
  for (const locale of ['en', 'zh_CN']) {
    const filePath = path.join(distDir, '_locales', locale, 'messages.json')
    assert.ok(fs.existsSync(filePath), `Missing ${filePath}`)
    const raw = fs.readFileSync(filePath, 'utf8')
    localesTotal += Buffer.byteLength(raw, 'utf8')
    assert.doesNotMatch(raw, /"description"\s*:/)
    const parsed = JSON.parse(raw)
    assert.ok(Object.keys(parsed).length > 50)
  }
  assert.ok(localesTotal < 100 * 1024, `dist/_locales too large: ${localesTotal} bytes`)

  const vendorHighlightPath = path.join(distDir, 'js', 'vendor-highlight.js')
  assert.ok(fs.existsSync(vendorHighlightPath), 'dist/js/vendor-highlight.js should exist')
  const vendorHighlightBytes = fs.statSync(vendorHighlightPath).size
  assert.ok(
    vendorHighlightBytes < 30 * 1024,
    `vendor-highlight.js too large: ${vendorHighlightBytes} bytes`
  )

  assert.equal(
    fs.existsSync(path.join(distDir, 'js', 'browser2.js')),
    false,
    'Old fflate chunk dist/js/browser2.js should not exist'
  )
})

test('KaTeX uses native MathML without CSS imports and legacy unused CSS is removed', () => {
  const legacyCss = path.join(
    repoRoot,
    'src/options/components/discourse/linux.do/common_25b41dadd66e3b53bfd4a1d524b95f32d910daa5.css'
  )
  assert.equal(fs.existsSync(legacyCss), false, 'Unused legacy linux.do CSS should be removed')

  const katexFiles = [
    'src/components/editor/wysiwyg/WysiwygEditor.tsx',
    'src/options/components/discourse/bbcode/renderDiscourse.ts',
    'src/options/components/discourse/composer/Composer.tsx',
    'src/options/components/discourse/topic/AiSummaryModal.tsx',
    'src/sidebar/Agent.vue'
  ]
  for (const rel of katexFiles) {
    const src = read(rel)
    assert.doesNotMatch(src, /katex\/dist\/katex\.min\.css/, `${rel} must not import katex CSS`)
    assert.match(src, /output:\s*['"]mathml['"]/, `${rel} must render KaTeX as MathML`)
  }
})

test('Brotli-9 round-trips WASM magic header payload cleanly', () => {
  const fakeWasm = Buffer.concat([
    Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    Buffer.alloc(4096, 0x42)
  ])
  const compressed = brotliCompressSync(fakeWasm, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 }
  })
  const restored = brotliDecompressSync(compressed)
  assert.deepEqual(restored, fakeWasm)
  assert.ok(compressed.length < fakeWasm.length)
})
