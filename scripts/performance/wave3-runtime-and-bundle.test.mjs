import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')

const read = relativePath => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')

test('Sidebar.vue keeps Ant Design out of initial emoji view', () => {
  const sidebarSrc = read('src/sidebar/Sidebar.vue')
  assert.doesNotMatch(sidebarSrc, /<a-config-provider\b/)
  assert.doesNotMatch(sidebarSrc, /<a-select\b/)
  assert.doesNotMatch(sidebarSrc, /<a-input\b/)
  assert.match(sidebarSrc, /searchableEntries/)
})

test('emojiStore and useStorageSync batch dirty keys and coalesce external changes', () => {
  const storeSrc = read('src/stores/emojiCoreStore.ts')
  assert.match(storeSrc, /dirtyGroupIds\s*=\s*new Set/)
  assert.doesNotMatch(storeSrc, /\.\.\.groups\.value\.map\(group => storage\.setEmojiGroup/)
  assert.doesNotMatch(storeSrc, /storage\.checkStorageHealth\(\)/)

  const syncSrc = read('src/stores/core/useStorageSync.ts')
  assert.match(syncSrc, /pendingExternalChanges/)
  assert.match(syncSrc, /applyGroupIndexChange/)

  const favSrc = read('src/stores/favoritesStore.ts')
  assert.match(favSrc, /storage\.storageBatchSet\(batchItems\)/)

  const crudSrc = read('src/stores/emojiCrudStore.ts')
  assert.match(
    crudSrc,
    /groupUpdates\.get\(duplicate\.groupId\)\s*\|\|\s*groups\.value\[groupIndex\]/
  )
})

test('CachedImage and Options EmojiGrid gate offscreen cache loads and avoid per-card Popconfirm overhead', () => {
  const cachedImgSrc = read('src/components/CachedImage.vue')
  assert.match(cachedImgSrc, /sharedVisibilityObserver/)
  assert.match(cachedImgSrc, /MAX_CONCURRENT_CACHE_LOADS/)

  const gridSrc = read('src/options/components/EmojiGrid.vue')
  assert.doesNotMatch(gridSrc, /handleEmojiRef/)

  const cardSrc = read('src/options/components/EmojiCard.tsx')
  assert.match(cardSrc, /confirmMounted/)
})

test('Discourse suggestion pickers use delegated events and bounded input slicing', () => {
  const colorSrc = read('src/content/discourse/color-suggestions.ts')
  assert.match(colorSrc, /bindDelegatedMenuEvents/)
  assert.match(colorSrc, /Math\.max\(0,\s*pos\s*-\s*12\)/)
  assert.match(colorSrc, /let isBoxVisible = false/)

  const calloutSrc = read('src/content/discourse/callout-suggestions.ts')
  assert.match(calloutSrc, /let isBoxVisible = false/)
  assert.match(calloutSrc, /linePrefix\.includes\('>'\)/)
  assert.doesNotMatch(calloutSrc, /querySelectorAll\(['"]\.suggestion-item-en['"]\)\.forEach/)
})
