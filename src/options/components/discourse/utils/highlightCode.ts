import type { HLJSApi, LanguageFn } from 'highlight.js'

let corePromise: Promise<HLJSApi> | null = null
const loadedLanguages = new Map<string, Promise<void>>()

const LANGUAGE_LOADERS: Record<string, () => Promise<{ default: LanguageFn }>> = {
  awk: () => import('highlight.js/lib/languages/awk'),
  bash: () => import('highlight.js/lib/languages/bash'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  css: () => import('highlight.js/lib/languages/css'),
  diff: () => import('highlight.js/lib/languages/diff'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  go: () => import('highlight.js/lib/languages/go'),
  graphql: () => import('highlight.js/lib/languages/graphql'),
  http: () => import('highlight.js/lib/languages/http'),
  ini: () => import('highlight.js/lib/languages/ini'),
  java: () => import('highlight.js/lib/languages/java'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  lua: () => import('highlight.js/lib/languages/lua'),
  makefile: () => import('highlight.js/lib/languages/makefile'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  nginx: () => import('highlight.js/lib/languages/nginx'),
  nix: () => import('highlight.js/lib/languages/nix'),
  php: () => import('highlight.js/lib/languages/php'),
  plaintext: () => import('highlight.js/lib/languages/plaintext'),
  powershell: () => import('highlight.js/lib/languages/powershell'),
  properties: () => import('highlight.js/lib/languages/properties'),
  protobuf: () => import('highlight.js/lib/languages/protobuf'),
  python: () => import('highlight.js/lib/languages/python'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  rust: () => import('highlight.js/lib/languages/rust'),
  scss: () => import('highlight.js/lib/languages/scss'),
  shell: () => import('highlight.js/lib/languages/shell'),
  sql: () => import('highlight.js/lib/languages/sql'),
  swift: () => import('highlight.js/lib/languages/swift'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  vim: () => import('highlight.js/lib/languages/vim'),
  xml: () => import('highlight.js/lib/languages/xml'),
  yaml: () => import('highlight.js/lib/languages/yaml')
}

const LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  sh: 'bash',
  zsh: 'bash',
  console: 'shell',
  yml: 'yaml',
  toml: 'ini',
  html: 'xml',
  htm: 'xml',
  xhtml: 'xml',
  svg: 'xml',
  rss: 'xml',
  atom: 'xml',
  md: 'markdown',
  mkdown: 'markdown',
  mkd: 'markdown',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  h: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  'c#': 'csharp',
  dotnet: 'csharp',
  rb: 'ruby',
  rs: 'rust',
  kt: 'kotlin',
  kts: 'kotlin',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  docker: 'dockerfile',
  conf: 'nginx',
  proto: 'protobuf',
  gql: 'graphql',
  mk: 'makefile',
  mak: 'makefile',
  make: 'makefile',
  txt: 'plaintext',
  text: 'plaintext',
  patch: 'diff'
}

const AUTO_DETECT_LANGUAGES = [
  'javascript',
  'typescript',
  'python',
  'bash',
  'json',
  'xml',
  'css',
  'sql',
  'yaml'
]

function resolveLanguage(raw: string): string | null {
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return null
  const canonical = LANGUAGE_ALIASES[normalized] ?? normalized
  return canonical in LANGUAGE_LOADERS ? canonical : null
}

function extractRequestedLanguage(el: HTMLElement): {
  raw: string | null
  canonical: string | null
} {
  for (const cls of el.classList) {
    if (cls.startsWith('lang-')) {
      const raw = cls.slice('lang-'.length)
      return { raw, canonical: resolveLanguage(raw) }
    }
    if (cls.startsWith('language-')) {
      const raw = cls.slice('language-'.length)
      return { raw, canonical: resolveLanguage(raw) }
    }
  }
  return { raw: null, canonical: null }
}

function getCoreHighlighter(): Promise<HLJSApi> {
  if (!corePromise) {
    corePromise = import('highlight.js/lib/core')
      .then(mod => mod.default)
      .catch(error => {
        corePromise = null
        throw error
      })
  }
  return corePromise
}

function ensureLanguageLoaded(hljs: HLJSApi, name: string): Promise<void> {
  if (hljs.getLanguage(name)) return Promise.resolve()
  const existing = loadedLanguages.get(name)
  if (existing) return existing

  const loader = LANGUAGE_LOADERS[name]
  if (!loader) return Promise.resolve()

  const promise = loader()
    .then(mod => {
      if (!hljs.getLanguage(name)) {
        hljs.registerLanguage(name, mod.default)
      }
    })
    .catch(() => {
      loadedLanguages.delete(name)
    })

  loadedLanguages.set(name, promise)
  return promise
}

export async function highlightCodeBlocks(container: HTMLElement | null): Promise<void> {
  if (!container) return
  const blocks = Array.from(container.querySelectorAll<HTMLElement>('pre code')).filter(
    el => !el.dataset.highlighted
  )
  if (blocks.length === 0) return

  const neededLanguages = new Set<string>()
  const blockLangs = blocks.map(el => {
    const info = extractRequestedLanguage(el)
    if (info.canonical) {
      neededLanguages.add(info.canonical)
    } else {
      for (const fallback of AUTO_DETECT_LANGUAGES) neededLanguages.add(fallback)
    }
    return info
  })

  const hljs = await getCoreHighlighter()
  await Promise.allSettled([...neededLanguages].map(name => ensureLanguageLoaded(hljs, name)))

  for (let i = 0; i < blocks.length; i++) {
    const el = blocks[i]
    if (!el.isConnected || el.dataset.highlighted) continue
    try {
      const { canonical } = blockLangs[i]
      if (canonical && hljs.getLanguage(canonical)) {
        el.innerHTML = hljs.highlight(el.textContent || '', { language: canonical }).value
        el.classList.add('hljs')
        el.dataset.highlighted = 'true'
        continue
      }
      hljs.highlightElement(el)
      el.dataset.highlighted = 'true'
    } catch {
      // ignore per-block highlight failures
    }
  }
}
