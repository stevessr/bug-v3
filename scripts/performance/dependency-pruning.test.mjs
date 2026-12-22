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
      throw new Error(`Unexpected require: ${specifier}`)
    },
    mod,
    mod.exports
  )
  return mod.exports
}

test('zero-dependency nanoid generates unique URL-safe IDs of requested length', () => {
  const { nanoid } = loadTranspiledModule('src/utils/nanoid.ts')
  const seen = new Set()
  for (let i = 0; i < 50; i++) {
    const id = nanoid()
    assert.equal(id.length, 21)
    assert.match(id, /^[A-Za-z0-9_-]+$/)
    seen.add(id)
  }
  assert.equal(seen.size, 50)
  assert.equal(nanoid(16).length, 16)
})

test('agentPayload validates payloads accurately without zod', () => {
  const { nanoid } = loadTranspiledModule('src/utils/nanoid.ts')
  const payloadMod = loadTranspiledModule('src/agent/agentPayload.ts', {
    '../utils/nanoid': { nanoid }
  })

  const valid = payloadMod.responseSchema.safeParse({
    message: 'ok',
    parallelActions: true,
    thoughts: 'single thought',
    steps: ['a', 'b'],
    memory: { set: { foo: 'bar' }, remove: ['baz'] },
    subagents: [{ id: 's1', name: 'Helper', prompt: 'do work' }],
    actions: [
      {
        type: 'click',
        selector: '#btn',
        tabId: 0,
        behavior: 'smooth',
        format: 'png',
        color: 'blue'
      }
    ]
  })
  assert.equal(valid.success, true)
  assert.deepEqual(valid.data.thoughts, ['single thought'])
  assert.equal(valid.data.actions.length, 1)

  // Invalid enum, negative tabId, non-string subagent prompt must fail validation
  assert.equal(
    payloadMod.responseSchema.safeParse({ actions: [{ type: 'not-a-real-action' }] }).success,
    false
  )
  assert.equal(
    payloadMod.responseSchema.safeParse({ actions: [{ type: 'click', tabId: -1 }] }).success,
    false
  )
  assert.equal(
    payloadMod.responseSchema.safeParse({ actions: [{ type: 'click', color: 'magenta' }] }).success,
    false
  )
  assert.equal(
    payloadMod.responseSchema.safeParse({ subagents: [{ name: 'Missing prompt' }] }).success,
    false
  )
  assert.equal(
    payloadMod.responseSchema.safeParse({ memory: { set: { bad: 123 } } }).success,
    false
  )
})

test('htmlAst.stringifyHtmlTree serializes void tags, className, aria/data attrs, escaping, and comments', () => {
  const { stringifyHtmlTree } = loadTranspiledModule(
    'src/options/components/discourse/parser/htmlAst.ts'
  )

  const html = stringifyHtmlTree({
    type: 'root',
    children: [
      { type: 'comment', value: 'hi' },
      {
        type: 'element',
        tagName: 'div',
        properties: { className: ['a', 'b'], dataTopic: '42', ariaExpanded: 'false', hidden: true },
        children: [
          { type: 'text', value: '1 < 2 & 3 > 2' },
          {
            type: 'element',
            tagName: 'img',
            properties: { src: 'https://example.com/a?x=1&y=2', alt: 'q"uote' },
            children: []
          }
        ]
      }
    ]
  })

  assert.equal(
    html,
    '<!--hi--><div class="a b" data-topic="42" aria-expanded="false" hidden>1 &lt; 2 &amp; 3 &gt; 2<img src="https://example.com/a?x=1&amp;y=2" alt="q&quot;uote"></div>'
  )
})

test('package.json removes all 14 pruned dependencies and keeps ws in devDependencies', () => {
  const pkg = JSON.parse(read('package.json'))
  const removed = [
    'unified',
    'rehype-parse',
    'rehype-stringify',
    'zod',
    'dexie',
    'typeit',
    'dayjs',
    'nanoid',
    '@types/hast',
    '@types/ws',
    'playwright',
    'less',
    'lightningcss',
    'postcss'
  ]
  for (const name of removed) {
    assert.equal(name in (pkg.dependencies || {}), false, `${name} still in dependencies`)
    assert.equal(name in (pkg.devDependencies || {}), false, `${name} still in devDependencies`)
  }
  assert.equal('ws' in (pkg.dependencies || {}), false, 'ws should not stay in dependencies')
  assert.equal('ws' in (pkg.devDependencies || {}), true, 'ws should be in devDependencies')
})
