// editor.ts - 负责把选中的表情插入到编辑器

import { cachedState } from '../../data/state'
import { DQS } from '../../utils/dom/createEl'

import { uploadThroughDiscourseRoute } from './nativeUpload'

import { buildMarkdownImage, getEmojiShortUrl, shouldUseShortUrl } from '@/utils/emojiMarkdown'
import type { Emoji } from '@/types/type'
import { fetchTenorMediaAsBlob } from '@/utils/tenor'

export type PickerContext = 'chat' | 'composer'

function getSafeEmojiSource(emoji: {
  url?: string
  short_url?: string | null
  short_path?: string | null
}) {
  const hostname = window.location.hostname
  return {
    url: emoji.url,
    short_url: shouldUseShortUrl(emoji, hostname) ? getEmojiShortUrl(emoji) : null
  }
}

/**
 * 判断当前是否处于 Discourse 聊天编辑器（chat composer）中。
 */
function isChatComposerActive(): boolean {
  return Boolean(
    DQS('.chat-composer:not([hidden])') ||
    DQS('.chat-composer__inner-container:not([hidden])') ||
    DQS('#channel-composer') ||
    DQS('.chat-composer__input') ||
    DQS('textarea.chat-composer__input')
  )
}

function getEmojiFileExtension(url: string, contentType: string): string {
  const match = url.match(/\.(png|jpe?g|gif|webp|avif|svg|apng|bmp)(?:$|[?#])/i)
  if (match) return match[1].toLowerCase()
  if (contentType.includes('png')) return 'png'
  if (contentType.includes('jpeg') || contentType.includes('jpg')) return 'jpg'
  if (contentType.includes('gif')) return 'gif'
  if (contentType.includes('webp')) return 'webp'
  if (contentType.includes('svg')) return 'svg'
  return 'png'
}

/**
 * 聊天编辑器：把表情图片交给 Discourse 原生聊天上传机制
 * （#channel-file-uploader -> Uppy chat-composer 上传，显示原生预览），
 * 而不是往文本框里插入 markdown/HTML。
 */
async function insertEmojiIntoChat(emoji: Emoji): Promise<boolean> {
  try {
    const sourceUrl = emoji.url || emoji.displayUrl
    if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) return false

    const { blob, contentType } = await fetchTenorMediaAsBlob(sourceUrl)
    if (!blob || blob.size === 0) return false

    const safeName =
      (emoji.name || 'emoji').replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 64) || 'emoji'
    const filename = `${safeName}.${getEmojiFileExtension(sourceUrl, contentType)}`
    const file = new File([blob], filename, { type: contentType })

    const attempt = await uploadThroughDiscourseRoute(file, 'chat')
    return attempt.status === 'delegated' || attempt.status === 'uploaded'
  } catch (e) {
    console.warn('[Emoji] 聊天原生图片上传失败，回退为文本插入', e)
    return false
  }
}

type EditorTarget =
  | { kind: 'textarea'; element: HTMLTextAreaElement }
  | { kind: 'prosemirror'; element: HTMLElement }
  | { kind: 'contenteditable'; element: HTMLElement }

function queryTextarea(selectors: string[]): HTMLTextAreaElement | null {
  for (const selector of selectors) {
    const el = DQS(selector)
    if (el instanceof HTMLTextAreaElement) {
      return el
    }
  }
  return null
}

function queryHtmlElement(selectors: string[]): HTMLElement | null {
  for (const selector of selectors) {
    const el = DQS(selector)
    if (el instanceof HTMLElement) {
      return el
    }
  }
  return null
}

function findEditorTarget(context: PickerContext): EditorTarget | null {
  if (context === 'chat') {
    const chatTextarea = queryTextarea([
      'textarea#channel-composer',
      'textarea.chat-composer__input'
    ])
    if (chatTextarea) return { kind: 'textarea', element: chatTextarea }

    const chatProseMirror = queryHtmlElement([
      '.ProseMirror.chat-composer__input[contenteditable="true"]',
      '#channel-composer.ProseMirror[contenteditable="true"]',
      '.ProseMirror.chat-composer__input'
    ])
    if (chatProseMirror) return { kind: 'prosemirror', element: chatProseMirror }

    const chatEditable = queryHtmlElement([
      '.chat-composer__input[contenteditable="true"]',
      '#channel-composer[contenteditable="true"]'
    ])
    if (chatEditable) return { kind: 'contenteditable', element: chatEditable }
  }

  const standardTextarea = queryTextarea([
    'textarea.d-editor-input',
    'textarea.ember-text-area',
    'textarea#channel-composer',
    'textarea.chat-composer__input'
  ])
  if (standardTextarea) return { kind: 'textarea', element: standardTextarea }

  const proseMirror = queryHtmlElement([
    '.ProseMirror.d-editor-input[contenteditable="true"]',
    '.ProseMirror.d-editor-input',
    '.ProseMirror.chat-composer__input[contenteditable="true"]',
    '#channel-composer.ProseMirror[contenteditable="true"]'
  ])
  if (proseMirror) return { kind: 'prosemirror', element: proseMirror }

  const contentEditable = queryHtmlElement(['[contenteditable="true"]'])
  if (contentEditable) return { kind: 'contenteditable', element: contentEditable }

  return null
}

function ensureSelectionInside(el: HTMLElement): Selection | null {
  el.focus()
  const selection = window.getSelection()
  if (!selection) return null
  const hasInsideRange =
    selection.rangeCount > 0 && el.contains(selection.getRangeAt(0).startContainer)
  if (!hasInsideRange) {
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  return selection
}

function insertPlainTextIntoRichEditor(el: HTMLElement, text: string, isProseMirror: boolean) {
  const selection = ensureSelectionInside(el)
  if (isProseMirror) {
    try {
      document.dispatchEvent(new Event('selectionchange'))
      const dt = new DataTransfer()
      dt.setData('text/plain', text)
      const paste = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true
      })
      el.dispatchEvent(paste)
      if (paste.defaultPrevented) return
    } catch {
      // Fall through to execCommand / Range insertion
    }
    try {
      if (document.execCommand('insertText', false, text)) return
    } catch {
      // Fall through to Range insertion
    }
  }

  const textNode = document.createTextNode(text)
  if (selection && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0)
    range.deleteContents()
    range.insertNode(textNode)
    range.setStartAfter(textNode)
    range.setEndAfter(textNode)
    selection.removeAllRanges()
    selection.addRange(range)
  } else {
    el.appendChild(textNode)
  }
  el.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }))
}

export async function insertEmojiIntoEditor(emoji: Emoji, context?: PickerContext) {
  const em = emoji
  const resolvedContext = context ?? (isChatComposerActive() ? 'chat' : 'composer')

  // Add emoji to favorites automatically
  try {
    chrome.runtime.sendMessage({
      type: 'ADD_TO_FAVORITES',
      payload: {
        emoji: emoji
      }
    })
  } catch (_e) {
    // Some environments may not support promise-based sendMessage
    try {
      ;(chrome as any).runtime.sendMessage({
        type: 'ADD_TO_FAVORITES',
        payload: {
          emoji
        }
      })
    } catch (_ignored) {
      void _ignored
    }
    void _e
  }

  // If emoji has customOutput configured, use it directly
  if (em.customOutput && em.customOutput.trim()) {
    const customText = em.customOutput
    const target = findEditorTarget(resolvedContext)

    if (!target) {
      console.warn('找不到输入框')
      return
    }

    // Insert custom output text
    if (target.kind === 'textarea') {
      const textArea = target.element
      const startPos = textArea.selectionStart
      const endPos = textArea.selectionEnd
      textArea.value =
        textArea.value.substring(0, startPos) +
        customText +
        textArea.value.substring(endPos, textArea.value.length)

      textArea.selectionStart = textArea.selectionEnd = startPos + customText.length
      textArea.focus()
      textArea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }))
    } else {
      insertPlainTextIntoRichEditor(target.element, customText, target.kind === 'prosemirror')
    }

    return
  }

  // 聊天编辑器：优先走 Discourse 原生聊天图片上传机制
  if (resolvedContext === 'chat' && em.url) {
    const uploaded = await insertEmojiIntoChat(em)
    if (uploaded) return
    // 原生上传不可用时，回退为下面的文本插入
  }

  const target = findEditorTarget(resolvedContext)
  if (!target) {
    console.warn('找不到输入框')
    return
  }

  const match = em.url?.match(/_(\d{3,})x(\d{3,})\./)
  let width = '500'
  let height = '500'
  if (match) {
    width = match[1]
    height = match[2]
  } else if (em.width && em.height) {
    width = em.width.toString()
    height = em.height.toString()
  }

  const scale = (cachedState && cachedState.settings && cachedState.settings.imageScale) || 30
  const outputFormat =
    (cachedState && cachedState.settings && cachedState.settings.outputFormat) || 'markdown'

  if (target.kind === 'textarea') {
    const textArea = target.element
    let emojiText = ''

    if (em.customOutput) {
      emojiText = em.customOutput
    } else if (outputFormat === 'html') {
      // HTML 格式输出
      const pixelWidth = Math.max(1, Math.round(Number(width) * (scale / 100)))
      const pixelHeight = Math.max(1, Math.round(Number(height) * (scale / 100)))
      emojiText = `<img src="${em.url}" title=":${em.name}:" class="emoji only-emoji" alt=":${em.name}:" loading="lazy" width="${pixelWidth}" height="${pixelHeight}" style="aspect-ratio: ${pixelWidth} / ${pixelHeight};"> `
    } else {
      // 默认 Markdown 格式输出
      emojiText = `${buildMarkdownImage(`${em.name}|${width}x${height},${scale}%`, getSafeEmojiSource(em))} `
    }

    const startPos = textArea.selectionStart
    const endPos = textArea.selectionEnd
    textArea.value =
      textArea.value.substring(0, startPos) +
      emojiText +
      textArea.value.substring(endPos, textArea.value.length)

    textArea.selectionStart = textArea.selectionEnd = startPos + emojiText.length
    textArea.focus()

    const event = new Event('input', { bubbles: true, cancelable: true })
    textArea.dispatchEvent(event)
  } else if (target.kind === 'prosemirror') {
    const richEle = target.element
    const numericWidth = Number(width) || 500
    const pixelWidth = Math.max(1, Math.round(numericWidth * (scale / 100)))
    const imgTemplate = `<img src="${em.url}" alt="${em.name}" width="${width}" height="${height}" data-scale="${scale}" style="width: ${pixelWidth}px">`

    ensureSelectionInside(richEle)
    try {
      const dt = new DataTransfer()
      dt.setData('text/html', imgTemplate)
      const evt = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true
      })
      richEle.dispatchEvent(evt)
    } catch (_e) {
      try {
        document.execCommand('insertHTML', false, imgTemplate)
      } catch (e) {
        console.warn('无法向富文本编辑器中插入表情', e)
      }
      void _e
    }
  } else {
    const contentEditable = target.element
    // Insert into a generic contenteditable. If the format is HTML, insert
    // an <img>; otherwise append a markdown-like text node.
    try {
      if (outputFormat === 'html') {
        const numericWidth = Number(width) || 500
        const pixelWidth = Math.max(1, Math.round(numericWidth * (scale / 100)))
        const imgTemplate = `<img src="${em.url}" alt="${em.name}" width="${width}" height="${height}" data-scale="${scale}" style="width: ${pixelWidth}px"> `
        // Use the Selection/Range API to insert HTML
        const sel = ensureSelectionInside(contentEditable)
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0)
          const frag = document.createRange().createContextualFragment(imgTemplate)
          range.deleteContents()
          range.insertNode(frag)
          // Move caret after inserted node
          range.collapse(false)
          sel.removeAllRanges()
          sel.addRange(range)
        } else {
          contentEditable.insertAdjacentHTML('beforeend', imgTemplate)
        }
        contentEditable.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }))
      } else {
        const emojiText = `${buildMarkdownImage(`${em.name}|${width}x${height},${scale}%`, getSafeEmojiSource(em))} `
        insertPlainTextIntoRichEditor(contentEditable, emojiText, false)
      }
    } catch (e) {
      console.warn('无法向 contenteditable 插入表情', e)
    }
  }
}
