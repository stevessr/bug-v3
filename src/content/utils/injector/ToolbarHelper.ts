/**
 * ToolbarHelper - 工具栏查找和管理
 * 负责查找不同平台的工具栏元素
 */

import { DQSA, DQS } from '../dom/createEl'

// 不同上下文的工具栏选择器
const STANDARD_TOOLBAR_SELECTOR = '.d-editor-button-bar' // 标准编辑器工具栏
const CHAT_COMPOSER_INNER_SELECTOR = '.chat-composer__inner-container' // 聊天编辑器
const CHAT_COMPOSER_INPUT_ROW_SELECTOR = '.chat-composer__input-row' // 新版聊天编辑器输入行

function resolveChatToolbarContainer(toolbar: Element): Element {
  if (toolbar.classList.contains('chat-composer__input-row')) {
    return toolbar
  }
  return toolbar.querySelector(CHAT_COMPOSER_INPUT_ROW_SELECTOR) || toolbar
}

export class ToolbarHelper {
  /**
   * 查找第一个可用的工具栏
   */
  findToolbar(): Element | null {
    const standardToolbar = DQS(STANDARD_TOOLBAR_SELECTOR)
    if (standardToolbar) {
      return standardToolbar
    }

    const chatInner = DQS(CHAT_COMPOSER_INNER_SELECTOR)
    if (chatInner) {
      return resolveChatToolbarContainer(chatInner)
    }

    const chatRow = DQS(CHAT_COMPOSER_INPUT_ROW_SELECTOR)
    if (chatRow) {
      return chatRow
    }

    return null
  }

  /**
   * 查找所有工具栏
   */
  findAllToolbars(): Element[] {
    const toolbars: Element[] = []
    const seen = new Set<Element>()
    const pushUnique = (el: Element) => {
      if (!seen.has(el)) {
        seen.add(el)
        toolbars.push(el)
      }
    }

    for (const el of Array.from(DQSA(STANDARD_TOOLBAR_SELECTOR))) {
      pushUnique(el)
    }

    for (const chatInner of Array.from(DQSA(CHAT_COMPOSER_INNER_SELECTOR))) {
      pushUnique(resolveChatToolbarContainer(chatInner))
    }

    for (const chatRow of Array.from(DQSA(CHAT_COMPOSER_INPUT_ROW_SELECTOR))) {
      pushUnique(chatRow)
    }

    return toolbars
  }

  /**
   * 检查工具栏是否存在
   */
  hasToolbar(): boolean {
    return this.findToolbar() !== null
  }

  /**
   * 等待工具栏出现
   */
  async waitForToolbar(timeout = 5000): Promise<Element | null> {
    const startTime = Date.now()

    while (Date.now() - startTime < timeout) {
      const toolbar = this.findToolbar()
      if (toolbar) return toolbar

      await new Promise(resolve => setTimeout(resolve, 100))
    }

    return null
  }
}

// 导出单例
export const toolbarHelper = new ToolbarHelper()

// 导出兼容函数
export const findToolbar = () => toolbarHelper.findToolbar()
export const findAllToolbars = () => toolbarHelper.findAllToolbars()
