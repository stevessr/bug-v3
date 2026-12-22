import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')

const read = relativePath => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')

function loadTranspiledModule(relativePath, mocks = {}) {
  const source = read(relativePath)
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
      if (specifier in mocks) return mocks[specifier]
      throw new Error(`Unexpected eager require during fast path: ${specifier}`)
    },
    mod,
    mod.exports
  )
  return mod.exports
}

test('mcpBridgeBootstrap skips loading mcpBridge when autoConnect is false', async () => {
  const prevChrome = globalThis.chrome
  globalThis.chrome = {
    storage: {
      local: {
        get: async () => ({})
      }
    }
  }

  try {
    const bootstrap = loadTranspiledModule('src/background/handlers/mcpBridgeBootstrap.ts', {
      '@/agent/types': {
        DEFAULT_MCP_BRIDGE_SETTINGS: { autoConnect: false }
      }
    })
    await bootstrap.setupMcpBridge()
  } finally {
    globalThis.chrome = prevChrome
  }
})

test('handleAddToFavorites does not broadcast FAVORITES_UPDATED to every tab', () => {
  const src = read('src/background/handlers/handleAddToFavorites.ts')
  assert.doesNotMatch(src, /tabs\.query\(/)
  assert.doesNotMatch(src, /tabs\.sendMessage\(/)
  assert.match(src, /runtime\.sendMessage\(/)
})

test('geminiService uses Set for activePromises and closes ImageBitmap', () => {
  const src = read('src/utils/geminiService.ts')
  assert.match(src, /activePromises\s*=\s*new Set<Promise<void>>\(\)/)
  assert.match(src, /bitmap\.close\(\)/)
  assert.doesNotMatch(src, /processingQueue:\s*Promise<void>\[\]/)
})

test('favoriteReferences.recordFavoriteUse resolves source references and increments usage count', () => {
  const fav = loadTranspiledModule('src/utils/favoriteReferences.ts')
  const groups = [
    {
      id: 'favorites',
      name: 'Favorites',
      icon: '⭐',
      order: 0,
      emojis: [
        {
          id: 'fav-1',
          sourceGroupId: 'g1',
          sourceEmojiId: 'e1',
          usageCount: 2,
          lastUsed: 100
        }
      ]
    },
    {
      id: 'g1',
      name: 'Group 1',
      icon: '',
      order: 1,
      emojis: [
        {
          id: 'e1',
          name: 'wave',
          url: 'https://example.com/wave.png',
          groupId: 'g1'
        }
      ]
    }
  ]

  const updated = fav.recordFavoriteUse(groups[0], groups[1].emojis[0], groups, 999)
  assert.equal(updated.emojis.length, 1)
  assert.equal(updated.emojis[0].sourceGroupId, 'g1')
  assert.equal(updated.emojis[0].sourceEmojiId, 'e1')
  assert.equal(updated.emojis[0].usageCount, 3)
  assert.equal(updated.emojis[0].lastUsed, 999)
})

test('Agent.vue memoizes renderMarkdown and lazy-loads katex and its CSS', () => {
  const src = read('src/sidebar/Agent.vue')
  assert.doesNotMatch(src, /^import\s+katex\s+from\s+['"]katex['"]/m)
  assert.doesNotMatch(src, /@import\s+['"]katex\/dist\/katex\.min\.css['"]/)
  assert.match(src, /markdownRenderCache/)
  assert.match(src, /import\(['"]katex['"]\)/)
  assert.match(src, /import\(['"]katex\/dist\/katex\.min\.css['"]\)/)
})

test('bootstrap main.css excludes Ant Design overrides and Discourse emojis bypass barrel import', () => {
  const mainCss = read('src/styles/main.css')
  assert.doesNotMatch(mainCss, /antdOverrides\.css/)

  const optionsCss = read('src/styles/options.css')
  assert.match(optionsCss, /antdOverrides\.css/)

  const linuxDoEmojis = read('src/options/components/discourse/linux.do/emojis.ts')
  assert.match(linuxDoEmojis, /from\s+['"]\.\.\/bbcode\/emojiShortcode['"]/)
})
