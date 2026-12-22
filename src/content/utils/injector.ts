import type { PickerContext } from '../discourse/utils/editor'
import { cachedState } from '../data/state'

import { notify } from './ui'
import { createE, DQSA, DQS, DOA, DAEL, animateEnter, animateExit, ANIMATION_DURATION } from './dom'

// Different toolbar selectors for different contexts
const STANDARD_TOOLBAR_SELECTOR = '.d-editor-button-bar' // Standard editor toolbar (no [role] constraint for mobile compatibility)
const CHAT_COMPOSER_INNER_SELECTOR = '.chat-composer__inner-container' // Chat composer
const CHAT_COMPOSER_INPUT_ROW_SELECTOR = '.chat-composer__input-row' // Chat composer input row (modern Discourse)
const CHAT_NATIVE_EMOJI_TRIGGER_SELECTOR = [
  '.composer-picker-trigger:not(.emoji-extension-button)',
  '.emoji-picker-trigger:not(.emoji-extension-button)',
  '.chat-composer-button.--emoji:not(.emoji-extension-button)',
  '.chat-composer-button.-emoji:not(.emoji-extension-button)'
].join(', ')
const CHAT_FALLBACK_ANCHOR_SELECTOR = '.chat-composer-separator, .chat-composer-button__wrapper'

function isChatComposerToolbar(toolbar: Element): boolean {
  return (
    toolbar.classList.contains('chat-composer__inner-container') ||
    toolbar.classList.contains('chat-composer__input-row')
  )
}

function resolveChatToolbarContainer(toolbar: Element): Element {
  if (toolbar.classList.contains('chat-composer__input-row')) {
    return toolbar
  }
  return toolbar.querySelector(CHAT_COMPOSER_INPUT_ROW_SELECTOR) || toolbar
}

export function findToolbar(): Element | null {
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

export function findAllToolbars(): Element[] {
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

let currentPicker: HTMLElement | null = null
// 使用 AbortController 来管理事件监听器，解决泄漏问题
let clickOutsideController: AbortController | null = null
// 防止动画期间重复点击的锁
let isAnimating = false

function cleanupClickOutsideListener() {
  if (clickOutsideController) {
    clickOutsideController.abort()
    clickOutsideController = null
  }
}

function createClickOutsideHandler(button: HTMLElement) {
  return (e: Event) => {
    if (currentPicker && !currentPicker.contains(e.target as Node) && e.target !== button) {
      closeDesktopPicker()
    }
  }
}

function closeDesktopPicker(onComplete?: () => void) {
  if (!currentPicker || isAnimating) return

  isAnimating = true
  const pickerToClose = currentPicker
  // 立即重置状态，防止竞争条件
  currentPicker = null
  cleanupClickOutsideListener()

  // 调用 picker 的 cleanup 方法清理悬浮预览等资源
  if (typeof (pickerToClose as any).__cleanup === 'function') {
    ;(pickerToClose as any).__cleanup()
  }

  animateExit(pickerToClose, 'picker', () => {
    isAnimating = false
    onComplete?.()
  })
}

function closeMobilePicker(onComplete?: () => void) {
  if (!currentPicker || isAnimating) return

  isAnimating = true
  const pickerToClose = currentPicker
  // 立即重置状态，防止竞争条件
  currentPicker = null

  const modalContainer = DQS('.modal-container')
  if (modalContainer) {
    const backdrop = modalContainer.querySelector('.d-modal__backdrop') as HTMLElement | null
    if (backdrop) {
      animateExit(backdrop, 'backdrop')
    }
  }

  animateExit(pickerToClose, 'modal', () => {
    try {
      ;(pickerToClose as HTMLElement & { __cleanup?: () => void }).__cleanup?.()
    } catch {
      /* ignore cleanup errors */
    }
    isAnimating = false
    onComplete?.()
  })
}

async function injectDesktopPicker(button: HTMLElement, context: PickerContext = 'composer') {
  // 防止动画期间重复创建
  if (isAnimating) return

  const { createEmojiPicker } = await import('../discourse/utils/picker')
  currentPicker = await createEmojiPicker(false, context)
  const buttonRect = button.getBoundingClientRect()
  const pickerElement = currentPicker
  if (pickerElement) DOA(pickerElement)

  // Use adaptive positioning to keep picker inside viewport
  pickerElement.style.position = 'fixed'
  const margin = 8
  const vpWidth = window.innerWidth
  const vpHeight = window.innerHeight

  // Temporarily place below button to measure
  pickerElement.style.top = buttonRect.bottom + margin + 'px'
  pickerElement.style.left = buttonRect.left + 'px'

  // Measure after appended
  const pickerRect = pickerElement.getBoundingClientRect()
  const spaceBelow = vpHeight - buttonRect.bottom
  const neededHeight = pickerRect.height + margin
  let top = buttonRect.bottom + margin

  if (spaceBelow < neededHeight) {
    // Not enough space below, place above the button
    top = Math.max(margin, buttonRect.top - pickerRect.height - margin)
  }

  // Keep left within viewport
  let left = buttonRect.left
  if (left + pickerRect.width + margin > vpWidth) {
    left = Math.max(margin, vpWidth - pickerRect.width - margin)
  }
  if (left < margin) left = margin

  pickerElement.style.top = top + 'px'
  pickerElement.style.left = left + 'px'

  // Trigger enter animation
  animateEnter(pickerElement, 'picker')

  // 使用 AbortController 管理事件监听器
  cleanupClickOutsideListener()
  clickOutsideController = new AbortController()
  const handler = createClickOutsideHandler(button)

  setTimeout(() => {
    document.addEventListener('click', handler, { signal: clickOutsideController?.signal })
  }, 100)
}

async function injectMobilePicker(context: PickerContext = 'composer') {
  // 防止动画期间重复创建
  if (isAnimating) return

  // picker is created with animation already set up in mobile.ts
  const { createEmojiPicker } = await import('../discourse/utils/picker')
  const picker = await createEmojiPicker(true, context)

  let modalContainer = DQS('.modal-container')
  if (!modalContainer) {
    modalContainer = createE('div', { class: 'modal-container' })
    DOA(modalContainer)
  }

  modalContainer.innerHTML = '' // Clear any previous content

  // Create backdrop with initial animation class
  const backdrop = createE('div', { class: 'd-modal__backdrop emoji-backdrop-enter' })
  backdrop.addEventListener('click', () => {
    // 使用统一的关闭函数
    closeMobilePicker()
  })

  modalContainer.appendChild(picker)
  modalContainer.appendChild(backdrop)

  // Trigger backdrop animation
  requestAnimationFrame(() => {
    void (backdrop as HTMLElement).offsetHeight
    backdrop.classList.remove('emoji-backdrop-enter')
    backdrop.classList.add('emoji-backdrop-enter-active')
    setTimeout(() => {
      backdrop.classList.remove('emoji-backdrop-enter-active')
    }, ANIMATION_DURATION)
  })

  // Track the picker element itself so toggling will unmount only the picker
  currentPicker = picker as HTMLElement
}

function createUploadMenu(
  isMobile: boolean = false,
  routeContext: 'composer' | 'chat' = 'composer'
): HTMLElement {
  // Build a popout-style menu matching referense/popout.html structure
  // If isMobile is true, return a modal-style container compatible with mobile popout
  const menu = createE('div', {
    class: 'fk-d-menu toolbar-menu__options-content toolbar-popup-menu-options -animated -expanded',
    attrs: { 'data-identifier': 'toolbar-menu__options', role: 'dialog' }
  })

  const inner = createE('div', { class: 'fk-d-menu__inner-content' })

  const list = createE('ul', { class: 'dropdown-menu' })

  function createListItem(titleText: string, emoji: string, onClick: () => void) {
    const li = createE('li', { class: 'dropdown-menu__item' })

    const btn = createE('button', {
      class: 'btn btn-icon-text',
      type: 'button',
      ti: titleText
    }) as HTMLButtonElement
    btn.addEventListener('click', onClick)

    const emojiSpan = createE('span', { text: emoji })

    const labelWrap = createE('span', { class: 'd-button-label' })
    const labelText = createE('span', { class: 'd-button-label__text', text: titleText })

    labelWrap.appendChild(labelText)
    btn.appendChild(emojiSpan)
    btn.appendChild(labelWrap)

    // Visual hover/active styles are provided by the page's CSS; do not inject styles here.

    li.appendChild(btn)
    return li
  }

  const uploadLi = createListItem('上传本地图片', '📁', async () => {
    menu.remove()
    const { showImageUploadDialog } = await import('../discourse/utils/uploader')
    await showImageUploadDialog(routeContext)
  })
  list.appendChild(uploadLi)

  const autoReadLi = createListItem('自动阅读所有回复', '📖', async () => {
    menu.remove()
    try {
      const { autoReadAll } = await import('../discourse/utils/autoReadReplies')
      await autoReadAll()
    } catch (error) {
      notify(
        '自动阅读失败：' +
          (error && (error as any).message ? (error as any).message : String(error)),
        'error'
      )
    }
  })
  list.appendChild(autoReadLi)
  const autoReadLi2 = createListItem('全自动自动阅读所有帖子', '📖', async () => {
    menu.remove()
    try {
      const { autoReadAllv2 } = await import('../discourse/utils/autoReadReplies')
      await autoReadAllv2()
    } catch (error) {
      notify(
        '自动阅读失败：' +
          (error && (error as any).message ? (error as any).message : String(error)),
        'error'
      )
    }
  })
  list.appendChild(autoReadLi2)

  const challengeLi = createListItem('过盾', '🛡️', async () => {
    menu.remove()
    const { createAndShowIframeModal } = await import('./dom/iframe')
    createAndShowIframeModal(
      'https://linux.do/challenge',
      href => {
        try {
          const u = new URL(href)
          return u.hostname === 'linux.do' && u.pathname === '/'
        } catch {
          return false
        }
      },
      {
        title: 'Cloudflare Challenge',
        className: 'cf-challenge-modal',
        style:
          'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:400px;height:300px;border-radius:8px;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,0.3);z-index:100000;background:white;',
        autoClick: true
      }
    )
  })
  list.appendChild(challengeLi)

  const makeitem = (text: string, icon: string, url: string) =>
    createListItem(text, icon, () => {
      menu.remove()
      try {
        window.open(url, '_blank')
      } catch {
        window.location.href = url
      }
    })

  const autoList = (text: string, icon: string, url: string) =>
    list.appendChild(makeitem(text, icon, url))

  // Read backend-provided uploadMenuItems and fall back to empty arrays when missing
  const backendUploadConfig = (cachedState.settings as any)?.uploadMenuItems || {}
  const merged = {
    autoItems: Array.isArray(backendUploadConfig.autoItems)
      ? backendUploadConfig.autoItems
      : ([] as Array<[string, string, string]>),
    iframes: Array.isArray(backendUploadConfig.iframes)
      ? backendUploadConfig.iframes
      : ([] as Array<[string, string, string, string]>),
    sides: Array.isArray(backendUploadConfig.sides)
      ? backendUploadConfig.sides
      : ([] as Array<[string, string, string, string]>)
  }

  merged.autoItems.forEach(([text, icon, url]: any) => autoList(text, icon, url))

  const createiframe = (text: string, icon: string, url: string, className: string) =>
    createListItem(text, icon, async () => {
      const existing = DQS(`.${className}`) as HTMLElement | null
      if (existing) return
      const shouldAutoClick = url.includes('linux.do/challenge')
      const { createAndShowIframeModal } = await import('./dom/iframe')
      createAndShowIframeModal(
        url,
        href => {
          try {
            const url = new URL(href)
            return url.hostname.endsWith('linux.do')
          } catch {
            return false
          }
        },
        {
          title: text,
          className: className,
          style:
            'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:80%;max-width:900px;height:80%;max-height:700px;border-radius:8px;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,0.3);z-index:100000;cursor:move',
          autoClick: shouldAutoClick
        }
      )
    })

  const createside = (text: string, icon: string, url: string, className: string) =>
    createListItem(text, icon, async () => {
      // If a modal iframe already exists, don't create another
      const existing = DQS(`.${className}`) as HTMLElement | null
      if (existing) return
      const { createAndShowSideIframeModal } = await import('./dom/iframe')
      createAndShowSideIframeModal(
        url,
        _herf => {
          return false
        },
        {
          title: text,
          className: className,
          icon: icon
        }
      )
    })

  // Append side items first (keeps previous order)
  merged.sides.forEach(([text, icon, url, className]: any) =>
    list.appendChild(createside(text, icon, url, className as string))
  )

  // Then append iframe modal items
  merged.iframes.forEach(([text, icon, url, className]: any) =>
    list.appendChild(createiframe(text, icon, url, className as string))
  )

  inner.appendChild(list)
  menu.appendChild(inner)

  if (isMobile) {
    // Build modal wrapper like referense/popoutmobile.html
    const modalContainer = createE('div', { class: 'modal-container' })

    const modal = createE('div', {
      class:
        'modal d-modal fk-d-menu-modal toolbar-menu__options-content toolbar-popup-menu-options',
      attrs: {
        'data-keyboard': 'false',
        'aria-modal': 'true',
        role: 'dialog',
        'data-identifier': 'toolbar-menu__options',
        'data-content': ''
      }
    })

    const modalContainerInner = createE('div', { class: 'd-modal__container' })

    const modalBody = createE('div', { class: 'd-modal__body' })
    modalBody.tabIndex = -1

    const grip = createE('div', { class: 'fk-d-menu-modal__grip' })
    grip.setAttribute('aria-hidden', 'true')

    // move our existing menu (which contains inner -> ul.dropdown-menu) into modalBody
    modalBody.appendChild(grip)
    // the 'inner' contains the ul, append it
    modalBody.appendChild(inner.querySelector('.dropdown-menu') as Node)

    modalContainerInner.appendChild(modalBody)
    modal.appendChild(modalContainerInner)

    const backdrop = createE('div', { class: 'd-modal__backdrop' })
    backdrop.addEventListener('click', () => {
      // Clear modal contents when backdrop clicked but keep the surrounding `.modal-container`
      modalContainer.innerHTML = ''
    })

    modalContainer.appendChild(modal)
    modalContainer.appendChild(backdrop)

    return modalContainer
  }

  return menu
}

/**
 * Create the emoji picker button with its click handler.
 */
function createEmojiButton(isChatComposer: boolean, icon: string): HTMLButtonElement {
  const emojiButton = createE('button', {
    class: 'btn no-text btn-icon toolbar__button nacho-emoji-picker-button emoji-extension-button',
    ti: '表情包',
    type: 'button',
    in: icon
  }) as HTMLButtonElement

  // Add chat-specific classes if needed
  if (isChatComposer) {
    emojiButton.classList.add(
      'fk-d-menu__trigger',
      'emoji-picker-trigger',
      'chat-composer-button',
      'btn-transparent',
      '-emoji',
      '--emoji'
    )
    emojiButton.setAttribute('aria-expanded', 'false')
    emojiButton.setAttribute('data-identifier', 'emoji-picker')
    emojiButton.setAttribute('data-trigger', '')
  }

  emojiButton.addEventListener('click', async event => {
    event.stopPropagation()

    // 防止动画期间重复点击
    if (isAnimating) return

    if (currentPicker) {
      // Determine if mobile modal or desktop picker based on class
      const isMobileModal = currentPicker.classList.contains('d-modal')
      if (isMobileModal) {
        closeMobilePicker()
      } else {
        closeDesktopPicker()
      }
      return
    }

    // Use cached settings instead of reading from storage directly
    const forceMobile = cachedState.settings.forceMobileMode || false
    const context: PickerContext = isChatComposer ? 'chat' : 'composer'

    if (forceMobile) {
      injectMobilePicker(context)
    } else {
      injectDesktopPicker(emojiButton, context)
    }
  })

  return emojiButton
}

export function injectButton(toolbar: Element, skipIfSubmenuInjectorEnabled: boolean = false) {
  // 如果启用了子菜单注入，则跳过工具栏按钮注入
  if (skipIfSubmenuInjectorEnabled) {
    return
  }

  const isChatComposer = isChatComposerToolbar(toolbar)

  // Chat composer: only inject the emoji picker button (icon 🐟) inside the input row
  if (isChatComposer) {
    const targetContainer = resolveChatToolbarContainer(toolbar)
    const composerRoot = toolbar.closest(CHAT_COMPOSER_INNER_SELECTOR) || toolbar

    // Clean up any misplaced buttons previously appended outside .chat-composer__input-row
    const misplacedButtons = Array.from(
      composerRoot.querySelectorAll('.emoji-extension-button')
    ).filter(btn => !targetContainer.contains(btn))
    misplacedButtons.forEach(btn => btn.remove())

    if (targetContainer.querySelector('.emoji-extension-button')) {
      return
    }

    const emojiButton = createEmojiButton(true, '🐟')
    const anchor =
      targetContainer.querySelector(CHAT_NATIVE_EMOJI_TRIGGER_SELECTOR) ||
      targetContainer.querySelector(CHAT_FALLBACK_ANCHOR_SELECTOR)

    if (anchor?.parentElement) {
      anchor.parentElement.insertBefore(emojiButton, anchor)
    } else {
      targetContainer.appendChild(emojiButton)
    }
    return
  }

  // Check if we already injected buttons in this standard toolbar
  if (
    toolbar.querySelector('.emoji-extension-button') ||
    toolbar.querySelector('.image-upload-button')
  ) {
    return
  }

  // Standard toolbar: emoji picker button
  const emojiButton = createEmojiButton(false, '🐈‍⬛')

  // Create image upload button
  const uploadButton = createE('button', {
    class: 'btn no-text btn-icon toolbar__button image-upload-button',
    ti: '上传图片',
    type: 'button',
    in: '📷'
  }) as HTMLButtonElement

  uploadButton.addEventListener('click', async event => {
    event.stopPropagation()
    // Show menu with upload options and mount it into #d-menu-portals or mobile modal container
    const isMobile = cachedState.settings.forceMobileMode
    const menu = createUploadMenu(isMobile, 'composer')

    if (isMobile) {
      // Try to find existing modal container on the page and reuse it
      const modalPortal = DQS('.modal-container') as HTMLElement | null
      if (!modalPortal) {
        // If no modal container exists, append to body
        DOA(menu)
      } else {
        modalPortal.appendChild(menu)
      }
    } else {
      // Ensure portal container exists
      let portal = DQS('#d-menu-portals') as HTMLElement | null
      if (!portal) {
        portal = createE('div', { id: 'd-menu-portals' }) as HTMLDivElement
        DOA(portal)
      }

      // Append hidden first to measure size
      portal.appendChild(menu)

      // Position menu near button for non-mobile mode using fixed positioning
      const rect = uploadButton.getBoundingClientRect()
      menu.style.position = 'fixed'
      menu.style.visibility = 'hidden'
      menu.style.zIndex = '10000'
      menu.style.maxWidth = '400px'

      // Force a reflow to ensure sizes are available
      const menuRect = menu.getBoundingClientRect()

      // Calculate centered left and preferred top (above button)
      let top = rect.top - menuRect.height - 5
      let left = rect.left + rect.width / 2 - menuRect.width / 2
      let placement = 'top'

      // If there's not enough space above, place below
      if (top < 0) {
        top = rect.bottom + 5
        placement = 'bottom'
      }

      // Clamp left to viewport
      left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8))

      menu.style.top = `${top}px`
      menu.style.left = `${left}px`
      menu.style.visibility = 'visible'
      menu.setAttribute('data-strategy', 'absolute')
      menu.setAttribute('data-placement', placement)
    }

    // Remove/unmount menu when clicking outside
    const removeMenu = (e: Event) => {
      // If mobile, menu is modal-container; if click outside modal content, remove modal container
      if (isMobile) {
        const modalContainer =
          menu.classList && (menu as HTMLElement).classList.contains('modal-container')
            ? (menu as HTMLElement)
            : (DQS('.modal-container') as HTMLElement | null)

        if (modalContainer && !modalContainer.contains(e.target as Node)) {
          // Clear children inside the modal container rather than removing the container element
          try {
            modalContainer.innerHTML = ''
          } catch {
            try {
              if (modalContainer.parentElement) {
                modalContainer.parentElement.removeChild(modalContainer)
              }
            } catch {
              // ignore
            }
          }
          document.removeEventListener('click', removeMenu)
        }
      } else {
        if (!menu.contains(e.target as Node)) {
          if (menu.parentElement) menu.parentElement.removeChild(menu)
          document.removeEventListener('click', removeMenu)
        }
      }
    }

    setTimeout(() => {
      DAEL('click', removeMenu)
    }, 100)
  })

  // Create quick-insert button
  const quickInsertButton = createE('button', {
    class: 'btn no-text btn-icon toolbar__button quick-insert-button',
    ti: '快捷输入',
    type: 'button',
    in: '⎘'
  }) as HTMLButtonElement

  quickInsertButton.addEventListener('click', async event => {
    event.stopPropagation()
    // toggle menu
    const isMobile = cachedState.settings.forceMobileMode
    const { createQuickInsertMenu } = await import('./quickInsertMenu')
    const menu = createQuickInsertMenu()

    if (isMobile) {
      // Inject into a shared modal container like the emoji picker does
      let modalPortal = DQS('.modal-container') as HTMLElement | null
      if (!modalPortal) {
        modalPortal = createE('div', { class: 'modal-container' }) as HTMLElement
        DOA(modalPortal)
      }

      // Clear any previous content and mount our menu + backdrop
      modalPortal.innerHTML = ''
      const backdrop = createE('div', { class: 'd-modal__backdrop' })
      backdrop.addEventListener('click', () => {
        // Clear modal contents but keep the container element
        if (modalPortal) modalPortal.innerHTML = ''
        currentPicker = null
      })
      modalPortal.appendChild(menu)
      modalPortal.appendChild(backdrop)

      // Track the menu element itself so toggling will unmount only the menu
      currentPicker = menu as HTMLElement
    } else {
      let portal = DQS('#d-menu-portals') as HTMLElement | null
      if (!portal) {
        portal = createE('div', { id: 'd-menu-portals' }) as HTMLDivElement
        DOA(portal)
      }
      portal.appendChild(menu)
      const rect = quickInsertButton.getBoundingClientRect()
      menu.style.position = 'fixed'
      menu.style.zIndex = '10000'
      // Prefer opening upward (buttons render near the editor bottom); fall back
      // to below the button when there is not enough space above.
      const menuHeight = menu.offsetHeight
      const spaceAbove = rect.top
      const spaceBelow = window.innerHeight - rect.bottom
      const openUp = menuHeight <= spaceAbove || spaceAbove >= spaceBelow
      menu.style.top = openUp
        ? `${Math.max(8, rect.top - menuHeight - 5)}px`
        : `${rect.bottom + 5}px`
      menu.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - 150, window.innerWidth - 300))}px`
      menu.setAttribute('data-placement', openUp ? 'top' : 'bottom')
    }

    const removeMenu = (e: Event) => {
      if (isMobile) {
        const modalContainer =
          menu.classList && (menu as HTMLElement).classList.contains('modal-container')
            ? (menu as HTMLElement)
            : (DQS('.modal-container') as HTMLElement | null)

        if (modalContainer && !modalContainer.contains(e.target as Node)) {
          try {
            modalContainer.innerHTML = ''
          } catch {
            try {
              if (modalContainer.parentElement) {
                modalContainer.parentElement.removeChild(modalContainer)
              }
            } catch {
              // ignore
            }
          }
          document.removeEventListener('click', removeMenu)
        }
      } else {
        if (!menu.contains(e.target as Node)) {
          if (menu.parentElement) menu.parentElement.removeChild(menu)
          document.removeEventListener('click', removeMenu)
        }
      }
    }

    setTimeout(() => {
      DAEL('click', removeMenu)
    }, 100)
  })

  try {
    // For standard toolbar, append at the end
    toolbar.appendChild(uploadButton)
    toolbar.appendChild(quickInsertButton)
    toolbar.appendChild(emojiButton)
  } catch (error) {
    console.error('[Emoji Extension] Failed to inject buttons (module):', error)
  }
}
