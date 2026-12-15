// color-suggestions.ts - 在编辑输入 `[co` 时显示 `[color=...][/color]` 颜色自动补全菜单
// 结构与 callout-suggestions.ts 一致（document 捕获阶段 input/keydown 监听 + 光标镜像定位）。
// 功能：
//  - 补全菜单展示经典颜色色块（名称 + 中文 + 当前格式值）
//  - 「快捷插入」默认给出常用经典颜色色块，点击即插入
//  - 最近使用颜色记录（去重，上限 100，chrome.storage.local 持久化）
//  - 调色盘（原生 input[type=color]）、屏幕取色（EyeDropper API，支持时显示）
//  - HEX / RGB / HSL 插入格式切换（随最近使用一起持久化）

import { ESI } from '@/content/utils/injectCustomCss'
import { createE, DOA, DEBI, DAEL } from '@/content/utils/dom/createEl'
import { CLASSIC_COLORS, QUICK_INSERT_HEXES, MAX_RECENT_COLORS } from '@/content/data/colors'
import type { ClassicColor } from '@/content/data/colors'

type ColorFormat = 'hex' | 'rgb' | 'hsl'

// textarea（话题编辑器 / 聊天输入框）或 ProseMirror 编辑器
type EditorEl = HTMLTextAreaElement | HTMLElement

const STORAGE_KEY = 'emoji_ext_color_suggestions_v1'
const BOX_ID = 'color-suggestion-box'
const STYLES_ID = 'color-suggestion-styles'
const MIRROR_ID = 'color-suggestion-caret-mirror'
const COLOR_TRIGGER_PREFIX = 'co'

let recentColors: string[] = []
let currentFormat: ColorFormat = 'hex'

let suggestionBox: HTMLDivElement | null = null
let isBoxVisible = false
let navItems: HTMLElement[] = []
// 菜单内全部可交互元素（格式按钮 / 色块 / 颜色行 / 工具按钮），按 DOM 顺序用于焦点遍历
let navSequence: HTMLElement[] = []
let activeIndex = 0
let activeEditor: EditorEl | null = null
let lastKeyword = ''
interface SavedColorInsertion {
  editor: EditorEl
  textareaStart?: number
  textareaEnd?: number
  proseMirrorRange?: Range
}

let savedColorInsertion: SavedColorInsertion | null = null
let paletteInput: HTMLInputElement | null = null
let palettePanel: HTMLDivElement | null = null

// ------------------------- 颜色转换 -------------------------

// '#abc' / '#aabbcc' -> [r,g,b]，非法返回 null
function parseHex(input: string): [number, number, number] | null {
  let h = String(input ?? '')
    .trim()
    .toLowerCase()
  if (!h.startsWith('#')) return null
  h = h.slice(1)
  if (/^[0-9a-f]{3}$/.test(h)) {
    h = h
      .split('')
      .map(ch => ch + ch)
      .join('')
  } else if (!/^[0-9a-f]{6}$/.test(h)) {
    return null
  }
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255
  g /= 255
  b /= 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0)
        break
      case g:
        h = (b - r) / d + 2
        break
      default:
        h = (r - g) / d + 4
    }
    h *= 60
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)]
}

// 任意 hex 输入规范化为小写 '#rrggbb'，非法返回 null
function normalizeToHex(input: string): string | null {
  const rgb = parseHex(input)
  if (!rgb) return null
  let out = '#'
  for (const v of rgb) {
    out += v.toString(16).padStart(2, '0')
  }
  return out
}

// 按当前格式把 hex 转为插入用字符串：#rrggbb | rgb(r, g, b) | hsl(h, s%, l%)
function formatColor(hex: string, fmt: ColorFormat): string {
  const norm = normalizeToHex(hex) ?? '#000000'
  const rgb = parseHex(norm) ?? [0, 0, 0]
  if (fmt === 'rgb') {
    return `rgb(${rgb.join(', ')})`
  }
  if (fmt === 'hsl') {
    const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2])
    return `hsl(${h}, ${s}%, ${l}%)`
  }
  return norm
}

// ------------------------- 状态持久化 -------------------------

interface StoredColorState {
  colors?: unknown
  format?: unknown
}

function isStoredColorState(value: unknown): value is StoredColorState {
  return typeof value === 'object' && value !== null
}

function hydrate(raw: StoredColorState | null) {
  if (raw && Array.isArray(raw.colors)) {
    recentColors = (raw.colors as unknown[])
      .map(c => (typeof c === 'string' ? normalizeToHex(c) : null))
      .filter((c): c is string => !!c)
      .slice(0, MAX_RECENT_COLORS)
  }
  if (raw && (raw.format === 'hex' || raw.format === 'rgb' || raw.format === 'hsl')) {
    currentFormat = raw.format
  }
}

async function loadState() {
  const chromeAPI = window.chrome
  if (chromeAPI?.storage?.local) {
    try {
      const res: unknown = await chromeAPI.storage.local.get(STORAGE_KEY)
      const record = isRecordOfStringKey(res) ? res[STORAGE_KEY] : undefined
      hydrate(isStoredColorState(record) ? record : null)
      return
    } catch {
      // 读取失败则回退到 localStorage
    }
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      hydrate(isStoredColorState(parsed) ? parsed : null)
    }
  } catch {
    // ignore
  }
}

function isRecordOfStringKey(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function persistState() {
  const payload = { colors: recentColors, format: currentFormat }
  const chromeAPI = window.chrome
  if (chromeAPI?.storage?.local) {
    try {
      void chromeAPI.storage.local.set({ [STORAGE_KEY]: payload })
      return
    } catch {
      // 写入失败则回退到 localStorage
    }
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // ignore
  }
}

function recordRecent(hex: string) {
  const norm = normalizeToHex(hex)
  if (!norm) return
  recentColors = [norm, ...recentColors.filter(c => c !== norm)].slice(0, MAX_RECENT_COLORS)
  persistState()
}

// ------------------------- 触发检测 -------------------------

// 光标前的文本匹配 `[coxxx`（仅字母，且必须以 co 开头）时触发。
// 返回 start = 左括号在文本中的下标，keyword = 前缀 co 之后的过滤关键字。
// 半角/全角左括号都支持，方便中文输入法下直接使用。
function matchColorTrigger(before: string, pos: number): { start: number; keyword: string } | null {
  if (before.length < 3) return null
  const lastCode = before.charCodeAt(before.length - 1)
  // 末位必须是 ASCII 字母（A-Z 或 a-z），否则不可能匹配 [co...
  if (!((lastCode >= 65 && lastCode <= 90) || (lastCode >= 97 && lastCode <= 122))) {
    return null
  }
  const m = before.match(/[［【[]([a-zA-Z]{1,10})$/)
  if (!m) return null
  const token = m[1].toLowerCase()
  if (!token.startsWith(COLOR_TRIGGER_PREFIX)) return null
  return { start: pos - m[0].length, keyword: token.slice(COLOR_TRIGGER_PREFIX.length) }
}

// 找到光标所在的 `[color=...]` 起始标签（要求标签之后、光标之前存在对应的 `[/color]`）。
// 返回标签在文本中的区间，用于把"再插入一层颜色"改成"修改当前颜色"。
function findEnclosingColorTag(text: string, pos: number): { start: number; end: number } | null {
  const tagPattern = /\[color=[^\]]*\]/gi
  let match: RegExpExecArray | null
  let found: { start: number; end: number } | null = null
  while ((match = tagPattern.exec(text))) {
    const start = match.index
    const end = start + match[0].length
    if (end > pos) break
    if (text.indexOf('[/color]', Math.max(end, pos)) === -1) continue
    found = { start, end }
  }
  return found
}

function getColorTriggerFromProseMirror(
  editor: HTMLElement
): { start: number; keyword: string } | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!range.collapsed || !editor.contains(range.commonAncestorContainer)) return null
  // 快速路径：当光标位于文本节点内且紧邻字符不是 ASCII 字母时，无需创建 Range 或遍历祖先
  if (range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
    const text = range.startContainer.nodeValue || ''
    const code = text.charCodeAt(range.startOffset - 1)
    if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122))) {
      return null
    }
  }
  const block = proseBlockFor(range, editor)
  // 代码块里的 [co 只是普通文本，不弹补全
  if (block.closest('pre') || block.closest('code')) return null
  const prefix = blockPrefix(block, range)
  if (prefix === null) return null
  return matchColorTrigger(prefix, prefix.length)
}

// ------------------------- 颜色过滤 -------------------------

function filterClassicColors(keyword: string): ClassicColor[] {
  if (!keyword) return CLASSIC_COLORS.slice()
  const kw = keyword.toLowerCase()
  const starts = CLASSIC_COLORS.filter(c => c.name.toLowerCase().startsWith(kw))
  const contains = CLASSIC_COLORS.filter(
    c => !c.name.toLowerCase().startsWith(kw) && c.name.toLowerCase().includes(kw)
  )
  return [...starts, ...contains]
}

// ------------------------- 插入 -------------------------

interface ColorEdit {
  start: number
  end: number
  text: string
  caret: number
}

// 计算一次颜色插入：
//  - 光标位于已有 [color=...] 标签内：只替换起始标签，避免嵌套出新的颜色
//  - 存在选区：用颜色标签包裹选区
//  - 其余情况：插入一对空标签，光标落在两个标签之间
function buildColorEdit(
  fullText: string,
  selectionText: string,
  caretOffset: number,
  value: string
): ColorEdit {
  const open = `[color=${value}]`
  const close = '[/color]'
  const prefix = fullText.slice(0, caretOffset)
  const trigger = matchColorTrigger(prefix, caretOffset)
  // 结束标签在光标之后，必须在完整文本里查找
  const enclosing = findEnclosingColorTag(fullText, caretOffset)

  if (enclosing) {
    // 保留标签内已经输入的内容，只替换起始标签并清掉刚输入的触发词
    const tailStart = trigger ? trigger.start : caretOffset
    const preserved = prefix.slice(enclosing.end, tailStart)
    const text = open + preserved
    return {
      start: enclosing.start,
      end: caretOffset,
      text,
      caret: enclosing.start + text.length
    }
  }

  const start = trigger ? trigger.start : caretOffset
  if (selectionText) {
    const text = open + selectionText + close
    return { start, end: caretOffset + selectionText.length, text, caret: start + text.length }
  }
  const text = open + close
  return { start, end: caretOffset, text, caret: start + open.length }
}

function replaceTextareaRange(
  el: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string
): boolean {
  el.focus()
  el.setSelectionRange(start, end)
  // execCommand 会写入浏览器原生撤销栈；不可用时退回 setRangeText。
  const applied = document.execCommand(text ? 'insertText' : 'delete', false, text)
  if (!applied) {
    el.setRangeText(text, start, end, 'end')
    el.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })
    )
  }
  return true
}

function applyToTextarea(el: HTMLTextAreaElement, value: string): boolean {
  const pos = el.selectionStart ?? el.value.length
  const selectionEnd = el.selectionEnd ?? pos
  const selectionText = selectionEnd > pos ? el.value.slice(pos, selectionEnd) : ''
  const edit = buildColorEdit(el.value, selectionText, pos, value)
  replaceTextareaRange(el, edit.start, edit.end, edit.text)
  el.focus()
  el.setSelectionRange(edit.caret, edit.caret)
  return true
}

const PROSE_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, div'

function proseBlockFor(range: Range, editor: HTMLElement): HTMLElement {
  const container = range.startContainer
  const element =
    container.nodeType === Node.TEXT_NODE ? container.parentElement : (container as HTMLElement)
  const block = element?.closest<HTMLElement>(PROSE_BLOCK_SELECTOR)
  return block && editor.contains(block) ? block : editor
}

function blockPrefix(block: Element, range: Range): string | null {
  const prefixRange = document.createRange()
  prefixRange.selectNodeContents(block)
  try {
    prefixRange.setEnd(range.startContainer, range.startOffset)
  } catch {
    return null
  }
  return prefixRange.toString()
}

function offsetToPoint(root: Element, offset: number): { node: Node; offset: number } | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let remaining = offset
  let node = walker.nextNode()
  while (node) {
    const length = node.textContent?.length || 0
    if (remaining <= length) return { node, offset: remaining }
    remaining -= length
    node = walker.nextNode()
  }
  return null
}

function setProseSelection(range: Range, editor: HTMLElement) {
  const selection = window.getSelection()
  if (!selection) return
  selection.removeAllRanges()
  selection.addRange(range)
  editor.focus({ preventScroll: true })
  // ProseMirror 只通过 selectionchange 感知程序化选区变化
  document.dispatchEvent(new Event('selectionchange'))
}

function insertProseText(editor: HTMLElement, text: string): boolean {
  // 走 ProseMirror 自己的粘贴事务，保证撤销栈和编辑器状态一致
  const data = new DataTransfer()
  data.setData('text/plain', text)
  const paste = new ClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
    clipboardData: data
  })
  editor.dispatchEvent(paste)
  if (paste.defaultPrevented) return true
  return document.execCommand('insertText', false, text)
}

function applyToProseMirror(el: HTMLElement, value: string, savedRange?: Range): boolean {
  try {
    const selection = window.getSelection()
    if (!selection) return false
    const initial =
      savedRange?.cloneRange() ??
      (selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null)
    if (!initial || !el.contains(initial.commonAncestorContainer)) return false

    const block = proseBlockFor(initial, el)
    const prefix = blockPrefix(block, initial)
    if (prefix === null) return false
    const blockRange = document.createRange()
    blockRange.selectNodeContents(block)
    const selectionText = initial.collapsed ? '' : initial.toString()
    const edit = buildColorEdit(blockRange.toString(), selectionText, prefix.length, value)

    const startPoint = offsetToPoint(block, edit.start)
    const endPoint = offsetToPoint(block, edit.end)
    if (!startPoint || !endPoint) return false
    const workRange = document.createRange()
    workRange.setStart(startPoint.node, startPoint.offset)
    workRange.setEnd(endPoint.node, endPoint.offset)
    setProseSelection(workRange, el)
    if (!insertProseText(el, edit.text)) return false

    // 插入后 ProseMirror 可能重建文本节点，重新定位到标签中间
    const after = window.getSelection()
    if (!after || after.rangeCount === 0) return true
    const caretBlock = proseBlockFor(after.getRangeAt(0), el)
    const caretPoint = offsetToPoint(caretBlock, edit.caret)
    if (!caretPoint) return true
    const caretRange = document.createRange()
    caretRange.setStart(caretPoint.node, caretPoint.offset)
    caretRange.collapse(true)
    setProseSelection(caretRange, el)
    return true
  } catch (e) {
    console.error('[DiscourseOneClick] color completion (ProseMirror) failed', e)
    return false
  }
}

function saveColorInsertionPoint() {
  const editor = activeEditor
  if (!editor || !editor.isConnected) return

  if (editor instanceof HTMLTextAreaElement) {
    savedColorInsertion = {
      editor,
      textareaStart: editor.selectionStart ?? editor.value.length,
      textareaEnd: editor.selectionEnd ?? editor.value.length
    }
    return
  }

  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  if (!editor.contains(range.commonAncestorContainer)) return
  savedColorInsertion = { editor, proseMirrorRange: range.cloneRange() }
}

function restoreColorInsertionPoint(editor: EditorEl) {
  if (!savedColorInsertion || savedColorInsertion.editor !== editor) return
  if (editor instanceof HTMLTextAreaElement) {
    editor.focus()
    editor.setSelectionRange(
      savedColorInsertion.textareaStart ?? editor.value.length,
      savedColorInsertion.textareaEnd ?? editor.value.length
    )
  }
}

function insertColorFromHex(hex: string) {
  const norm = normalizeToHex(hex)
  if (!norm) return
  const editor = activeEditor
  if (!editor || !editor.isConnected) {
    hideSuggestionBox()
    return
  }
  restoreColorInsertionPoint(editor)
  const value = formatColor(norm, currentFormat)
  // hideSuggestionBox 会清空保存的插入点，先取出 ProseMirror 选区
  const savedRange = savedColorInsertion?.proseMirrorRange
  hideSuggestionBox()
  const inserted =
    editor instanceof HTMLTextAreaElement
      ? applyToTextarea(editor, value)
      : applyToProseMirror(editor, value, savedRange)
  if (!inserted) return
  editor.focus({ preventScroll: true })
  recordRecent(norm)
}

// ------------------------- 光标定位（镜像法） -------------------------

// 返回视口坐标系中的插入点位置
function getCaretXY(editor: EditorEl) {
  if (editor instanceof HTMLTextAreaElement) {
    const rect = editor.getBoundingClientRect()
    let mirror = DEBI(MIRROR_ID)
    if (!mirror) {
      mirror = createE('div', { id: MIRROR_ID })
      DOA(mirror)
    }
    const style = window.getComputedStyle(editor)
    const props = [
      'boxSizing',
      'fontFamily',
      'fontSize',
      'fontWeight',
      'letterSpacing',
      'lineHeight',
      'textTransform',
      'textAlign',
      'direction',
      'paddingTop',
      'paddingRight',
      'paddingBottom',
      'paddingLeft',
      'borderTopWidth',
      'borderRightWidth',
      'borderBottomWidth',
      'borderLeftWidth'
    ] as const
    // CSSStyleDeclaration 缺少字符串索引签名，这里统一按字符串键赋值
    const ms = mirror.style as unknown as Record<string, string>
    props.forEach(p => {
      ms[p] = style.getPropertyValue(p)
    })
    ms.position = 'absolute'
    ms.left = `${rect.left + window.scrollX}px`
    ms.top = `${rect.top + window.scrollY}px`
    ms.width = `${rect.width}px`
    ms.height = `${rect.height}px`
    ms.overflow = 'hidden'
    ms.visibility = 'hidden'
    ms.whiteSpace = 'pre-wrap'
    ms.wordWrap = 'break-word'

    mirror.textContent = editor.value.substring(0, editor.selectionEnd ?? 0)
    const span = createE('span')
    span.textContent = '​'
    mirror.appendChild(span)

    const spanRect = span.getBoundingClientRect()
    return { x: spanRect.left, y: spanRect.top, bottom: spanRect.bottom }
  }

  // ProseMirror：直接使用选区矩形
  const selection = window.getSelection()
  if (selection && selection.rangeCount > 0) {
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    if (rect.width || rect.height || rect.top || rect.left) {
      return { x: rect.left, y: rect.top, bottom: rect.bottom }
    }
  }
  const fallback = editor.getBoundingClientRect()
  return { x: fallback.left, y: fallback.top, bottom: fallback.bottom }
}

// ------------------------- 菜单 UI -------------------------

function injectStyles() {
  const css = `
    #${BOX_ID} {
      position: absolute;
      z-index: 99999;
      width: 300px;
      padding: 8px;
      background-color: var(--secondary, #fff);
      color: var(--primary-high, #222);
      border: 1px solid var(--primary-low-mid, #ccc);
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
      font-size: 13px;
      display: none;
      user-select: none;
      /* 空白区域对点击穿透，避免菜单悬浮遮挡下方编辑器导致无法点击 */
      pointer-events: none;
    }
    #${BOX_ID} .cs-chips,
    #${BOX_ID} .cs-list,
    #${BOX_ID} .cs-format-btn,
    #${BOX_ID} .cs-tool,
    #${BOX_ID} .cs-palette-panel {
      pointer-events: auto;
    }

    #${BOX_ID} .cs-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 4px;
    }
    #${BOX_ID} .cs-title { font-weight: 600; }
    #${BOX_ID} .cs-formats {
      display: flex;
      border: 1px solid var(--primary-low-mid, #ddd);
      border-radius: 6px;
      overflow: hidden;
    }
    #${BOX_ID} .cs-format-btn {
      padding: 2px 8px;
      border: none;
      background: transparent;
      color: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    #${BOX_ID} .cs-format-btn.active {
      background: var(--tertiary, #0088cc);
      color: #fff;
    }
    #${BOX_ID} .cs-section-label {
      font-size: 11px;
      opacity: 0.65;
      margin: 6px 0 4px;
    }
    #${BOX_ID} .cs-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      max-height: 78px;
      overflow-y: auto;
    }
    #${BOX_ID} .cs-chip {
      width: 22px;
      height: 22px;
      padding: 0;
      border-radius: 5px;
      border: 1px solid rgba(128, 128, 128, 0.45);
      cursor: pointer;
    }
    #${BOX_ID} .cs-list {
      max-height: 190px;
      overflow-y: auto;
    }
    #${BOX_ID} .cs-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 6px;
      border-radius: 6px;
      cursor: pointer;
      font-family: monospace;
      /* 行元素用 <button> 实现，保证键盘可聚焦/可激活 */
      width: 100%;
      background: none;
      border: none;
      color: inherit;
      text-align: left;
    }
    #${BOX_ID} .cs-swatch {
      width: 16px;
      height: 16px;
      border-radius: 4px;
      border: 1px solid rgba(128, 128, 128, 0.45);
      flex: none;
    }
    #${BOX_ID} .cs-name { white-space: nowrap; }
    #${BOX_ID} .cs-zh {
      margin-left: auto;
      font-family: sans-serif;
      font-size: 12px;
      opacity: 0.55;
      white-space: nowrap;
    }
    #${BOX_ID} .cs-val {
      font-size: 12px;
      opacity: 0.7;
      white-space: nowrap;
    }
    #${BOX_ID} .cs-item.active {
      outline: 2px solid var(--tertiary, #0088cc);
      outline-offset: -2px;
      background-color: var(--primary-low, #eee);
    }
    #${BOX_ID} .cs-footer {
      display: flex;
      gap: 6px;
      margin-top: 8px;
      padding-top: 6px;
      border-top: 1px solid var(--primary-low, #eee);
    }
    #${BOX_ID} .cs-item:focus-visible,
    #${BOX_ID} .cs-format-btn:focus-visible,
    #${BOX_ID} .cs-tool:focus-visible {
      outline: 2px solid var(--tertiary, #0088cc);
      outline-offset: -2px;
    }
    #${BOX_ID} .cs-tool {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 4px;
      border: 1px solid var(--primary-low-mid, #ddd);
      border-radius: 6px;
      background: var(--secondary, #fff);
      color: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    #${BOX_ID} .cs-tool:hover { background: var(--primary-low, #f0f0f0); }
    #${BOX_ID} .cs-palette-panel {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 8px;
      padding-top: 6px;
      border-top: 1px solid var(--primary-low, #eee);
      color: inherit;
      font-size: 12px;
    }

  `
  ESI(STYLES_ID, css)
}

function bindDelegatedMenuEvents(box: HTMLDivElement) {
  // 统一事件委托：仅在创建容器时注册一次，替代每次 renderMenu 为 300+ 颜色项逐一绑定监听器
  box.addEventListener('mousedown', e => {
    const target = e.target as Element | null
    if (target?.closest('.cs-format-btn, .cs-item, #cs-palette-btn, #cs-eyedropper-btn')) {
      e.preventDefault()
    }
  })

  box.addEventListener('click', e => {
    const target = e.target as Element | null
    if (!target) return

    const formatBtn = target.closest<HTMLButtonElement>('.cs-format-btn')
    if (formatBtn) {
      e.preventDefault()
      const fmt = formatBtn.dataset.fmt
      if (fmt !== 'hex' && fmt !== 'rgb' && fmt !== 'hsl') return
      currentFormat = fmt
      persistState()
      renderMenu(lastKeyword)
      updateActiveItem()
      // 键盘 Enter 激活时 DOM 已重建，恢复该按钮焦点以便继续纯键盘操作
      const again = box.querySelector<HTMLButtonElement>(`.cs-format-btn[data-fmt="${fmt}"]`)
      if (!document.activeElement || document.activeElement === document.body) again?.focus()
      return
    }

    const colorItem = target.closest<HTMLElement>('.cs-item')
    if (colorItem) {
      e.preventDefault()
      insertColorFromHex(colorItem.dataset.hex || '')
      return
    }

    if (target.closest('#cs-palette-btn')) {
      e.preventDefault()
      openPalette()
      return
    }

    if (target.closest('#cs-eyedropper-btn')) {
      e.preventDefault()
      openEyeDropper()
    }
  })
}

function createSuggestionBox() {
  if (suggestionBox) return
  suggestionBox = createE('div', { id: BOX_ID })
  suggestionBox.style.display = 'none'
  bindDelegatedMenuEvents(suggestionBox)
  DOA(suggestionBox)
  injectStyles()
}

function hideSuggestionBox() {
  if (!isBoxVisible && !palettePanel && !savedColorInsertion) return
  isBoxVisible = false
  if (suggestionBox) suggestionBox.style.display = 'none'
  palettePanel?.remove()
  palettePanel = null
  paletteInput = null
  savedColorInsertion = null
}

function updateActiveItem() {
  if (!suggestionBox) return
  navItems.forEach((it, idx) => {
    it.classList.toggle('active', idx === activeIndex)
    if (idx === activeIndex) it.scrollIntoView({ block: 'nearest' })
  })
}

// 生成一排颜色快捷块 HTML
function buildColorChips(hexes: string[]): string {
  let html = ''
  for (const hex of hexes) {
    html += `<button type="button" class="cs-chip cs-item" data-hex="${hex}" title="${hex}" style="background:${hex}"></button>`
  }
  return html
}

function buildFormatButtons(): string {
  const formats: ColorFormat[] = ['hex', 'rgb', 'hsl']
  let html = ''
  for (const f of formats) {
    const activeClass = f === currentFormat ? ' active' : ''
    html += `<button type="button" class="cs-format-btn${activeClass}" data-fmt="${f}">${f.toUpperCase()}</button>`
  }
  return html
}

function buildClassicRows(classic: ClassicColor[]): string {
  let html = ''
  for (const c of classic) {
    html += `<button type="button" class="cs-row cs-item" data-hex="${c.hex}"><span class="cs-swatch" style="background:${c.hex}"></span><span class="cs-name">${c.name}</span><span class="cs-zh">${c.zh}</span><span class="cs-val">${formatColor(c.hex, currentFormat)}</span></button>`
  }
  return html
}

function renderMenu(keyword: string) {
  if (!suggestionBox) return
  const classic = filterClassicColors(keyword)

  const recentSection =
    recentColors.length > 0
      ? `<div class="cs-section-label">最近使用 (${recentColors.length}/${MAX_RECENT_COLORS})</div><div class="cs-chips">${buildColorChips(recentColors)}</div>`
      : ''

  const eyeDropperSupported = Boolean(window.EyeDropper)
  const dropperButtonHtml = eyeDropperSupported
    ? '<button type="button" class="cs-tool" id="cs-eyedropper-btn">🎯 屏幕取色</button>'
    : ''

  suggestionBox.innerHTML = `
    <div class="cs-header">
      <span class="cs-title">🎨 颜色补全</span>
      <div class="cs-formats">${buildFormatButtons()}</div>
    </div>
    <div class="cs-section-label">快捷插入</div>
    <div class="cs-chips">${buildColorChips(QUICK_INSERT_HEXES)}</div>
    ${recentSection}
    <div class="cs-section-label">经典颜色</div>
    <div class="cs-list">${buildClassicRows(classic)}</div>
    <div class="cs-footer">
      <button type="button" class="cs-tool" id="cs-palette-btn">🎨 调色盘</button>
      ${dropperButtonHtml}
    </div>
  `

  navItems = Array.from(suggestionBox.querySelectorAll<HTMLElement>('.cs-item'))
  navSequence = Array.from(
    suggestionBox.querySelectorAll<HTMLElement>('.cs-format-btn, .cs-tool, .cs-item')
  )
  activeIndex = 0
}

function positionSuggestionBox(editor: EditorEl) {
  if (!suggestionBox) return
  // 先以隐藏可见方式渲染以便测量尺寸
  suggestionBox.style.visibility = 'hidden'
  suggestionBox.style.display = 'block'
  isBoxVisible = true
  const boxRect = suggestionBox.getBoundingClientRect()

  const caret = getCaretXY(editor)
  const margin = 6
  const viewportHeight = window.innerHeight
  const viewportWidth = window.innerWidth

  let top = caret.bottom + margin
  if (top + boxRect.height > viewportHeight - 8) {
    // 放不下则翻转到光标上方
    top = Math.max(8, caret.y - boxRect.height - margin)
  }
  const left = Math.min(Math.max(8, caret.x), Math.max(8, viewportWidth - boxRect.width - 8))

  // 转换为页面坐标定位（盒子挂在 body 下，position: absolute）
  suggestionBox.style.left = `${left + window.scrollX}px`
  suggestionBox.style.top = `${top + window.scrollY}px`
  suggestionBox.style.visibility = 'visible'
}

function showSuggestionBox(editor: EditorEl, keyword: string) {
  lastKeyword = keyword
  createSuggestionBox()
  renderMenu(keyword)
  if (navItems.length === 0) {
    hideSuggestionBox()
    return
  }
  positionSuggestionBox(editor)
  updateActiveItem()
}
// ------------------------- 调色盘 / 取色器 -------------------------

function ensurePaletteInput() {
  if (paletteInput?.isConnected) return
  if (!suggestionBox) return

  palettePanel = createE('div', { class: 'cs-palette-panel' })
  const label = createE('span', { text: '选择颜色' })
  paletteInput = createE('input', {
    type: 'color',
    attrs: { 'aria-label': '选择颜色' }
  })
  paletteInput.style.cssText = 'width:40px;height:28px;padding:0;border:0;cursor:pointer;'
  palettePanel.append(label, paletteInput)
  suggestionBox.appendChild(palettePanel)
  paletteInput.addEventListener('change', () => {
    const hex = normalizeToHex(paletteInput?.value || '')
    if (hex) insertColorFromHex(hex)
  })
}

function openPalette() {
  saveColorInsertionPoint()
  ensurePaletteInput()
  if (!paletteInput) return
  paletteInput.value = navItems[activeIndex]?.dataset.hex || '#ffffff'
  // 输入框保持真实可见；即使 showPicker() 不可用，页面内控件仍然可操作。
  try {
    paletteInput.showPicker()
  } catch {
    paletteInput.click()
  }
}

function openEyeDropper() {
  saveColorInsertionPoint()
  const EyeDropperCtor = window.EyeDropper
  if (!EyeDropperCtor) return
  new EyeDropperCtor()
    .open()
    .then(res => {
      const hex = normalizeToHex(res.sRGBHex || '')
      if (hex) insertColorFromHex(hex)
    })
    .catch(() => {
      savedColorInsertion = null
    })
}

// ------------------------- 事件处理 -------------------------

function handleInput(event: Event) {
  if ((event as InputEvent).isComposing) return
  const target = event.target as Element | null
  if (!target) return

  if (target instanceof HTMLTextAreaElement) {
    const pos = target.selectionStart || 0
    // 触发词最长 11 字符（[ + 10 字母），仅截取光标前 12 字符避免长文每次按键拷贝全文
    const tail = target.value.slice(Math.max(0, pos - 12), pos)
    const trig = matchColorTrigger(tail, pos)
    if (!trig) {
      hideSuggestionBox()
      return
    }
    activeEditor = target
    showSuggestionBox(target, trig.keyword)
  } else if (target instanceof HTMLElement && target.classList.contains('ProseMirror')) {
    const trig = getColorTriggerFromProseMirror(target)
    if (!trig) {
      hideSuggestionBox()
      return
    }
    activeEditor = target
    showSuggestionBox(target, trig.keyword)
  }
}

// 清除高亮（进入焦点模式后改由 :focus-visible 提示位置）
function clearHighlight() {
  if (!suggestionBox) return
  suggestionBox.querySelectorAll('.cs-item.active').forEach(el => {
    el.classList.remove('active')
  })
}

// 从编辑器进入菜单焦点模式：落在当前高亮项（↓）或最后一个元素（↑）
function enterMenuFocus(dir: 1 | -1) {
  if (navSequence.length === 0) return
  const cur = navItems[activeIndex]
  let idx = cur ? navSequence.indexOf(cur) : -1
  if (idx === -1) idx = dir === 1 ? 0 : navSequence.length - 1
  clearHighlight()
  navSequence[idx]?.focus()
}

// 在菜单内的可交互元素间移动真实 DOM 焦点
function moveMenuFocus(current: HTMLElement | null, dir: 1 | -1) {
  if (navSequence.length === 0) return
  const idx = current ? navSequence.indexOf(current) : -1
  if (idx === -1) return
  const next = (idx + dir + navSequence.length) % navSequence.length
  navSequence[next]?.focus()
}

function handleKeydown(event: KeyboardEvent) {
  if (!isBoxVisible || !suggestionBox) return
  const target = event.target as Element | null

  // --- 焦点在菜单内：↑/↓ 移动焦点，Esc 关闭并回到编辑器；Enter/Space/Tab 走原生按钮行为 ---
  if (target && suggestionBox.contains(target)) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      hideSuggestionBox()
      activeEditor?.focus()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      moveMenuFocus(
        target instanceof HTMLElement ? target : null,
        event.key === 'ArrowDown' ? 1 : -1
      )
    }
    return
  }

  // --- 焦点在编辑器：高亮导航；↓/↑ 同时把焦点移入菜单实现纯键盘操作 ---
  const focusedEditor =
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.classList.contains('ProseMirror'))
  if (!focusedEditor) return
  if (!['ArrowDown', 'ArrowUp', 'Tab', 'Enter', 'Escape'].includes(event.key)) return

  // 菜单打开期间拦截按键，避免 Enter 直接发送聊天消息等行为
  event.preventDefault()
  event.stopPropagation()

  switch (event.key) {
    case 'Escape':
      hideSuggestionBox()
      break
    case 'ArrowDown':
      enterMenuFocus(1)
      break
    case 'ArrowUp':
      enterMenuFocus(-1)
      break
    case 'Tab':
    case 'Enter': {
      const item = navItems[activeIndex]
      if (item) insertColorFromHex(item.dataset.hex || '')
      else hideSuggestionBox()
      break
    }
  }
}

// ------------------------- 初始化 -------------------------

export function initColorSuggestions() {
  try {
    void loadState()
    createSuggestionBox()
    DAEL('input', handleInput, true)
    DAEL('keydown', handleKeydown, true)
    DAEL(
      'click',
      (e: Event) => {
        if (!isBoxVisible) return
        const t = e.target as Element | null
        if (t && suggestionBox?.contains(t)) return
        if (t && t === paletteInput) return
        hideSuggestionBox()
      },
      true
    )
  } catch (e) {
    // 不要抛出错误影响页面其它逻辑
    console.error('initColorSuggestions failed', e)
  }
}
