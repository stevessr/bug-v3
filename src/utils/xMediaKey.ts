const TWIMG_MEDIA_PATH_RE = /^\/media\/([A-Za-z0-9_-]+?)(?:\.[a-z0-9]+)?$/i

/**
 * 提取 X.com / Twitter 媒体的规范化去重键：
 * - 对 `pbs.twimg.com` / `*.twimg.com` 的 `/media/<id>` 链接统一归约为 `twimg:<id>`
 *   （保留 mediaId 原始大小写，兼容 name=large / 4096x4096、format=jpg / webp、`.jpg` 等变体）
 * - 其他 URL 按查询参数键名与值排序后生成规范化字符串
 */
export function getMediaDedupeKey(url: string): string {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    if (host === 'pbs.twimg.com' || host.endsWith('.twimg.com')) {
      const match = parsed.pathname.match(TWIMG_MEDIA_PATH_RE)
      if (match) {
        return `twimg:${match[1]}`
      }
    }

    if (parsed.search) {
      const entries = Array.from(parsed.searchParams.entries()).sort((a, b) => {
        if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1
        if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1
        return 0
      })
      const sorted = new URLSearchParams()
      for (const [key, value] of entries) {
        sorted.append(key, value)
      }
      parsed.search = sorted.toString()
    }

    return parsed.toString()
  } catch {
    return url
  }
}
