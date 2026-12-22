import { fileURLToPath, URL } from 'url'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import Components from 'unplugin-vue-components/vite'
import AutoImport from 'unplugin-auto-import/vite'
import { AntDesignVueResolver } from 'unplugin-vue-components/resolvers'

type AntdImportTransformRule = {
  importKind: 'default' | 'named'
  path: string
  namedImport?: string
  includeStyle?: boolean
}

const ANTD_IMPORT_TRANSFORM_MAP: Record<string, AntdImportTransformRule> = {
  Badge: { importKind: 'default', path: 'badge' },
  Button: { importKind: 'default', path: 'button' },
  Checkbox: { importKind: 'default', path: 'checkbox' },
  ConfigProvider: { importKind: 'default', path: 'config-provider' },
  Dropdown: { importKind: 'default', path: 'dropdown' },
  Empty: { importKind: 'default', path: 'empty' },
  Image: { importKind: 'default', path: 'image' },
  Input: { importKind: 'default', path: 'input' },
  InputNumber: { importKind: 'default', path: 'input-number' },
  Menu: { importKind: 'default', path: 'menu' },
  MenuItem: { importKind: 'named', path: 'menu', namedImport: 'MenuItem' },
  Modal: { importKind: 'default', path: 'modal' },
  Popconfirm: { importKind: 'default', path: 'popconfirm' },
  Progress: { importKind: 'default', path: 'progress' },
  Radio: { importKind: 'default', path: 'radio' },
  Select: { importKind: 'default', path: 'select' },
  Spin: { importKind: 'default', path: 'spin' },
  Switch: { importKind: 'default', path: 'switch' },
  Tooltip: { importKind: 'default', path: 'tooltip' },
  TreeSelect: { importKind: 'default', path: 'tree-select' },
  message: { importKind: 'default', path: 'message' }
}

const ANTD_NAMED_IMPORT_RE = /import\s*\{([^}]*)\}\s*from\s*['"]ant-design-vue['"]\s*;?/g
const ANTD_IMPORT_SOURCE_RE = /from\s*['"]ant-design-vue['"]/
const NAMED_IMPORT_PREFIX_RE = /import\s*\{/
const SUPPORTED_TRANSFORM_FILE_RE = /\.(vue|[cm]?[jt]sx?)(\?.*)?$/
const KATEX_FALLBACK_FONT_RE = /^assets\/KaTeX_.*\.(woff|ttf)$/

type ParsedNamedImport = {
  imported: string
  local: string
  raw: string
}

function parseNamedImports(rawImports: string): ParsedNamedImport[] {
  return rawImports
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .map(item => {
      const match = item.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/)
      if (!match) {
        return null
      }

      const [, imported, local] = match
      return {
        imported,
        local: local ?? imported,
        raw: item
      }
    })
    .filter((item): item is ParsedNamedImport => item !== null)
}

function createAntDesignVueOnDemandPlugin(): Plugin {
  return {
    name: 'ant-design-vue-on-demand-import',
    enforce: 'pre',
    transform: {
      filter: {
        id: SUPPORTED_TRANSFORM_FILE_RE,
        code: 'ant-design-vue'
      },
      handler(code, id) {
        if (!SUPPORTED_TRANSFORM_FILE_RE.test(id) || id.includes('/node_modules/')) {
          return null
        }

        if (!code.includes('ant-design-vue')) {
          return null
        }

        if (!ANTD_IMPORT_SOURCE_RE.test(code) || !NAMED_IMPORT_PREFIX_RE.test(code)) {
          return null
        }

        let hasChanged = false

        const transformed = code.replace(ANTD_NAMED_IMPORT_RE, (_fullMatch, importBlock) => {
          const parsedImports = parseNamedImports(importBlock)
          if (parsedImports.length === 0) {
            return _fullMatch
          }

          const transformedImports: string[] = []
          const styleImports = new Set<string>()
          const fallbackImports: string[] = []

          for (const specifier of parsedImports) {
            const rule = ANTD_IMPORT_TRANSFORM_MAP[specifier.imported]
            if (!rule) {
              fallbackImports.push(specifier.raw)
              continue
            }

            const modulePath = `ant-design-vue/es/${rule.path}`

            if (rule.importKind === 'default') {
              transformedImports.push(`import ${specifier.local} from '${modulePath}';`)
            } else {
              const namedImport = rule.namedImport ?? specifier.imported
              transformedImports.push(
                specifier.local === namedImport
                  ? `import { ${namedImport} } from '${modulePath}';`
                  : `import { ${namedImport} as ${specifier.local} } from '${modulePath}';`
              )
            }

            if (rule.includeStyle !== false) {
              styleImports.add(`import 'ant-design-vue/es/${rule.path}/style';`)
            }
          }

          if (fallbackImports.length > 0) {
            transformedImports.push(
              `import { ${fallbackImports.join(', ')} } from 'ant-design-vue';`
            )
          }

          if (transformedImports.length === 0) {
            return _fullMatch
          }

          hasChanged = true

          return `${transformedImports.join('\n')}\n${Array.from(styleImports).join('\n')}`
        })

        if (!hasChanged) {
          return null
        }

        return {
          code: transformed,
          map: null
        }
      }
    }
  }
}

function createPruneKatexFallbackFontsPlugin(): Plugin {
  const KATEX_CSS_ID_RE = /katex(?:\.min)?\.css(?:\?.*)?$/
  const KATEX_FALLBACK_URL_RE =
    /,url\((?:['"])?fonts\/KaTeX_[^)]+\.(?:woff|ttf)(?:['"])?\)\s*format\(["'](?:woff|truetype)["']\)/g

  return {
    name: 'prune-katex-fallback-fonts',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!KATEX_CSS_ID_RE.test(id)) return null
      const next = code.replace(KATEX_FALLBACK_URL_RE, '')
      return next === code ? null : { code: next, map: null }
    },
    generateBundle(_, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (KATEX_FALLBACK_FONT_RE.test(fileName)) {
          delete bundle[fileName]
        }
      }
    }
  }
}

function collectUsedFontAwesomeIcons(rootDir: string): Set<string> {
  const icons = new Set<string>()
  const targets = [
    path.join(rootDir, 'src/options/components/discourse'),
    path.join(rootDir, 'src/options/components/DiscourseBrowser.vue')
  ]
  const faTagRe = /<FaIcon\b[^>]*\bname=["']([a-z0-9-]+)["']/gs
  const iconPropRe = /\bicon:\s*['"]([a-z0-9-]+)['"]/g

  const scanFile = (filePath: string) => {
    const content = fs.readFileSync(filePath, 'utf8')
    if (!content.includes('FaIcon') && !content.includes('icon:')) return
    for (const match of content.matchAll(faTagRe)) icons.add(match[1])
    for (const match of content.matchAll(iconPropRe)) icons.add(match[1])
  }

  const walk = (target: string) => {
    if (!fs.existsSync(target)) return
    const stat = fs.statSync(target)
    if (stat.isFile()) {
      scanFile(target)
      return
    }
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      const fullPath = path.join(target, entry.name)
      if (entry.isDirectory()) walk(fullPath)
      else if (/\.(?:ts|tsx|vue)$/.test(entry.name)) scanFile(fullPath)
    }
  }

  for (const target of targets) walk(target)
  return icons
}

function createPruneFontAwesomeCssPlugin(): Plugin {
  const FA_CSS_ID_RE =
    /node_modules[\\/].*@fortawesome[\\/]fontawesome-free[\\/]css[\\/]fontawesome(?:\.min)?\.css(?:\?.*)?$/
  const FA_GLYPH_RULE_RE = /(\.fa-[a-z0-9-]+(?:,\.fa-[a-z0-9-]+)*\{--fa:"[^"]+"\})/g
  const FA_NAME_RE = /\.fa-([a-z0-9-]+)/g
  const FA_SPIN_KEYFRAMES_RE = /@keyframes fa-spin\{[^}]*\{[^}]*\}[^}]*\{[^}]*\}\}/
  let cachedIcons: Set<string> | null = null

  return {
    name: 'prune-fontawesome-css',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!FA_CSS_ID_RE.test(id)) return null
      if (!cachedIcons) {
        const rootDir = fileURLToPath(new URL('.', import.meta.url))
        cachedIcons = collectUsedFontAwesomeIcons(rootDir)
      }
      // Fail open if icon scan looks incomplete.
      if (cachedIcons.size < 15) return null

      const fa1xIdx = code.indexOf('.fa-1x{')
      const fa0Idx = code.indexOf('.fa-0{')
      if (fa1xIdx === -1 || fa0Idx === -1 || fa0Idx <= fa1xIdx) return null

      const header = code.slice(0, fa1xIdx)
      const middle = code.slice(fa1xIdx, fa0Idx)
      const spinMatch = middle.match(FA_SPIN_KEYFRAMES_RE)
      const glyphSection = code.slice(fa0Idx)
      const keptGlyphs: string[] = []

      for (const match of glyphSection.matchAll(FA_GLYPH_RULE_RE)) {
        const rule = match[1]
        const selectorPart = rule.slice(0, rule.indexOf('{'))
        let needed = false
        for (const nameMatch of selectorPart.matchAll(FA_NAME_RE)) {
          if (cachedIcons.has(nameMatch[1])) {
            needed = true
            break
          }
        }
        if (needed) keptGlyphs.push(rule)
      }

      if (keptGlyphs.length === 0) return null
      return {
        code: `${header}${spinMatch ? spinMatch[0] : ''}${keptGlyphs.join('')}`,
        map: null
      }
    }
  }
}

function readRecentGitHistory() {
  try {
    const cwd = fileURLToPath(new URL('.', import.meta.url))
    return execFileSync(
      'git',
      ['log', '-n', '12', '--date=short', '--pretty=format:%h%x1f%cs%x1f%s'],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
      .split('\n')
      .map(line => {
        const [hash, date, subject] = line.split('\u001f')
        return hash && date && subject ? { hash, date, subject } : null
      })
      .filter((entry): entry is { hash: string; date: string; subject: string } => entry !== null)
  } catch {
    return []
  }
}

// 将 @jsquash/avif 的多线程编码器入口（avif_enc_mt.js）重定向到单线程编码器（avif_enc.js），
// 并把 worker 入口 stub 为空模块。原始 avif_enc_mt.js 包含
// `new Worker(new URL('./avif_enc_mt.worker.mjs', import.meta.url))` 与
// `new URL('avif_enc_mt.wasm', import.meta.url)`，Vite 一旦扫描这两条引用就会把额外的
// 3.4MB 多线程 WASM、对应 worker 以及 hash 副本拷贝进 dist。
//
// 注意：不能把 avif_enc_mt.js stub 成抛错函数。即使扩展 manifest 未启用 cross-origin
// isolation，Chrome 扩展页或特定浏览器环境仍可能通过 wasm-feature-detect 的 threads()
// 检测（例如支持 SharedArrayBuffer 的上下文），从而进入 `import('./codec/enc/avif_enc_mt.js')`
// 分支。直接将该分支解析回单线程的 avif_enc.js，可确保所有环境都能正常编码 AVIF。
function createAvifMtStubPlugin(): Plugin {
  const VIRTUAL_WORKER_ID = '\0virtual:avif-enc-mt-worker-stub'
  // 既要匹配 jsquash 内部的相对 import `./codec/enc/avif_enc_mt.js`，
  // 也要匹配 Vite 已解析过的绝对/规范化路径。
  const AVIF_MT_MAIN_RE = /(?:^|[\\/])avif_enc_mt\.m?js(?:\?.*)?$/
  const AVIF_MT_WORKER_RE = /(?:^|[\\/])avif_enc_mt\.worker\.m?js(?:\?.*)?$/
  return {
    name: 'avif-enc-mt-stub',
    enforce: 'pre',
    resolveId(source, importer, options) {
      // 廉价前置过滤：源字符串不含 `avif_enc_mt` 时立刻同步返回 null。
      // resolveId 会对每个模块触发，避免对几千个无关 id 分配 Promise 或跑正则。
      if (!source.includes('avif_enc_mt')) return null
      if (AVIF_MT_MAIN_RE.test(source)) {
        const singleThreadSource = source.replace(/avif_enc_mt(\.m?js(?:\?.*)?)$/, 'avif_enc$1')
        return this.resolve(singleThreadSource, importer, {
          ...options,
          skipSelf: true
        }).then(
          resolved =>
            resolved ||
            this.resolve('@jsquash/avif/codec/enc/avif_enc.js', importer, {
              ...options,
              skipSelf: true
            })
        )
      }
      if (AVIF_MT_WORKER_RE.test(source)) {
        return VIRTUAL_WORKER_ID
      }
      return null
    },
    load(id) {
      if (id === VIRTUAL_WORKER_ID) {
        return '// jsquash AVIF multi-thread worker is stubbed; single-thread avif_enc.js is used.'
      }
      return null
    }
  }
}

// Guard Vite's preload helper against Service Worker / non-DOM contexts where
// `document` and `window` are undefined (e.g. background.js dynamic imports).
function createServiceWorkerSafePreloadPlugin(): Plugin {
  return {
    name: 'service-worker-safe-preload',
    apply: 'build',
    transform(code, id) {
      if (id !== '\0vite/preload-helper.js') return null
      let next = code
      if (next.includes('deps && deps.length > 0')) {
        next = next.replace(
          'deps && deps.length > 0',
          "typeof document !== 'undefined' && deps && deps.length > 0"
        )
      }
      if (next.includes('window.dispatchEvent(e);')) {
        next = next.replace(
          'window.dispatchEvent(e);',
          "if (typeof window !== 'undefined') window.dispatchEvent(e);"
        )
      }
      return next === code ? null : { code: next, map: null }
    }
  }
}

export default defineConfig(({ mode }) => {
  // 根据构建模式设置编译期标志
  const isDev = mode === 'development'
  const isProd = mode === 'production'
  const isFastBuild = process.env.BUILD_FAST === 'true'
  const shouldMinify = !isFastBuild && process.env.BUILD_MINIFIED !== 'false'
  const cssMinifier = shouldMinify
    ? true // Vite 8 default: lightningcss
    : false
  const enableForumBrowser = process.env.ENABLE_FORUM_BROWSER !== 'false'
  const enableLocalMcpBridge = process.env.ENABLE_LOCAL_MCP_BRIDGE !== 'false'
  // 生产环境强制禁用日志，开发环境默认启用（除非明确禁用）
  const enableLogging = isDev && process.env.ENABLE_LOGGING !== 'false'

  const buildInputs: Record<string, string> = {
    index: fileURLToPath(new URL('index.html', import.meta.url)),
    // Hidden iframe page used by the injected uploader to convert videos (FFmpeg WASM)
    'video-convert': fileURLToPath(new URL('video-convert.html', import.meta.url)),
    content: fileURLToPath(new URL('src/content/content.ts', import.meta.url)),
    background: fileURLToPath(new URL('src/background/background.ts', import.meta.url)),
    // linux.do 主世界过盾脚本：必须以经典脚本注入页面主世界（world: 'MAIN'），
    // 只有主世界能拦截页面自身的 fetch/XHR 读取 cf-mitigated 响应头
    'cloudflare-wall-main': fileURLToPath(
      new URL('src/content/cloudflare-wall-main.ts', import.meta.url)
    )
  }
  const resolveAliases: Array<{ find: string | RegExp; replacement: string }> = [
    {
      find: '@',
      replacement: fileURLToPath(new URL('./src', import.meta.url))
    },
    {
      // Telegram TGS uses basic vector/canvas features only. The light canvas
      // player omits Lottie's expression engine (and its runtime eval).
      find: 'lottie-web',
      replacement: fileURLToPath(
        new URL('./node_modules/lottie-web/build/player/lottie_light_canvas.js', import.meta.url)
      )
    }
  ]

  if (enableForumBrowser) {
    buildInputs.discourse = fileURLToPath(new URL('discourse.html', import.meta.url))
  } else {
    const noForumBrowserPage = fileURLToPath(
      new URL('./src/options/pages/NoForumBrowserPage.vue', import.meta.url)
    )
    const noForumBrowserComponent = fileURLToPath(
      new URL('./src/options/components/NoForumBrowser.vue', import.meta.url)
    )
    resolveAliases.push(
      {
        find: '../pages/DiscourseBrowserPage.vue',
        replacement: noForumBrowserPage
      },
      {
        find: '../components/DiscourseBrowser.vue',
        replacement: noForumBrowserComponent
      },
      {
        find: './options/components/DiscourseBrowser.vue',
        replacement: noForumBrowserComponent
      }
    )
  }

  if (!enableLocalMcpBridge) {
    const disabledMcpBridge = fileURLToPath(
      new URL('./src/background/handlers/mcpBridge.disabled.ts', import.meta.url)
    )
    resolveAliases.push({
      find: /^(?:\.\.\/handlers|\.\/)mcpBridge(?:\.ts)?$/,
      replacement: disabledMcpBridge
    })
  }

  return {
    // Use relative asset URLs so content-script dynamic imports resolve against
    // the extension bundle URL instead of the current page origin.
    base: './',
    css: {
      postcss: './postcss.config.js'
    },
    // resolve alias so imports using @/xxx map to src/xxx
    resolve: {
      alias: resolveAliases
    },
    define: {
      // 编译期标志定义
      __ENABLE_LOGGING__: enableLogging,
      __ENABLE_FORUM_BROWSER__: enableForumBrowser,
      __ENABLE_LOCAL_MCP_BRIDGE__: enableLocalMcpBridge,
      __APP_GIT_HISTORY__: JSON.stringify(readRecentGitHistory())
    },
    plugins: [
      createAntDesignVueOnDemandPlugin(),
      createPruneKatexFallbackFontsPlugin(),
      createPruneFontAwesomeCssPlugin(),
      createAvifMtStubPlugin(),
      createServiceWorkerSafePreloadPlugin(),
      vue({
        // 优化：启用 Vue 的响应式转换优化
        script: {
          defineModel: true,
          propsDestructure: true
        }
      }),
      vueJsx(),
      AutoImport({
        imports: [
          'vue',
          'vue-router',
          'pinia',
          {
            from: 'ant-design-vue',
            imports: ['message']
          },
          {
            from: './src/stores/index',
            imports: [
              'useGroupStore',
              'useEmojiCrudStore',
              'useFavoritesStore',
              'useCssStore',
              'useEmojiStore',
              'useSyncStore',
              'useTagStore'
            ]
          }
        ],
        resolvers: [
          // Auto import icons from @ant-design/icons-vue
          name => {
            if (name.match(/^[A-Z][a-z]+([A-Z][a-z]+)*(Outlined|Filled|TwoTone)$/)) {
              return {
                name,
                from: '@ant-design/icons-vue'
              }
            }
          }
        ],
        dts: isFastBuild ? false : 'src/auto-imports.d.ts',
        dirs: ['src/composables', 'src/utils'],
        vueTemplate: true
      }),
      Components({
        dts: isFastBuild ? false : 'src/components.d.ts',
        resolvers: [
          AntDesignVueResolver({
            importStyle: 'css-in-js',
            resolveIcons: true
          })
        ]
      })
    ],
    // 优化：预构建依赖
    optimizeDeps: {
      include: ['vue', 'pinia', 'ant-design-vue', '@ant-design/icons-vue']
    },
    worker: {
      format: 'es',
      plugins: () => [createAvifMtStubPlugin()],
      rolldownOptions: {
        output: {
          assetFileNames: 'assets/[name].[ext]'
        }
      }
    },
    build: {
      // Chrome/Edge already support modulepreload. Avoid installing Vite's
      // document-wide polyfill (and its MutationObserver) in every surface.
      modulePreload: {
        polyfill: false
      },
      sourcemap: !isFastBuild && process.env.BUILD_SOURCEMAP === 'true',
      manifest: !isFastBuild && process.env.BUILD_MANIFEST === 'true',
      minify: shouldMinify ? 'oxc' : false,
      reportCompressedSize: false, // Skip gzip/brotli size calculation for faster builds
      chunkSizeWarningLimit: 1000, // Increase limit to 1000 kB since this is a feature-rich extension
      // 优化：目标现代浏览器
      target: 'esnext',
      // 优化：启用 CSS 代码分割
      cssCodeSplit: !isFastBuild,
      cssMinify: shouldMinify ? cssMinifier : false,
      emptyOutDir: !isFastBuild || !enableForumBrowser,
      rolldownOptions: {
        input: buildInputs,
        output: {
          entryFileNames: 'js/[name].js',
          chunkFileNames: 'js/[name].js',
          assetFileNames: 'assets/[name].[ext]',
          format: 'es',
          minify: shouldMinify
            ? isProd
              ? {
                  compress: {
                    dropConsole: true,
                    dropDebugger: true
                  },
                  mangle: true
                }
              : true
            : 'dce-only',
          comments: shouldMinify ? false : undefined,
          ...(isFastBuild
            ? {}
            : {
                codeSplitting: {
                  groups: [
                    {
                      // Keep Vite's dynamic-import preload helper out of large
                      // vendor chunks. Otherwise a tiny lazy import can make
                      // the 1+ MB AI bundle eager on popup/content startup.
                      name: 'vite-runtime',
                      test: /vite\/(?:preload-helper|modulepreload-polyfill)/,
                      priority: 100
                    },
                    {
                      name: 'vendor-core',
                      test: /[\\/]node_modules[\\/](?:vue|@vue|pinia|vue-router|@vueuse)[\\/]/,
                      priority: 35
                    },
                    {
                      name: 'vendor-ui',
                      test: /[\\/]node_modules[\\/](?:ant-design-vue[\\/]es[\\/](?:_util|config-provider|theme|locale|style|button|message|vc-util|_cssinjs)[\\/]|@ant-design[\\/]colors[\\/])/,
                      priority: 30
                    },
                    {
                      name: 'vendor-sanitize',
                      test: /[\\/]node_modules[\\/]dompurify[\\/]/,
                      priority: 20
                    },
                    {
                      name: 'vendor-markdown',
                      test: /[\\/]node_modules[\\/]marked[\\/]/,
                      priority: 19
                    },
                    {
                      name: 'vendor-highlight',
                      test: /[\\/]node_modules[\\/]highlight\.js[\\/](?:es|lib)[\\/]core\.js$/,
                      priority: 19
                    },
                    {
                      name: 'vendor-image',
                      test: /[\\/]node_modules[\\/](?:@jsquash|@ffmpeg)[\\/]/,
                      priority: 15
                    },
                    {
                      name: 'vendor-katex',
                      test: /[\\/]node_modules[\\/]katex[\\/]/,
                      priority: 12
                    }
                    // Modules not captured above are split by Rolldown's
                    // automatic chunking instead of a monolithic vendor chunk.
                  ]
                }
              })
        },
        treeshake: isFastBuild
          ? false
          : {
              moduleSideEffects: 'no-external',
              propertyReadSideEffects: false
            }
      }
    }
  }
})
