import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'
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
    1,
    `Expected exactly 1 CSS file with KaTeX_AMS, got: ${cssFilesWithKatex.join(', ')}`
  )

  const katexCssPath = path.join(assetsDir, 'vendor-katex.css')
  if (fs.existsSync(katexCssPath)) {
    const katexCss = fs.readFileSync(katexCssPath, 'utf8')
    assert.doesNotMatch(katexCss, /\.woff\)/)
    assert.doesNotMatch(katexCss, /\.ttf\)/)
  }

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
