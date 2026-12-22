/**
 * Proxy image requests through background service worker
 * to bypass CORP (Cross-Origin-Resource-Policy) restrictions
 *
 * For linux.do images, tries to fetch via an open tab of the same domain first.
 * If no tab is found, silently opens one in the background.
 */

import { getChromeAPI } from '../utils/main.ts'

// Track if we're currently opening a background tab to avoid duplicates
let isOpeningBackgroundTab = false
let backgroundTabPromise: Promise<number | null> | null = null

type TabChangeInfo = {
  status?: 'loading' | 'complete'
}

/**
 * Open a background tab for the specified domain and wait for it to load
 */
async function openBackgroundTab(domain: string): Promise<number | null> {
  const chromeAPI = getChromeAPI()
  if (!chromeAPI?.tabs) {
    return null
  }

  // Avoid opening multiple tabs simultaneously
  if (isOpeningBackgroundTab && backgroundTabPromise) {
    return backgroundTabPromise
  }

  isOpeningBackgroundTab = true
  backgroundTabPromise = (async () => {
    try {
      // Create a new tab in the background (not active)
      const tab = await chromeAPI.tabs.create({
        url: `https://${domain}/`,
        active: false
      })

      if (!tab?.id) {
        return null
      }

      const tabId = tab.id

      // Wait for the tab to finish loading with timeout
      await new Promise<void>(resolve => {
        let settled = false
        let settleTimer: ReturnType<typeof setTimeout> | null = null

        const finish = (delayMs = 0) => {
          if (settled) return
          settled = true
          chromeAPI.tabs.onUpdated.removeListener(listener)
          clearTimeout(timeout)
          if (delayMs > 0) {
            settleTimer = setTimeout(() => {
              settleTimer = null
              resolve()
            }, delayMs)
          } else {
            if (settleTimer !== null) {
              clearTimeout(settleTimer)
              settleTimer = null
            }
            resolve()
          }
        }

        const timeout = setTimeout(() => {
          finish(0)
        }, 15000) // 15 second timeout

        const listener = (updatedTabId: number, changeInfo: TabChangeInfo) => {
          if (updatedTabId === tabId && changeInfo.status === 'complete') {
            // Give the content script a moment to initialize
            finish(500)
          }
        }

        chromeAPI.tabs.onUpdated.addListener(listener)
      })

      console.log(`[ProxyImage] Opened background tab for ${domain}, id: ${tabId}`)
      return tabId
    } catch (error) {
      console.error(`[ProxyImage] Failed to open background tab for ${domain}:`, error)
      return null
    } finally {
      isOpeningBackgroundTab = false
      backgroundTabPromise = null
    }
  })()

  return backgroundTabPromise
}

/**
 * Try to fetch image via a content script in an open tab of the same domain
 * If no tab exists, opens one silently in the background
 */
async function fetchViaContentScript(
  url: string,
  domain: string
): Promise<{
  success: boolean
  data?: number[]
  mimeType?: string
  size?: number
  error?: string
}> {
  const chromeAPI = getChromeAPI()
  if (!chromeAPI?.tabs) {
    return { success: false, error: 'Tabs API not available' }
  }

  try {
    // Find tabs matching the domain
    let tabs = await chromeAPI.tabs.query({ url: `https://${domain}/*` })

    // If no tabs found, open one in the background
    if (!tabs || tabs.length === 0) {
      console.log(`[ProxyImage] No ${domain} tab found, opening one in background...`)
      const newTabId = await openBackgroundTab(domain)
      if (newTabId) {
        // Re-query to get the new tab
        tabs = await chromeAPI.tabs.query({ url: `https://${domain}/*` })
      }
    }

    if (!tabs || tabs.length === 0) {
      return { success: false, error: `Failed to open ${domain} tab` }
    }

    // Try each tab until one succeeds
    for (const tab of tabs) {
      if (!tab.id) continue

      try {
        const response = await chromeAPI.tabs.sendMessage(tab.id, {
          type: 'FETCH_IMAGE',
          url
        })

        if (response?.success && response.data?.arrayData) {
          return {
            success: true,
            data: response.data.arrayData,
            mimeType: response.data.mimeType,
            size: response.data.size
          }
        }
      } catch (tabError) {
        // This tab couldn't handle the request, try next
        console.warn(`Tab ${tab.id} failed to fetch image:`, tabError)
        continue
      }
    }

    return { success: false, error: 'All tabs failed to fetch image' }
  } catch (error: any) {
    return { success: false, error: error?.message || 'Failed to query tabs' }
  }
}

export async function handleProxyImageRequest(
  opts: { url: string },
  sendResponse: (resp: any) => void
) {
  try {
    const urlObj = new URL(opts.url)
    const chromeAPI = getChromeAPI()

    // For linux.do images, try to fetch via content script first
    if (urlObj.hostname === 'linux.do' || urlObj.hostname.endsWith('.linux.do')) {
      const contentDomain = urlObj.hostname
      const contentResult = await fetchViaContentScript(opts.url, contentDomain)
      if (contentResult.success) {
        sendResponse(contentResult)
        return
      }
      console.log(
        '[ProxyImage] Content script fetch failed, falling back to direct:',
        contentResult.error
      )
    }

    // Fallback 1: Direct fetch with cookies
    const headers: Record<string, string> = {
      Accept: 'image/*,*/*'
    }

    // Try to get cookies for the domain
    if (chromeAPI?.cookies) {
      try {
        const cookies = await chromeAPI.cookies.getAll({ domain: urlObj.hostname })
        if (cookies && cookies.length > 0) {
          const cookieString = cookies.map((c: any) => `${c.name}=${c.value}`).join('; ')
          headers['Cookie'] = cookieString
        }
      } catch (cookieError) {
        console.warn('Failed to get cookies for proxy image:', cookieError)
      }
    }

    try {
      const response = await fetch(opts.url, {
        method: 'GET',
        mode: 'cors',
        credentials: 'include',
        headers
      })

      if (response.ok) {
        const blob = await response.blob()
        const arrayBuffer = await blob.arrayBuffer()

        sendResponse({
          success: true,
          data: Array.from(new Uint8Array(arrayBuffer)),
          mimeType: blob.type,
          size: blob.size,
          status: response.status
        })
        return
      }

      console.log(
        `[ProxyImage] Direct fetch failed with status ${response.status}, trying PAGE_FETCH fallback...`
      )
    } catch (fetchError) {
      console.log(
        '[ProxyImage] Direct fetch failed:',
        fetchError,
        ', trying PAGE_FETCH fallback...'
      )
    }

    // Fallback 2: Try PAGE_FETCH via any available tab's content script
    if (chromeAPI?.tabs) {
      try {
        // Find any tab that might have content script injected
        const allTabs = await chromeAPI.tabs.query({})
        // Prefer tabs with http/https URLs (content script is more likely to be active)
        const candidateTabs = allTabs.filter(
          (tab: any) =>
            tab.url &&
            (tab.url.startsWith('http://') || tab.url.startsWith('https://')) &&
            !tab.url.startsWith('chrome://') &&
            !tab.url.startsWith('chrome-extension://')
        )

        for (const tab of candidateTabs) {
          if (!tab.id) continue

          try {
            const pageFetchResponse = await chromeAPI.tabs.sendMessage(tab.id, {
              type: 'PAGE_FETCH',
              options: {
                url: opts.url,
                method: 'GET',
                responseType: 'blob'
              }
            })

            if (pageFetchResponse?.success && pageFetchResponse?.data?.data) {
              const payload = pageFetchResponse.data.data
              if (payload.arrayData && Array.isArray(payload.arrayData)) {
                sendResponse({
                  success: true,
                  data: payload.arrayData,
                  mimeType: payload.mimeType || 'image/webp',
                  size: payload.arrayData.length
                })
                return
              }
            }
          } catch {
            // This tab couldn't handle the request, try next
            continue
          }
        }
      } catch (pageFetchError) {
        console.warn('[ProxyImage] PAGE_FETCH fallback failed:', pageFetchError)
      }
    }

    // All fallbacks failed
    sendResponse({
      success: false,
      error: 'All proxy methods failed (content script, direct fetch, PAGE_FETCH)'
    })
  } catch (error: any) {
    console.error('Proxy image request failed:', error)
    sendResponse({
      success: false,
      error: error?.message || 'Unknown error'
    })
  }
}
