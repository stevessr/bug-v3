const DEFAULT_URL_BASE = 'https://linux.do'

function getUrlBase(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin
  }
  return DEFAULT_URL_BASE
}

export interface DiscourseUploadMetadata {
  short_url?: string
}

/**
 * Return whether a value is a Discourse short upload path. The path can be
 * relative (the form returned by Discourse) or an absolute URL copied from a
 * rendered page.
 */
export function isDiscourseShortPath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const raw = value.trim()
  if (!raw) return false

  if (raw.startsWith('/uploads/short-url/')) return true

  try {
    return new URL(raw, getUrlBase()).pathname.startsWith('/uploads/short-url/')
  } catch {
    return false
  }
}

function shortUrlFromPath(shortPath: string): string | undefined {
  try {
    const pathname = new URL(shortPath, getUrlBase()).pathname
    const prefix = '/uploads/short-url/'
    if (!pathname.startsWith(prefix)) return undefined
    const key = decodeURIComponent(pathname.slice(prefix.length))
    if (!key || key.includes('/') || key.includes('\\')) return undefined
    return `upload://${key}`
  } catch {
    return undefined
  }
}

/**
 * Preserve upload:// and /uploads/short-url references when an upload is
 * copied through Markdown/HTML or a page-level parser instead of returning
 * the original API object.
 */
export function extractDiscourseUploadMetadata(...values: unknown[]): DiscourseUploadMetadata {
  let short_url: string | undefined
  let short_path: string | undefined

  for (const value of values) {
    if (typeof value !== 'string') continue
    const raw = value.trim()
    if (!raw) continue

    if (!short_url && raw.startsWith('upload://')) {
      short_url = raw
    } else if (!short_path && isDiscourseShortPath(raw)) {
      short_path = raw
    }
  }

  // Discourse's native short path and upload:// URL share the same upload key.
  // Recover the canonical form when page markup exposes only the short path.
  if (!short_url && short_path) short_url = shortUrlFromPath(short_path)

  return {
    ...(short_url ? { short_url } : {})
  }
}
