import { expect, test, type Page } from '@playwright/test'
import { build } from 'vite'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

let output: string

const MODERN_CHAT_COMPOSER_HTML = `
<div class="chat-composer__inner-container">
  <div class="chat-composer__input-row">
    <button
      aria-expanded="false"
      class="btn no-text btn-icon fk-d-menu__trigger chat-composer-dropdown__menu-trigger chat-composer-dropdown__trigger-btn btn-flat"
      title="切换工具栏"
      data-identifier="chat-composer-dropdown__menu"
      data-trigger=""
      type="button"
      id="ember4436"
    >+</button>

    <div class="chat-composer__input-container">
      <div class="ProseMirror-container">
        <div
          contenteditable="true"
          autocorrect="on"
          role="textbox"
          aria-multiline="true"
          aria-label="与 ba lao 聊天"
          translate="no"
          class="ProseMirror chat-composer__input"
          id="channel-composer"
        ><p data-placeholder="与 ba lao 聊天"><br class="ProseMirror-trailingBreak"></p></div>
      </div>
    </div>

    <button
      aria-expanded="false"
      class="btn no-text fk-d-menu__trigger composer-picker-trigger chat-composer-button btn-transparent --emoji"
      data-identifier="composer-picker"
      data-trigger=""
      type="button"
      id="ember4437"
    >😊</button>

    <div class="chat-composer-separator"></div>

    <div class="chat-composer-button__wrapper">
      <button class="chat-composer-button -send" disabled="" tabindex="-1" title="发送" type="button">➤</button>
    </div>
  </div>
</div>
`

const LEGACY_CHAT_COMPOSER_HTML = `
<div class="chat-composer__inner-container">
  <textarea id="channel-composer" class="chat-composer__input"></textarea>
  <button
    class="btn no-text fk-d-menu__trigger emoji-picker-trigger chat-composer-button btn-transparent -emoji"
    data-identifier="emoji-picker"
    type="button"
  >😊</button>
  <div class="chat-composer-separator"></div>
</div>
`

test.beforeAll(async () => {
  output = await mkdtemp(path.join(tmpdir(), 'chat-composer-injector-'))
  await build({
    configFile: false,
    logLevel: 'error',
    resolve: { alias: { '@': path.resolve('src') } },
    build: {
      outDir: output,
      minify: false,
      lib: {
        entry: path.resolve('scripts/tests/chat-composer-injector.entry.ts'),
        formats: ['es'],
        fileName: () => 'entry.js'
      }
    }
  })
})

test.afterAll(async () => {
  await rm(output, { recursive: true, force: true })
})

async function setupFixture(page: Page, body: string) {
  await page.route('**/chat-injector-fixture/**', async route => {
    const file = new URL(route.request().url()).pathname.split('/chat-injector-fixture/')[1]
    await route.fulfill({
      body: await readFile(path.join(output, file)),
      contentType: 'text/javascript'
    })
  })
  await page.route('**/chat-injector-test.html', route =>
    route.fulfill({
      body,
      contentType: 'text/html'
    })
  )
  await page.goto('http://localhost:4189/chat-injector-test.html')
  await page.evaluate(async () => {
    const mod = await import('/chat-injector-fixture/entry.js')
    ;(window as any).chatInjector = mod
  })
}

test('modern chat composer injects inside .chat-composer__input-row before .composer-picker-trigger', async ({
  page
}) => {
  await setupFixture(page, MODERN_CHAT_COMPOSER_HTML)

  const result = await page.evaluate(() => {
    const { findAllToolbars, injectButton } = (window as any).chatInjector
    const toolbars = findAllToolbars()
    toolbars.forEach((toolbar: Element) => injectButton(toolbar))
    // Re-injecting with either container should be idempotent
    const inner = document.querySelector('.chat-composer__inner-container')!
    injectButton(inner)
    injectButton(toolbars[0])

    const row = document.querySelector('.chat-composer__input-row')!
    const directOuterButtons = inner.querySelectorAll(':scope > .emoji-extension-button').length
    const allButtons = inner.querySelectorAll('.emoji-extension-button')
    const injected = allButtons[0] as HTMLElement | undefined
    const nativeEmojiBtn = row.querySelector('.composer-picker-trigger')

    return {
      toolbarCount: toolbars.length,
      toolbarIsInputRow: toolbars[0] === row,
      directOuterButtons,
      totalInjected: allButtons.length,
      parentIsInputRow: injected?.parentElement === row,
      nextSiblingIsNativeEmoji: injected?.nextElementSibling === nativeEmojiBtn,
      hasModernEmojiModifier: injected?.classList.contains('--emoji') ?? false
    }
  })

  expect(result).toEqual({
    toolbarCount: 1,
    toolbarIsInputRow: true,
    directOuterButtons: 0,
    totalInjected: 1,
    parentIsInputRow: true,
    nextSiblingIsNativeEmoji: true,
    hasModernEmojiModifier: true
  })
})

test('calling injectButton with .chat-composer__inner-container cleans up misplaced outer button', async ({
  page
}) => {
  await setupFixture(
    page,
    `${MODERN_CHAT_COMPOSER_HTML.replace(
      '</div>\n</div>',
      '</div><button class="emoji-extension-button" type="button">🐟</button></div>'
    )}`
  )

  const result = await page.evaluate(() => {
    const { injectButton } = (window as any).chatInjector
    const inner = document.querySelector('.chat-composer__inner-container')!
    injectButton(inner)

    const row = inner.querySelector('.chat-composer__input-row')!
    const allButtons = inner.querySelectorAll('.emoji-extension-button')
    const injected = allButtons[0] as HTMLElement | undefined

    return {
      totalInjected: allButtons.length,
      parentIsInputRow: injected?.parentElement === row,
      nextSiblingIsNativeEmoji:
        injected?.nextElementSibling === row.querySelector('.composer-picker-trigger')
    }
  })

  expect(result).toEqual({
    totalInjected: 1,
    parentIsInputRow: true,
    nextSiblingIsNativeEmoji: true
  })
})

test('falls back to separator anchor inside .chat-composer__input-row when native emoji trigger is absent', async ({
  page
}) => {
  await setupFixture(
    page,
    MODERN_CHAT_COMPOSER_HTML.replace(
      /<button[\s\S]*?composer-picker-trigger[\s\S]*?<\/button>/,
      ''
    )
  )

  const result = await page.evaluate(() => {
    const { findAllToolbars, injectButton } = (window as any).chatInjector
    const toolbars = findAllToolbars()
    toolbars.forEach((toolbar: Element) => injectButton(toolbar))

    const row = document.querySelector('.chat-composer__input-row')!
    const injected = row.querySelector('.emoji-extension-button')
    const separator = row.querySelector('.chat-composer-separator')

    return {
      parentIsInputRow: injected?.parentElement === row,
      nextSiblingIsSeparator: injected?.nextElementSibling === separator
    }
  })

  expect(result).toEqual({
    parentIsInputRow: true,
    nextSiblingIsSeparator: true
  })
})

test('legacy chat composer without .chat-composer__input-row still injects before .emoji-picker-trigger', async ({
  page
}) => {
  await setupFixture(page, LEGACY_CHAT_COMPOSER_HTML)

  const result = await page.evaluate(() => {
    const { findAllToolbars, injectButton } = (window as any).chatInjector
    const toolbars = findAllToolbars()
    toolbars.forEach((toolbar: Element) => injectButton(toolbar))

    const inner = document.querySelector('.chat-composer__inner-container')!
    const injected = inner.querySelector('.emoji-extension-button')
    const nativeBtn = inner.querySelector('.emoji-picker-trigger:not(.emoji-extension-button)')

    return {
      toolbarCount: toolbars.length,
      parentIsInner: injected?.parentElement === inner,
      nextSiblingIsNative: injected?.nextElementSibling === nativeBtn
    }
  })

  expect(result).toEqual({
    toolbarCount: 1,
    parentIsInner: true,
    nextSiblingIsNative: true
  })
})

test('insertEmojiIntoEditor supports ProseMirror chat composer without crashing', async ({
  page
}) => {
  await setupFixture(
    page,
    `<textarea class="d-editor-input"></textarea>${MODERN_CHAT_COMPOSER_HTML}`
  )

  const result = await page.evaluate(async () => {
    const { insertEmojiIntoEditor } = (window as any).chatInjector
    const chatEditor = document.querySelector('#channel-composer') as HTMLElement
    let pastedPlain: string | null = null
    chatEditor.addEventListener('paste', event => {
      event.preventDefault()
      pastedPlain = event.clipboardData?.getData('text/plain') || null
      chatEditor.textContent = pastedPlain
    })

    await insertEmojiIntoEditor(
      {
        id: 'fish-1',
        packet: 0,
        name: '摸鱼',
        url: 'https://example.com/fish.png',
        customOutput: ':fish:'
      },
      'chat'
    )

    return {
      pastedPlain,
      chatText: chatEditor.textContent,
      topicTextareaValue: (document.querySelector('textarea.d-editor-input') as HTMLTextAreaElement)
        .value
    }
  })

  expect(result).toEqual({
    pastedPlain: ':fish:',
    chatText: ':fish:',
    topicTextareaValue: ''
  })
})
