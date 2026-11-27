import fs from 'node:fs/promises'
import path from 'node:path'

import { expect, test, type Page } from './fixtures'
import { build } from 'vite'
import type { EditorInsertionTarget } from '../../../src/content/utils/upload/helpers'

const testAssetDirectory = path.resolve('dist/test-assets')
const testAssetName = 'upload-editor-focus.iife.js'

type UploadEditorHelpers = {
  captureEditorInsertionTarget: () => EditorInsertionTarget | null
  finalizeEditorInsertionCaret: (target: EditorInsertionTarget | null | undefined) => void
  insertIntoEditor: (text: string, target?: EditorInsertionTarget | null) => boolean
  reacquireEditorInsertionTarget: () => EditorInsertionTarget | null
  resolveEditorInsertionTarget: (
    target: EditorInsertionTarget | null | undefined
  ) => EditorInsertionTarget | null
}

async function loadEditorHelpers(page: Page, html: string): Promise<void> {
  await page.goto('about:blank')
  await page.setContent(html)
  await page.addScriptTag({ path: path.join(testAssetDirectory, testAssetName) })
  await page.evaluate(() => {
    ;(window as any).UploadEditorFocusTest.startEditorFocusTracking()
  })
}

// Simulate Discourse's composer hijacking the caret after each insert: it may
// move the live caret (e.g. append to the end of the editor) after we insert.
// The helper must NOT re-read that moved caret, or the insertion point would
// drift by one image, then two, then three — exactly the "焦点乱飞" bug.
function installCaretHijacker(page: Page): Promise<void> {
  return page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>('.d-editor-input')!
    const moveToEnd = () => {
      const sel = window.getSelection()
      if (!sel) return
      const range = editor.ownerDocument.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
      sel.removeAllRanges()
      sel.addRange(range)
    }
    editor.addEventListener('input', moveToEnd, { once: false })
    ;(window as any).__stopCaretHijack = () => editor.removeEventListener('input', moveToEnd)
  })
}

test.describe('uploaded image editor targeting', () => {
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    await fs.rm(testAssetDirectory, { recursive: true, force: true })
    await build({
      configFile: false,
      logLevel: 'silent',
      publicDir: false,
      build: {
        target: 'es2020',
        minify: false,
        sourcemap: false,
        emptyOutDir: true,
        outDir: testAssetDirectory,
        lib: {
          entry: path.resolve('src/content/utils/upload/helpers.ts'),
          name: 'UploadEditorFocusTest',
          formats: ['iife'],
          fileName: () => testAssetName
        }
      }
    })
  })

  test('restores the remembered ProseMirror caret instead of the current contenteditable', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <div class="ProseMirror-container">
          <div id="editor" contenteditable="true" translate="no" class="ProseMirror d-editor-input"><p>alpha beta</p></div>
        </div>
        <div id="rogue" contenteditable="true"><div>do not change</div></div>
      `
    )

    const result = await page.evaluate(() => {
      const editor = document.querySelector<HTMLElement>('#editor')!
      const editorText = editor.querySelector('p')!.firstChild!
      editor.focus()
      const rememberedRange = document.createRange()
      rememberedRange.setStart(editorText, 5)
      rememberedRange.collapse(true)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(rememberedRange)
      document.dispatchEvent(new Event('selectionchange'))

      const rogue = document.querySelector<HTMLElement>('#rogue')!
      const rogueText = rogue.querySelector('div')!.firstChild!
      rogue.focus()
      const currentRange = document.createRange()
      currentRange.setStart(rogueText, 2)
      currentRange.collapse(true)
      selection.removeAllRanges()
      selection.addRange(currentRange)
      document.dispatchEvent(new Event('selectionchange'))

      // A page listener is allowed to move the live selection while handling
      // paste; the helper must restore the frozen editor range afterwards.
      document.addEventListener(
        'paste',
        () => {
          rogue.focus()
          selection.removeAllRanges()
          selection.addRange(currentRange)
        },
        { once: true }
      )

      const inserted = (window as any).UploadEditorFocusTest.insertIntoEditor(
        '![photo](upload://abc)'
      )
      return { inserted, editor: editor.textContent, rogue: rogue.textContent }
    })

    expect(result).toEqual({
      inserted: true,
      editor: 'alpha![photo](upload://abc) beta',
      rogue: 'do not change'
    })
  })

  test('uses the remembered d-editor-input textarea when several textareas exist', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="first" class="d-editor-input">first</textarea>
        <textarea id="editor" class="ember-text-area ember-view d-editor-input --markdown-monospace">hello world</textarea>
        <textarea id="upload-control">panel value</textarea>
      `
    )

    const result = await page.evaluate(() => {
      const editor = document.querySelector<HTMLTextAreaElement>('#editor')!
      editor.focus()
      editor.setSelectionRange(6, 6)
      editor.dispatchEvent(new Event('select', { bubbles: true }))

      const uploadControl = document.querySelector<HTMLTextAreaElement>('#upload-control')!
      uploadControl.focus()
      uploadControl.setSelectionRange(2, 2)
      uploadControl.dispatchEvent(new Event('select', { bubbles: true }))

      const inserted = (window as any).UploadEditorFocusTest.insertIntoEditor('![x](upload://x)')
      return {
        inserted,
        first: (document.querySelector('#first') as HTMLTextAreaElement).value,
        editor: editor.value,
        uploadControl: uploadControl.value
      }
    })

    expect(result).toEqual({
      inserted: true,
      first: 'first',
      editor: 'hello ![x](upload://x)world',
      uploadControl: 'panel value'
    })
  })

  test('keeps one captured upload session pinned across later editor focus changes', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor-a" class="d-editor-input">abc</textarea>
        <textarea id="editor-b" class="d-editor-input">xyz</textarea>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editorA = document.querySelector<HTMLTextAreaElement>('#editor-a')!
      const editorB = document.querySelector<HTMLTextAreaElement>('#editor-b')!

      editorA.focus()
      editorA.setSelectionRange(1, 1)
      editorA.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()

      editorB.focus()
      editorB.setSelectionRange(1, 1)
      editorB.dispatchEvent(new Event('select', { bubbles: true }))

      const firstInserted = helpers.insertIntoEditor('X', frozenTarget)
      const secondInserted = helpers.insertIntoEditor('Y', frozenTarget)
      return {
        firstInserted,
        secondInserted,
        editorA: editorA.value,
        editorB: editorB.value,
        fixedIndex: frozenTarget.start,
        insertionTail: frozenTarget.nextInsertionStart,
        visibleCaret: editorA.selectionStart
      }
    })

    expect(result).toEqual({
      firstInserted: true,
      secondInserted: true,
      editorA: 'aXYbc',
      editorB: 'xyz',
      fixedIndex: 1,
      insertionTail: 3,
      visibleCaret: 1
    })
  })

  test('replaces the original selection once while keeping its top index fixed', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `<textarea id="editor" class="d-editor-input">before SELECT after</textarea>`
    )

    const result = await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLTextAreaElement>('#editor')!
      editor.focus()
      editor.setSelectionRange(7, 13)
      editor.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()

      helpers.insertIntoEditor('A', frozenTarget)
      helpers.insertIntoEditor('B', frozenTarget)

      return {
        value: editor.value,
        fixedIndex: frozenTarget.start,
        fixedOriginalEnd: frozenTarget.end,
        insertionTail: frozenTarget.nextInsertionStart,
        visibleCaret: editor.selectionStart
      }
    })

    expect(result).toEqual({
      value: 'before AB after',
      fixedIndex: 7,
      fixedOriginalEnd: 13,
      insertionTail: 9,
      visibleCaret: 7
    })
  })

  test('refuses generic textareas and contenteditable divs', async ({ page }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="generic-textarea">textarea value</textarea>
        <div id="generic-editable" contenteditable="true">editable value</div>
        <div id="unwrapped-prosemirror" contenteditable="true" class="ProseMirror d-editor-input">unwrapped value</div>
      `
    )

    const result = await page.evaluate(() => {
      const genericEditable = document.querySelector<HTMLElement>('#generic-editable')!
      genericEditable.focus()
      const inserted = (window as any).UploadEditorFocusTest.insertIntoEditor('DO-NOT-INSERT')
      return {
        inserted,
        textarea: (document.querySelector('#generic-textarea') as HTMLTextAreaElement).value,
        editable: genericEditable.textContent,
        unwrapped: document.querySelector('#unwrapped-prosemirror')!.textContent
      }
    })

    expect(result).toEqual({
      inserted: false,
      textarea: 'textarea value',
      editable: 'editable value',
      unwrapped: 'unwrapped value'
    })
  })

  test('does not drift when Discourse hijacks the caret after each insert', async ({ page }) => {
    await loadEditorHelpers(page, `<textarea id="editor" class="d-editor-input">start</textarea>`)
    await installCaretHijacker(page)

    const result = await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLTextAreaElement>('#editor')!
      editor.focus()
      editor.setSelectionRange(0, 0)
      editor.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()

      // Three images auto-filled in sequence, as the upload loop does.
      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.insertIntoEditor('![b](upload://b)', frozenTarget)
      helpers.insertIntoEditor('![c](upload://c)', frozenTarget)
      return {
        value: editor.value,
        fixedIndex: (frozenTarget as any).start,
        insertionTail: (frozenTarget as any).nextInsertionStart,
        visibleCaret: editor.selectionStart
      }
    })

    const inserted = '![a](upload://a)![b](upload://b)![c](upload://c)start'
    expect(result.value).toBe(inserted)
    // The user's index/caret stays at the top of the inserted block. A separate
    // private tail advances so the next result appends instead of reversing.
    expect(result.fixedIndex).toBe(0)
    expect(result.visibleCaret).toBe(0)
    expect(result.insertionTail).toBe('![a](upload://a)![b](upload://b)![c](upload://c)'.length)
  })

  test('does not steal focus from the upload panel while auto-filling', async ({ page }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor" class="d-editor-input">start</textarea>
        <button id="panel-btn" type="button">上传</button>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLTextAreaElement>('#editor')!
      const panelBtn = document.querySelector<HTMLButtonElement>('#panel-btn')!
      editor.focus()
      editor.setSelectionRange(0, 0)
      editor.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()

      // Focus stays on the panel (e.g. the progress dialog) during the upload.
      panelBtn.focus()
      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.insertIntoEditor('![b](upload://b)', frozenTarget)
      return {
        activeId: document.activeElement?.id ?? null,
        value: editor.value,
        visibleCaret: editor.selectionStart,
        fixedIndex: frozenTarget.start,
        insertionTail: frozenTarget.nextInsertionStart
      }
    })

    expect(result.value).toBe('![a](upload://a)![b](upload://b)start')
    // The editor must not have grabbed focus on either insert.
    expect(result.activeId).toBe('panel-btn')
    expect(result.fixedIndex).toBe(0)
    expect(result.visibleCaret).toBe(0)
    expect(result.insertionTail).toBe('![a](upload://a)![b](upload://b)'.length)
  })

  test('moves the caret forward only after the batch while keeping panel focus', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor" class="d-editor-input">start</textarea>
        <button id="panel-btn" type="button">上传中</button>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLTextAreaElement>('#editor')!
      const panelButton = document.querySelector<HTMLButtonElement>('#panel-btn')!
      editor.focus()
      editor.setSelectionRange(0, 0)
      editor.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()

      panelButton.focus()
      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.insertIntoEditor('![b](upload://b)', frozenTarget)
      const caretDuringBatch = editor.selectionStart
      helpers.finalizeEditorInsertionCaret(frozenTarget)

      return {
        activeId: document.activeElement?.id ?? null,
        value: editor.value,
        caretDuringBatch,
        visibleCaret: editor.selectionStart,
        insertionTail: frozenTarget.nextInsertionStart
      }
    })

    expect(result.activeId).toBe('panel-btn')
    expect(result.value).toBe('![a](upload://a)![b](upload://b)start')
    expect(result.caretDuringBatch).toBe(0)
    expect(result.visibleCaret).toBe('![a](upload://a)![b](upload://b)'.length)
    expect(result.insertionTail).toBe('![a](upload://a)![b](upload://b)'.length)
  })

  test('restores the panel focus and forward caret after async textarea updates', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor" class="d-editor-input">start</textarea>
        <button id="panel-btn" type="button">上传中</button>
      `
    )

    const result = await page.evaluate(async () => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLTextAreaElement>('#editor')!
      const panelButton = document.querySelector<HTMLButtonElement>('#panel-btn')!
      const moveFocusAndCaretToEnd = () => {
        editor.focus()
        editor.setSelectionRange(editor.value.length, editor.value.length)
      }

      // Ember/Discourse may finish its controlled-input update after our
      // `input` dispatch, in a microtask, timer, or later render frame.
      editor.addEventListener('input', () => {
        queueMicrotask(moveFocusAndCaretToEnd)
        setTimeout(moveFocusAndCaretToEnd, 0)
        requestAnimationFrame(moveFocusAndCaretToEnd)
      })

      editor.focus()
      editor.setSelectionRange(0, 0)
      editor.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()
      panelButton.focus()

      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.finalizeEditorInsertionCaret(frozenTarget)
      await new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)))
      })

      return {
        activeId: document.activeElement?.id ?? null,
        value: editor.value,
        visibleCaret: editor.selectionStart,
        fixedIndex: frozenTarget.start,
        insertionTail: frozenTarget.nextInsertionStart
      }
    })

    expect(result).toEqual({
      activeId: 'panel-btn',
      value: '![a](upload://a)start',
      visibleCaret: '![a](upload://a)'.length,
      fixedIndex: 0,
      insertionTail: '![a](upload://a)'.length
    })
  })

  test('keeps focus out of the editor when the clicked upload button becomes disabled', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor" class="d-editor-input">start</textarea>
        <button id="upload-btn" type="button">上传</button>
      `
    )

    const result = await page.evaluate(async () => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLTextAreaElement>('#editor')!
      const uploadButton = document.querySelector<HTMLButtonElement>('#upload-btn')!
      editor.focus()
      editor.setSelectionRange(0, 0)
      editor.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()

      // This mirrors regularPanel.ts: clicking Upload focuses the button, then
      // the handler disables it for the lifetime of the batch. Chromium moves
      // activeElement to body as soon as the focused button is disabled.
      uploadButton.focus()
      uploadButton.disabled = true
      editor.addEventListener('input', () => {
        requestAnimationFrame(() => {
          editor.focus()
          editor.setSelectionRange(editor.value.length, editor.value.length)
        })
      })

      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.finalizeEditorInsertionCaret(frozenTarget)
      await new Promise<void>(resolve => setTimeout(resolve, 80))
      return {
        activeTag: document.activeElement?.tagName ?? null,
        value: editor.value,
        visibleCaret: editor.selectionStart
      }
    })

    expect(result).toEqual({
      activeTag: 'BODY',
      value: '![a](upload://a)start',
      visibleCaret: '![a](upload://a)'.length
    })
  })

  test('does not fight a real user caret change while a restore is pending', async ({ page }) => {
    await loadEditorHelpers(
      page,
      `<textarea id="editor" class="d-editor-input">start</textarea><button id="panel-btn">上传</button>`
    )

    await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLTextAreaElement>('#editor')!
      editor.focus()
      editor.setSelectionRange(0, 0)
      editor.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()
      document.querySelector<HTMLButtonElement>('#panel-btn')!.focus()
      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.finalizeEditorInsertionCaret(frozenTarget)
    })

    // Playwright's pointer event is trusted, so the delayed stabilization must
    // yield to this intentional user focus/caret change.
    await page.locator('#editor').click()
    await page.evaluate(() => {
      document.querySelector<HTMLTextAreaElement>('#editor')!.setSelectionRange(5, 5)
    })
    await page.waitForTimeout(80)

    await expect(page.locator('#editor')).toBeFocused()
    expect(await page.locator('#editor').evaluate(editor => editor.selectionStart)).toBe(5)
  })

  test('ProseMirror: caret does not drift when Discourse appends to the end', async ({ page }) => {
    await loadEditorHelpers(
      page,
      `
        <div class="ProseMirror-container">
          <div id="editor" contenteditable="true" translate="no" class="ProseMirror d-editor-input"><p>start</p></div>
        </div>
        <button id="panel-btn" type="button">上传中</button>
      `
    )

    // Simulate the WYSIWYG paste pipeline: it inserts at the requested range,
    // then another composer callback moves the live caret to the editor end.
    await page.evaluate(() => {
      const editor = document.querySelector<HTMLElement>('#editor')!
      editor.addEventListener('paste', event => {
        event.preventDefault()
        const sel = window.getSelection()
        if (!sel || !sel.rangeCount) return
        const range = sel.getRangeAt(0)
        range.deleteContents()
        const textNode = editor.ownerDocument.createTextNode(
          event.clipboardData?.getData('text/plain') ?? ''
        )
        range.insertNode(textNode)
        range.setStartAfter(textNode)
        range.collapse(true)
        sel.removeAllRanges()
        sel.addRange(range)

        // This is the bug trigger: the live caret no longer describes the
        // upload session's insertion point after the page handles the paste.
        const endRange = editor.ownerDocument.createRange()
        endRange.selectNodeContents(editor)
        endRange.collapse(false)
        sel.removeAllRanges()
        sel.addRange(endRange)
      })
    })

    const result = await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLElement>('#editor')!
      const panelButton = document.querySelector<HTMLButtonElement>('#panel-btn')!
      editor.focus()
      const range = document.createRange()
      range.selectNodeContents(editor.querySelector('p')!)
      range.collapse(true)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))

      const frozenTarget = helpers.captureEditorInsertionTarget()
      panelButton.focus()
      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.insertIntoEditor('![b](upload://b)', frozenTarget)
      helpers.insertIntoEditor('![c](upload://c)', frozenTarget)
      helpers.finalizeEditorInsertionCaret(frozenTarget)
      const currentSelection = window.getSelection()!
      const caretRange = currentSelection.getRangeAt(0)
      const beforeCaret = document.createRange()
      beforeCaret.selectNodeContents(editor)
      beforeCaret.setEnd(caretRange.startContainer, caretRange.startOffset)
      return {
        html: editor.innerHTML,
        activeId: document.activeElement?.id ?? null,
        visibleCaretOffset: beforeCaret.toString().length,
        fixedIndex: frozenTarget.anchorTextOffset,
        insertionTail: frozenTarget.nextInsertionTextOffset
      }
    })

    // All three images sit together at the front (before "start"), proving the
    // caret advanced by one image each time instead of jumping to the end.
    expect(result.html).toContain('![a](upload://a)![b](upload://b)![c](upload://c)start')
    expect(result.activeId).toBe('panel-btn')
    expect(result.fixedIndex).toBe(0)
    expect(result.visibleCaretOffset).toBe(
      '![a](upload://a)![b](upload://b)![c](upload://c)'.length
    )
    expect(result.insertionTail).toBe('![a](upload://a)![b](upload://b)![c](upload://c)'.length)
  })

  test('ProseMirror: keeps the caret after existing image atoms, not at the composer front', async ({
    page
  }) => {
    // Two images already sit in the composer; the caret is parked in the empty
    // trailing paragraph after them, exactly like the reported bug report DOM.
    await loadEditorHelpers(
      page,
      `
        <div class="ProseMirror-container">
          <div id="editor" contenteditable="true" translate="no" class="ProseMirror d-editor-input"><p><span class="composer-image-node" contenteditable="false" draggable="true"><img alt="A"></span><span class="composer-image-node" contenteditable="false" draggable="true"><img alt="B"></span></p><p id="caret-home"><br></p></div>
        </div>
        <button id="panel-btn" type="button">上传中</button>
      `
    )

    // The rich composer converts pasted image markdown into an atomic
    // composer-image-node (which holds no text), then moves the live caret to
    // the composer end. A text-only offset would collapse the frozen anchor to
    // 0 — the front of the editor, before the two existing images.
    await page.evaluate(() => {
      const editor = document.querySelector<HTMLElement>('#editor')!
      editor.addEventListener('paste', event => {
        event.preventDefault()
        const selection = window.getSelection()
        if (!selection || !selection.rangeCount) return
        const markdown = event.clipboardData?.getData('text/plain') ?? ''
        const range = selection.getRangeAt(0)
        range.deleteContents()
        const atom = document.createElement('span')
        atom.className = 'composer-image-node'
        atom.setAttribute('contenteditable', 'false')
        atom.setAttribute('data-mark', markdown)
        atom.appendChild(document.createElement('img'))
        range.insertNode(atom)
        range.setStartAfter(atom)
        range.collapse(true)
        selection.removeAllRanges()
        selection.addRange(range)

        // Bug trigger: the live caret no longer marks the insertion point.
        const endRange = editor.ownerDocument.createRange()
        endRange.selectNodeContents(editor)
        endRange.collapse(false)
        selection.removeAllRanges()
        selection.addRange(endRange)
      })
    })

    const result = await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLElement>('#editor')!
      const panelButton = document.querySelector<HTMLButtonElement>('#panel-btn')!
      const caretHome = document.querySelector<HTMLElement>('#caret-home')!

      editor.focus()
      const range = document.createRange()
      range.setStart(caretHome, 0)
      range.collapse(true)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))

      const frozenTarget = helpers.captureEditorInsertionTarget()
      panelButton.focus()
      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.insertIntoEditor('![b](upload://b)', frozenTarget)
      helpers.finalizeEditorInsertionCaret(frozenTarget)

      const caretRange = window.getSelection()!.getRangeAt(0)
      const atoms = Array.from(editor.querySelectorAll('.composer-image-node'))
      const atomsBeforeCaret = atoms.filter(atom => caretRange.comparePoint(atom, 0) < 0).length
      const order = atoms.map(atom => atom.getAttribute('data-mark')).filter(Boolean)

      return {
        activeId: document.activeElement?.id ?? null,
        anchorOffset: frozenTarget.anchorTextOffset,
        insertionTail: frozenTarget.nextInsertionTextOffset,
        atomsBeforeCaret,
        order
      }
    })

    // Finalization advances the caret after both new atoms while preserving
    // the original two-atom anchor and focus outside the editor.
    expect(result.atomsBeforeCaret).toBe(4)
    expect(result.anchorOffset).toBe(2)
    expect(result.insertionTail).toBe(4)
    expect(result.order).toEqual(['![a](upload://a)', '![b](upload://b)'])
    expect(result.activeId).toBe('panel-btn')
  })

  test('ProseMirror: restores panel focus and the forward caret after async paste updates', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <div class="ProseMirror-container">
          <div id="editor" contenteditable="true" translate="no" class="ProseMirror d-editor-input"><p>start</p></div>
        </div>
        <button id="panel-btn" type="button">上传中</button>
      `
    )

    const result = await page.evaluate(async () => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLElement>('#editor')!
      const panelButton = document.querySelector<HTMLButtonElement>('#panel-btn')!

      const moveFocusAndCaretToEnd = () => {
        editor.focus()
        const selection = window.getSelection()
        if (!selection) return
        const endRange = document.createRange()
        endRange.selectNodeContents(editor)
        endRange.collapse(false)
        selection.removeAllRanges()
        selection.addRange(endRange)
      }

      editor.addEventListener('paste', event => {
        event.preventDefault()
        const selection = window.getSelection()
        if (!selection || !selection.rangeCount) return
        const range = selection.getRangeAt(0)
        range.deleteContents()
        const textNode = document.createTextNode(event.clipboardData?.getData('text/plain') ?? '')
        range.insertNode(textNode)
        range.setStartAfter(textNode)
        range.collapse(true)
        selection.removeAllRanges()
        selection.addRange(range)

        queueMicrotask(moveFocusAndCaretToEnd)
        setTimeout(moveFocusAndCaretToEnd, 0)
        requestAnimationFrame(moveFocusAndCaretToEnd)
      })

      editor.focus()
      const initialRange = document.createRange()
      initialRange.selectNodeContents(editor.querySelector('p')!)
      initialRange.collapse(true)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(initialRange)
      document.dispatchEvent(new Event('selectionchange'))
      const frozenTarget = helpers.captureEditorInsertionTarget()
      panelButton.focus()

      helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      helpers.finalizeEditorInsertionCaret(frozenTarget)
      await new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)))
      })

      const caretRange = selection.getRangeAt(0)
      const beforeCaret = document.createRange()
      beforeCaret.selectNodeContents(editor)
      beforeCaret.setEnd(caretRange.startContainer, caretRange.startOffset)
      return {
        activeId: document.activeElement?.id ?? null,
        text: editor.textContent,
        visibleCaretOffset: beforeCaret.toString().length,
        fixedIndex: frozenTarget.anchorTextOffset,
        insertionTail: frozenTarget.nextInsertionTextOffset
      }
    })

    expect(result).toEqual({
      activeId: 'panel-btn',
      text: '![a](upload://a)start',
      visibleCaretOffset: '![a](upload://a)'.length,
      fixedIndex: 0,
      insertionTail: '![a](upload://a)'.length
    })
  })

  test('ProseMirror fallback restores panel focus and advances the caret after the batch', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <div class="ProseMirror-container">
          <div id="editor" contenteditable="true" translate="no" class="ProseMirror d-editor-input"><p>start</p></div>
        </div>
        <button id="panel-btn" type="button">上传中</button>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as any).UploadEditorFocusTest
      const editor = document.querySelector<HTMLElement>('#editor')!
      const panelButton = document.querySelector<HTMLButtonElement>('#panel-btn')!
      editor.addEventListener('paste', event => event.preventDefault())

      editor.focus()
      const range = document.createRange()
      range.selectNodeContents(editor.querySelector('p')!)
      range.collapse(true)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
      const frozenTarget = helpers.captureEditorInsertionTarget()

      panelButton.focus()
      const inserted = helpers.insertIntoEditor('![a](upload://a)', frozenTarget)
      const measureCaretOffset = () => {
        const caretRange = selection.getRangeAt(0)
        const beforeCaret = document.createRange()
        beforeCaret.selectNodeContents(editor)
        beforeCaret.setEnd(caretRange.startContainer, caretRange.startOffset)
        return beforeCaret.toString().length
      }
      const activeIdDuringBatch = document.activeElement?.id ?? null
      const caretDuringBatch = measureCaretOffset()
      helpers.finalizeEditorInsertionCaret(frozenTarget)
      return {
        inserted,
        activeIdDuringBatch,
        caretDuringBatch,
        activeId: document.activeElement?.id ?? null,
        text: editor.textContent,
        visibleCaretOffset: measureCaretOffset(),
        insertionTail: frozenTarget.nextInsertionTextOffset
      }
    })

    expect(result).toEqual({
      inserted: true,
      activeIdDuringBatch: 'panel-btn',
      caretDuringBatch: 0,
      activeId: 'panel-btn',
      text: '![a](upload://a)start',
      visibleCaretOffset: '![a](upload://a)'.length,
      insertionTail: '![a](upload://a)'.length
    })
  })

  test('reacquires the focused strict editor when the captured editor is removed', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor-a" class="d-editor-input">abc</textarea>
        <textarea id="editor-b" class="d-editor-input">xyz</textarea>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as Window & { UploadEditorFocusTest: UploadEditorHelpers })
        .UploadEditorFocusTest
      const editorA = document.querySelector<HTMLTextAreaElement>('#editor-a')!
      const editorB = document.querySelector<HTMLTextAreaElement>('#editor-b')!

      editorA.focus()
      editorA.setSelectionRange(1, 1)
      editorA.dispatchEvent(new Event('select', { bubbles: true }))
      const frozenTarget = helpers.captureEditorInsertionTarget()
      editorA.remove()

      editorB.focus()
      editorB.setSelectionRange(1, 1)
      editorB.dispatchEvent(new Event('select', { bubbles: true }))
      const inserted = helpers.insertIntoEditor('INSERTED', frozenTarget)
      return { inserted, editorB: editorB.value }
    })

    expect(result).toEqual({ inserted: true, editorB: 'xINSERTEDyz' })
  })

  test('pins the replacement editor for the rest of the upload session', async ({ page }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor-a" class="d-editor-input">abc</textarea>
        <textarea id="editor-b" class="d-editor-input">xyz</textarea>
        <textarea id="editor-c" class="d-editor-input">123</textarea>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as Window & { UploadEditorFocusTest: UploadEditorHelpers })
        .UploadEditorFocusTest
      const editorA = document.querySelector<HTMLTextAreaElement>('#editor-a')!
      const editorB = document.querySelector<HTMLTextAreaElement>('#editor-b')!
      const editorC = document.querySelector<HTMLTextAreaElement>('#editor-c')!

      editorA.focus()
      editorA.setSelectionRange(1, 1)
      editorA.dispatchEvent(new Event('select', { bubbles: true }))
      const staleTarget = helpers.captureEditorInsertionTarget()
      editorA.remove()

      editorB.focus()
      editorB.setSelectionRange(1, 1)
      editorB.dispatchEvent(new Event('select', { bubbles: true }))
      let uploadTarget = helpers.resolveEditorInsertionTarget(staleTarget)
      const firstInserted = helpers.insertIntoEditor('X', uploadTarget)

      editorC.focus()
      editorC.setSelectionRange(1, 1)
      editorC.dispatchEvent(new Event('select', { bubbles: true }))
      uploadTarget = helpers.resolveEditorInsertionTarget(uploadTarget)
      const secondInserted = helpers.insertIntoEditor('Y', uploadTarget)

      return {
        firstInserted,
        secondInserted,
        editorB: editorB.value,
        editorC: editorC.value
      }
    })

    expect(result).toEqual({
      firstInserted: true,
      secondInserted: true,
      editorB: 'xXYyz',
      editorC: '123'
    })
  })

  test('reacquires a unique strict editor when none is focused', async ({ page }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor-a" class="d-editor-input">abc</textarea>
        <textarea id="editor-b" class="d-editor-input">xyz</textarea>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as Window & { UploadEditorFocusTest: UploadEditorHelpers })
        .UploadEditorFocusTest
      const editorA = document.querySelector<HTMLTextAreaElement>('#editor-a')!
      const editorB = document.querySelector<HTMLTextAreaElement>('#editor-b')!

      editorA.focus()
      editorA.setSelectionRange(1, 1)
      editorA.dispatchEvent(new Event('select', { bubbles: true }))
      const staleTarget = helpers.captureEditorInsertionTarget()
      editorB.setSelectionRange(editorB.value.length, editorB.value.length)
      editorA.remove()

      const inserted = helpers.insertIntoEditor('MARKDOWN', staleTarget)
      return { inserted, editorB: editorB.value }
    })

    expect(result).toEqual({ inserted: true, editorB: 'xyzMARKDOWN' })
  })

  test('does not guess when several strict editors remain unfocused', async ({ page }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor-a" class="d-editor-input">abc</textarea>
        <textarea id="editor-b" class="d-editor-input">xyz</textarea>
        <textarea id="editor-c" class="d-editor-input">123</textarea>
        <textarea id="other-control">panel</textarea>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as Window & { UploadEditorFocusTest: UploadEditorHelpers })
        .UploadEditorFocusTest
      const editorA = document.querySelector<HTMLTextAreaElement>('#editor-a')!
      const editorB = document.querySelector<HTMLTextAreaElement>('#editor-b')!
      const editorC = document.querySelector<HTMLTextAreaElement>('#editor-c')!
      const otherControl = document.querySelector<HTMLTextAreaElement>('#other-control')!

      editorA.focus()
      editorA.setSelectionRange(1, 1)
      editorA.dispatchEvent(new Event('select', { bubbles: true }))
      const staleTarget = helpers.captureEditorInsertionTarget()
      editorA.remove()
      otherControl.focus()

      const inserted = helpers.insertIntoEditor('DO-NOT-GUESS', staleTarget)
      return {
        inserted,
        editorB: editorB.value,
        editorC: editorC.value,
        otherControl: otherControl.value
      }
    })

    expect(result).toEqual({
      inserted: false,
      editorB: 'xyz',
      editorC: '123',
      otherControl: 'panel'
    })
  })

  test('reacquireEditorInsertionTarget restores DOM focus and caret for textarea and ProseMirror', async ({
    page
  }) => {
    await loadEditorHelpers(
      page,
      `
        <textarea id="editor-a" class="d-editor-input">hello world</textarea>
        <div class="ProseMirror-container">
          <div id="pm-editor" contenteditable="true" translate="no" class="ProseMirror d-editor-input"><p>alpha beta</p></div>
        </div>
        <button id="other-btn" type="button">other</button>
      `
    )

    const result = await page.evaluate(() => {
      const helpers = (window as Window & { UploadEditorFocusTest: UploadEditorHelpers })
        .UploadEditorFocusTest
      const textarea = document.querySelector<HTMLTextAreaElement>('#editor-a')!
      const pmEditor = document.querySelector<HTMLElement>('#pm-editor')!
      const otherBtn = document.querySelector<HTMLButtonElement>('#other-btn')!

      // Multiple unfocused editors initially -> returns null
      const initialTarget = helpers.reacquireEditorInsertionTarget()

      // Focus textarea at offset 6, then blur to other button
      textarea.focus()
      textarea.setSelectionRange(6, 6)
      textarea.dispatchEvent(new Event('select', { bubbles: true }))
      otherBtn.focus()

      const textareaTarget = helpers.reacquireEditorInsertionTarget()
      const textareaFocused = document.activeElement === textarea
      const textareaCaret = textarea.selectionStart

      // Switch to ProseMirror at offset 5, then blur to other button
      pmEditor.focus()
      const pmRange = document.createRange()
      pmRange.setStart(pmEditor.querySelector('p')!.firstChild!, 5)
      pmRange.collapse(true)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(pmRange)
      document.dispatchEvent(new Event('selectionchange'))
      otherBtn.focus()
      selection.removeAllRanges()

      const pmTarget = helpers.reacquireEditorInsertionTarget()
      const pmFocused =
        document.activeElement === pmEditor || pmEditor.contains(document.activeElement)
      const restoredRange = selection.rangeCount ? selection.getRangeAt(0) : null
      const pmCaretOffset =
        restoredRange && pmEditor.contains(restoredRange.startContainer)
          ? restoredRange.startOffset
          : -1

      return {
        initialTarget,
        textareaHasTarget: Boolean(textareaTarget),
        textareaFocused,
        textareaCaret,
        pmHasTarget: Boolean(pmTarget),
        pmFocused,
        pmCaretOffset
      }
    })

    expect(result).toEqual({
      initialTarget: null,
      textareaHasTarget: true,
      textareaFocused: true,
      textareaCaret: 6,
      pmHasTarget: true,
      pmFocused: true,
      pmCaretOffset: 5
    })
  })
})

const dialogAssetDirectory = path.resolve('dist/test-assets-upload-dialog')
const dialogAssetName = 'upload-dialog-refocus.iife.js'

test.describe('upload dialog header refocus button', () => {
  test.describe.configure({ mode: 'serial' })

  test.beforeAll(async () => {
    await fs.rm(dialogAssetDirectory, { recursive: true, force: true })
    await build({
      configFile: false,
      logLevel: 'silent',
      publicDir: false,
      resolve: {
        alias: {
          '@': path.resolve('src')
        }
      },
      build: {
        target: 'es2020',
        minify: false,
        sourcemap: false,
        emptyOutDir: true,
        outDir: dialogAssetDirectory,
        lib: {
          entry: path.resolve('src/content/utils/upload/ui.ts'),
          name: 'UploadDialogUiTest',
          formats: ['iife'],
          fileName: () => dialogAssetName
        }
      }
    })
  })

  test('renders top refocus button and reacquires editor focus + updates insertion target', async ({
    page
  }) => {
    await page.goto('about:blank')
    await page.setContent(`
      <textarea id="editor-a" class="d-editor-input">first</textarea>
      <textarea id="editor-b" class="d-editor-input">hello world</textarea>
    `)
    await page.addScriptTag({ path: path.join(dialogAssetDirectory, dialogAssetName) })

    await page.evaluate(() => {
      // Open dialog without focusing either editor first so initial editorTarget is null.
      void (window as any).UploadDialogUiTest.showImageUploadDialog('composer')
    })

    const refocusBtn = page.locator('.drag-drop-upload-panel button.upload-refocus-btn')
    await expect(refocusBtn).toBeVisible()
    await expect(refocusBtn).toContainText('重新获取焦点')

    // Clicking refocus when multiple editors exist and none was focused shows error toast
    await refocusBtn.click()
    await expect(page.locator('#emoji-ext-toast-container')).toContainText('未找到可用的输入框')

    // Click into editor-b and place caret at offset 6, then click the top refocus button
    await page.evaluate(() => {
      const editorB = document.querySelector<HTMLTextAreaElement>('#editor-b')!
      editorB.focus()
      editorB.setSelectionRange(6, 6)
      editorB.dispatchEvent(new Event('select', { bubbles: true }))
    })

    await refocusBtn.click()

    await expect(page.locator('#editor-b')).toBeFocused()
    expect(
      await page.locator('#editor-b').evaluate(el => (el as HTMLTextAreaElement).selectionStart)
    ).toBe(6)
    await expect(page.locator('#emoji-ext-toast-container')).toContainText('已重新获取输入焦点')

    // Close the dialog cleanly
    await page.locator('.drag-drop-upload-panel button', { hasText: '✕' }).click()
    await expect(page.locator('.drag-drop-upload-panel')).toHaveCount(0)
  })
})
