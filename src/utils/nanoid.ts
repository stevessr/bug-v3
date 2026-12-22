const URL_ALPHABET = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict'

/**
 * 零依赖 URL 安全随机 ID 生成器（兼容 nanoid 默认 21 位格式）。
 */
export function nanoid(size = 21): string {
  let id = ''
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = crypto.getRandomValues(new Uint8Array(size))
    for (let i = 0; i < size; i++) {
      id += URL_ALPHABET[bytes[i] & 63]
    }
    return id
  }
  for (let i = 0; i < size; i++) {
    id += URL_ALPHABET[(Math.random() * 64) | 0]
  }
  return id
}
