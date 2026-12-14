import { expect, test, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
  test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } })
}

const LIGHTBOX_HTML = `
<div class="relative flex min-w-0 flex-1 flex-col overflow-hidden">
  <div class="relative flex min-h-0 flex-col flex-1">
    <div class="relative flex h-full w-full touch-none overflow-hidden">
      <span class="sr-only"></span>
      <span aria-live="polite" class="sr-only"></span>
      <div class="flex h-full w-full min-w-0" style="transform: translateX(calc(0% + var(--pager-drag-offset, 0px)));">
        <div class="flex h-full w-full min-w-0 shrink-0 flex-col outline-none" tabindex="-1">
          <div class="relative flex min-h-0 flex-1 items-center justify-center [container-type:size]">
            <div class="relative aspect-(--media-aspect-ratio) w-[min(var(--media-max-width),100cqw,calc(var(--media-max-height)*var(--media-aspect-ratio)))]" style="--media-aspect-ratio: 0.7273050907796369; --media-max-width: 100cqw; --media-max-height: 100cqh;">
              <div class="absolute inset-0 transition-[transform,transform-origin] duration-300 ease-out data-touching:transition-none" style="transform: scale(1); transform-origin: 0px 0px;">
                <img alt="图像" class="absolute inset-0 size-full object-contain select-none" fetchpriority="high" sizes="min(137.49vw, 100.00vh)" srcset="https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&amp;name=small 680w, https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&amp;name=medium 1200w, https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&amp;name=large 2048w, https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&amp;name=4096x4096 4096w" src="https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&amp;name=large">
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="pointer-events-none absolute inset-0 flex items-center justify-between [@media(hover:none)]:sr-only"></div>
    </div>
    <div class="pointer-events-none absolute inset-x-0 flex flex-col gap-2 px-3 bottom-[60px]"></div>
  </div>
  <div class="w-full absolute bottom-0 z-[1] bg-black/90">
    <div class="mx-auto w-full max-w-[600px] px-4" data-theme="dark">
      <div class="flex h-12 items-center justify-between gap-1 px-3" role="group">
        <a href="/flygombal/status/2132112453186253189/analytics">1.2万</a>
      </div>
    </div>
  </div>
  <div class="absolute start-0 top-0 cursor-pointer p-3">
    <button type="button" aria-label="关闭"><svg data-icon="icon-close-md" viewBox="0 0 24 24"></svg></button>
  </div>
  <div class="absolute end-0 top-0 p-3">
    <button type="button" aria-expanded="true" aria-label="隐藏帖子"><svg data-icon="icon-double-chevron-right" viewBox="0 0 24 24"></svg></button>
  </div>
</div>
`

const ARTICLE_1_HTML = `
<article class="flex flex-col gap-1" role="none">
  <div class="flex gap-2">
    <div class="relative flex w-10 shrink-0 flex-col items-center self-stretch">
      <div data-post-avatar="true" class="relative z-10"><div class="size-10"></div></div>
    </div>
    <div class="flex min-w-0 flex-1 flex-col gap-3">
      <div class="x-avatar"><img alt="@supersenseigold" src="https://pbs.twimg.com/profile_images/2127911964244365312/ZJQhO--6_normal.jpg"></div>
      <div class="flex flex-col gap-3 empty:hidden" id="_r_431_-attachments">
        <div class="relative overflow-hidden rounded-md" style="aspect-ratio: 1 / 1;">
          <div class="relative h-full w-full">
            <div data-slot="xds-context-menu-trigger" class="h-full w-full">
              <a class="block h-full w-full cursor-zoom-in text-inherit" aria-label="图像" data-engagement-action="media" href="/supersenseigold/status/2132175863995302081/photo/1">
                <img fetchpriority="low" height="720" width="720" alt="图像" class="w-full" decoding="async" loading="lazy" sizes="(max-width: 600px) calc(100vw - 80px), 600px" srcset="https://pbs.twimg.com/media/HZcCj-pW8AAgdEo?format=jpg&amp;name=small 680w, https://pbs.twimg.com/media/HZcCj-pW8AAgdEo?format=jpg&amp;name=medium 1200w, https://pbs.twimg.com/media/HZcCj-pW8AAgdEo?format=jpg&amp;name=large 2048w" src="https://pbs.twimg.com/media/HZcCj-pW8AAgdEo?format=jpg&amp;name=large">
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</article>
`

const ARTICLE_2_HTML = `
<article class="flex flex-col gap-1" role="none">
  <div class="flex gap-2">
    <div class="flex min-w-0 flex-1 flex-col gap-3">
      <div class="x-avatar"><img alt="@KetoDora" src="https://pbs.twimg.com/profile_images/1823009088495841280/UV7xytfg_normal.jpg"></div>
      <div class="flex flex-col gap-3 empty:hidden" id="_r_2fl_-attachments">
        <div class="relative overflow-hidden rounded-md" style="aspect-ratio: 1.41443 / 1;">
          <div class="relative h-full w-full">
            <div data-slot="xds-context-menu-trigger" class="h-full w-full">
              <a class="block h-full w-full cursor-zoom-in text-inherit" aria-label="图像" data-engagement-action="media" href="/KetoDora/status/2132144159339557316/photo/1">
                <img fetchpriority="low" height="2232" width="3157" alt="图像" class="w-full" decoding="async" loading="lazy" sizes="(max-width: 600px) calc(100vw - 80px), 600px" srcset="https://pbs.twimg.com/media/HZbll-QboAAuDPd?format=jpg&amp;name=small 680w, https://pbs.twimg.com/media/HZbll-QboAAuDPd?format=jpg&amp;name=medium 1200w, https://pbs.twimg.com/media/HZbll-QboAAuDPd?format=jpg&amp;name=large 2048w" src="https://pbs.twimg.com/media/HZbll-QboAAuDPd?format=jpg&amp;name=large">
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</article>
`

function buildMultiSlideLightbox(
  mediaIds: string[],
  translateExpr = 'calc(0% + var(--pager-drag-offset, 0px))'
): string {
  const slides = mediaIds
    .map(
      id => `
      <div class="flex h-full w-full min-w-0 shrink-0 flex-col outline-none" tabindex="-1">
        <div class="relative flex min-h-0 flex-1 items-center justify-center [container-type:size]">
          <div class="relative aspect-(--media-aspect-ratio)" style="--media-aspect-ratio: 0.75; --media-max-width: 100cqw; --media-max-height: 100cqh;">
            <div class="absolute inset-0" style="transform: scale(1); transform-origin: 0px 0px;">
              <img alt="图像" class="absolute inset-0 size-full object-contain select-none" fetchpriority="high" srcset="https://pbs.twimg.com/media/${id}?format=jpg&amp;name=small 680w, https://pbs.twimg.com/media/${id}?format=jpg&amp;name=large 2048w, https://pbs.twimg.com/media/${id}?format=jpg&amp;name=4096x4096 4096w" src="https://pbs.twimg.com/media/${id}?format=jpg&amp;name=large">
            </div>
          </div>
        </div>
      </div>`
    )
    .join('')

  return `
    <div id="multi-lightbox" class="relative flex min-w-0 flex-1 flex-col overflow-hidden">
      <div class="relative flex min-h-0 flex-col flex-1">
        <div class="relative flex h-full w-full touch-none overflow-hidden">
          <div id="pager-track" class="flex h-full w-full min-w-0" style="transform: translateX(${translateExpr});">
            ${slides}
          </div>
        </div>
      </div>
      <div class="absolute start-0 top-0 cursor-pointer p-3">
        <button type="button" aria-label="关闭"><svg data-icon="icon-close-md" viewBox="0 0 24 24"></svg></button>
      </div>
    </div>
  `
}

let bundleDir = ''
let bundleCode = ''

test.beforeAll(async () => {
  const { build } = await import('vite')
  bundleDir = await mkdtemp(path.join(tmpdir(), 'x-auto-download-fixture-'))
  await build({
    configFile: false,
    logLevel: 'error',
    build: {
      outDir: bundleDir,
      lib: {
        entry: path.resolve('src/content/x/autoDownload/index.ts'),
        formats: ['iife'],
        name: 'XAutoDownloadFixture',
        fileName: () => 'fixture.js'
      }
    }
  })
  bundleCode = await readFile(path.join(bundleDir, 'fixture.js'), 'utf8')
})

test.afterAll(async () => {
  if (bundleDir) {
    await rm(bundleDir, { recursive: true, force: true })
  }
})

async function setupXPage(page: Page, initialBody = ''): Promise<string[]> {
  const downloads: string[] = []
  await page.exposeBinding('recordAutoDownload', (_source, url: string) => {
    downloads.push(url)
  })
  await page.route('https://**/*', route => {
    if (route.request().url() === 'https://x.com/home') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body>${initialBody}</body></html>`
      })
    }
    return route.abort()
  })
  await page.goto('https://x.com/home')
  await page.evaluate(() => {
    localStorage.clear()
    ;(window as any).chrome = {
      runtime: {
        sendMessage: (message: any, callback?: (resp: any) => void) => {
          if (message?.type === 'DOWNLOAD_IMAGE') {
            ;(window as any).recordAutoDownload(message.url)
            callback?.({ success: true })
          } else {
            callback?.({ success: false })
          }
        }
      }
    }
  })
  await page.addScriptTag({ content: bundleCode })
  return downloads
}

test('only auto-downloads new X.com lightbox media, never <article> timeline or sidebar posts', async ({
  page
}) => {
  const downloads = await setupXPage(page, `<main>${ARTICLE_1_HTML}${ARTICLE_2_HTML}</main>`)

  await page.evaluate(async () => {
    const api = (window as any).XAutoDownloadFixture
    const manager = api.getAutoDownloadManager()
    await manager.init()
    await manager.updateSettings('enableAutoDownload', true)
    api.startImageObserver()
  })

  // Timeline <article> images must not download on initial scan
  await page.waitForTimeout(100)
  expect(downloads).toEqual([])

  // Dynamically appending another <article> post must also not download
  await page.evaluate(html => {
    document.querySelector('main')!.insertAdjacentHTML('beforeend', html)
  }, ARTICLE_2_HTML)
  await page.waitForTimeout(100)
  expect(downloads).toEqual([])

  // Opening a lightbox dialog with media viewer on the left and reply <article>s on the right:
  // ONLY the media viewer image should download (and pick 4096x4096 from srcset).
  await page.evaluate(
    ({ lightbox, art1, art2 }) => {
      const dialog = document.createElement('div')
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      dialog.innerHTML = `${lightbox}<aside>${art1}${art2}</aside>`
      document.body.appendChild(dialog)
    },
    { lightbox: LIGHTBOX_HTML, art1: ARTICLE_1_HTML, art2: ARTICLE_2_HTML }
  )

  await expect
    .poll(() => downloads)
    .toEqual(['https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&name=4096x4096'])

  // Re-checking the same lightbox image must NOT re-download or fall back to name=large
  await page.evaluate(() => {
    const api = (window as any).XAutoDownloadFixture
    api.getAutoDownloadManager().checkForImages(document.body)
  })
  await page.waitForTimeout(100)
  expect(downloads).toEqual([
    'https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&name=4096x4096'
  ])

  await page.evaluate(() => (window as any).XAutoDownloadFixture.stopImageObserver())
})

test('respects configured suffixes when picking candidate URL from lightbox srcset', async ({
  page
}) => {
  const downloads = await setupXPage(page, LIGHTBOX_HTML)

  await page.evaluate(async () => {
    const api = (window as any).XAutoDownloadFixture
    const manager = api.getAutoDownloadManager()
    await manager.init()
    await manager.updateSettings('enableAutoDownload', true)
    await manager.updateSettings('autoDownloadSuffixes', ['name=large'])
    api.startImageObserver()
  })

  await expect
    .poll(() => downloads)
    .toEqual(['https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&name=large'])

  await page.evaluate(() => (window as any).XAutoDownloadFixture.stopImageObserver())
})

test('multi-slide lightbox downloads only the active slide and tracks pager transitions', async ({
  page
}) => {
  const downloads = await setupXPage(page)

  await page.evaluate(async () => {
    const api = (window as any).XAutoDownloadFixture
    const manager = api.getAutoDownloadManager()
    await manager.init()
    await manager.updateSettings('enableAutoDownload', true)
    api.startImageObserver()
  })

  await page.evaluate(
    html => {
      document.body.insertAdjacentHTML('beforeend', html)
    },
    buildMultiSlideLightbox(['SlideOne0000001', 'SlideTwo0000002', 'SlideThr0000003'])
  )

  await expect
    .poll(() => downloads)
    .toEqual(['https://pbs.twimg.com/media/SlideOne0000001?format=jpg&name=4096x4096'])

  // Mid-transition non-integer page percentage should not trigger next slide
  await page.evaluate(() => {
    const track = document.getElementById('pager-track')!
    track.style.transform = 'translateX(calc(-45% + var(--pager-drag-offset, 0px)))'
  })
  await page.waitForTimeout(100)
  expect(downloads).toHaveLength(1)

  // Advance to slide 1 (-100%)
  await page.evaluate(() => {
    const track = document.getElementById('pager-track')!
    track.style.transform = 'translateX(calc(-100% + var(--pager-drag-offset, 0px)))'
  })
  await expect
    .poll(() => downloads)
    .toEqual([
      'https://pbs.twimg.com/media/SlideOne0000001?format=jpg&name=4096x4096',
      'https://pbs.twimg.com/media/SlideTwo0000002?format=jpg&name=4096x4096'
    ])

  // Advance to slide 2 (-200%)
  await page.evaluate(() => {
    const track = document.getElementById('pager-track')!
    track.style.transform = 'translateX(calc(-200% + var(--pager-drag-offset, 0px)))'
  })
  await expect
    .poll(() => downloads)
    .toEqual([
      'https://pbs.twimg.com/media/SlideOne0000001?format=jpg&name=4096x4096',
      'https://pbs.twimg.com/media/SlideTwo0000002?format=jpg&name=4096x4096',
      'https://pbs.twimg.com/media/SlideThr0000003?format=jpg&name=4096x4096'
    ])

  // Returning to slide 0 must not duplicate
  await page.evaluate(() => {
    const track = document.getElementById('pager-track')!
    track.style.transform = 'translateX(calc(0% + var(--pager-drag-offset, 0px)))'
  })
  await page.waitForTimeout(100)
  expect(downloads).toHaveLength(3)

  await page.evaluate(() => (window as any).XAutoDownloadFixture.stopImageObserver())
})

test('supports classic lightbox while excluding compose dialogs, media-grid links, and video thumbs', async ({
  page
}) => {
  const downloads = await setupXPage(
    page,
    `
    <!-- Non-media compose/quote dialog -->
    <div role="dialog" aria-modal="true">
      <div class="compose-preview">
        <img src="https://pbs.twimg.com/media/ComposePreview1?format=jpg&amp;name=large">
      </div>
      <article data-testid="tweet">
        <img src="https://pbs.twimg.com/media/ClassicTweet001?format=jpg&amp;name=large">
      </article>
    </div>

    <!-- Profile media grid clickable link -->
    <section>
      <a href="/user/status/123/photo/1">
        <img src="https://pbs.twimg.com/media/MediaGridLink01?format=jpg&amp;name=large">
      </a>
    </section>

    <!-- Video thumbnail inside lightbox should be filtered -->
    <div role="dialog" aria-modal="true">
      <div data-testid="swipe-to-dismiss">
        <img src="https://pbs.twimg.com/ext_tw_video_thumb/12345/pu/img/VideoThumb0001.jpg?format=jpg&amp;name=large">
      </div>
    </div>

    <!-- Classic X.com photo lightbox -->
    <div role="dialog" aria-modal="true">
      <div data-testid="swipe-to-dismiss">
        <img alt="Image" src="https://pbs.twimg.com/media/ClassicLightbx1?format=jpg&amp;name=large">
      </div>
    </div>
    `
  )

  await page.evaluate(async () => {
    const api = (window as any).XAutoDownloadFixture
    const manager = api.getAutoDownloadManager()
    await manager.init()
    await manager.updateSettings('enableAutoDownload', true)
    api.startImageObserver()
  })

  await expect
    .poll(() => downloads)
    .toEqual(['https://pbs.twimg.com/media/ClassicLightbx1?format=jpg&name=large'])

  await page.evaluate(() => (window as any).XAutoDownloadFixture.stopImageObserver())
})

test('userscript x-auto-download.user.js matches extension filtering and pager behavior', async ({
  page
}) => {
  const downloads: string[] = []
  await page.exposeBinding('recordGmDownload', (_source, url: string) => {
    downloads.push(url)
  })
  await page.route('https://**/*', route => {
    if (route.request().url() === 'https://x.com/home') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><body><main>${ARTICLE_1_HTML}${ARTICLE_2_HTML}</main></body></html>`
      })
    }
    return route.abort()
  })
  await page.goto('https://x.com/home')

  await page.evaluate(() => {
    const store: Record<string, any> = {
      'x-autodownload-settings': 'ADS1 1\u0001name=large,name=4096x4096'
    }
    ;(window as any).GM_getValue = (key: string, fallback: any) =>
      key in store ? store[key] : fallback
    ;(window as any).GM_setValue = (key: string, val: any) => {
      store[key] = val
    }
    ;(window as any).GM_registerMenuCommand = () => {}
    ;(window as any).GM_download = (opts: { url: string; onload?: () => void }) => {
      ;(window as any).recordGmDownload(opts.url)
      opts.onload?.()
    }
  })

  const userscript = await readFile(path.resolve('scripts/userjs/x-auto-download.user.js'), 'utf8')
  await page.addScriptTag({ content: userscript })

  await page.waitForTimeout(100)
  expect(downloads).toEqual([])

  await page.evaluate(html => {
    document.body.insertAdjacentHTML('beforeend', html)
  }, LIGHTBOX_HTML)

  await expect
    .poll(() => downloads)
    .toEqual(['https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&name=4096x4096'])

  await page.evaluate(
    html => {
      document.body.insertAdjacentHTML('beforeend', html)
    },
    buildMultiSlideLightbox(['UserScriptSld01', 'UserScriptSld02'])
  )

  await expect
    .poll(() => downloads)
    .toEqual([
      'https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&name=4096x4096',
      'https://pbs.twimg.com/media/UserScriptSld01?format=jpg&name=4096x4096'
    ])

  await page.evaluate(() => {
    const track = document.getElementById('pager-track')!
    track.style.transform = 'translateX(calc(-100% + var(--pager-drag-offset, 0px)))'
  })

  await expect
    .poll(() => downloads)
    .toEqual([
      'https://pbs.twimg.com/media/HZbItOLaIAA-FhI?format=jpg&name=4096x4096',
      'https://pbs.twimg.com/media/UserScriptSld01?format=jpg&name=4096x4096',
      'https://pbs.twimg.com/media/UserScriptSld02?format=jpg&name=4096x4096'
    ])
})
