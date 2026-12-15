import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '../..')

function loadTranspiledModule(relativePath) {
  const source = fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')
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
      throw new Error(`Unexpected eager require during fast path: ${specifier}`)
    },
    mod,
    mod.exports
  )
  return mod.exports
}

test('agentWorkflowBootstrap answers idle recording checks without loading heavy workflow modules', async () => {
  const prevChrome = globalThis.chrome
  globalThis.chrome = {
    storage: {
      session: {
        get: async () => ({})
      },
      local: {
        get: async () => ({})
      }
    }
  }

  try {
    const bootstrap = loadTranspiledModule('src/background/handlers/agentWorkflowBootstrap.ts')

    const readyResp = await new Promise(resolve => {
      void bootstrap.handleAgentWorkflowRequest(
        { type: 'AGENT_RECORDING_CONTENT_READY' },
        { tab: { id: 12 } },
        resolve
      )
    })
    assert.deepEqual(readyResp, {
      success: true,
      data: { active: false, session: null }
    })

    const statusResp = await new Promise(resolve => {
      void bootstrap.handleAgentWorkflowRequest({ type: 'AGENT_RECORDING_STATUS' }, {}, resolve)
    })
    assert.deepEqual(statusResp, {
      success: true,
      data: null
    })
  } finally {
    globalThis.chrome = prevChrome
  }
})

test('runtime hot-path observers avoid broad style/class polling and unstoppable rAF loops', () => {
  const bootstrapSrc = fs.readFileSync(
    path.join(repoRoot, 'src/background/handlers/agentWorkflowBootstrap.ts'),
    'utf8'
  )
  assert.doesNotMatch(
    bootstrapSrc,
    /^import\s+(?!type\b).*['"].*(?:executeActions|browserWorkflows|permissionPolicy|folderAccess|agentWorkflows)['"]/m
  )

  const carouselSrc = fs.readFileSync(
    path.join(repoRoot, 'src/content/x/image/carousel.ts'),
    'utf8'
  )
  assert.doesNotMatch(carouselSrc, /attributeFilter:\s*\[[^\]]*'class'/)

  const videoCopySrc = fs.readFileSync(
    path.join(repoRoot, 'src/content/x/video/videoCopy.ts'),
    'utf8'
  )
  assert.doesNotMatch(videoCopySrc, /attributeFilter:\s*\[[^\]]*'(?:style|class)'/)
  assert.match(videoCopySrc, /clearTimeout\(scanTimer\)/)

  const seekingSrc = fs.readFileSync(
    path.join(repoRoot, 'src/content/discourse/seeking/index.ts'),
    'utf8'
  )
  assert.match(seekingSrc, /requestSettingsBatch\(/)
  assert.match(seekingSrc, /stopVisualLoops\(\)/)

  const xhsSrc = fs.readFileSync(path.join(repoRoot, 'src/content/xhs/init.ts'), 'utf8')
  assert.match(xhsSrc, /attributeFilter:\s*\['src'\]/)
})
