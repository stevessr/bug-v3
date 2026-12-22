export type Properties = Record<string, unknown>

export interface Text {
  type: 'text'
  value: string
}

export interface Comment {
  type: 'comment'
  value: string
}

export interface Element {
  type: 'element'
  tagName: string
  properties: Properties
  children: ElementContent[]
}

export type ElementContent = Element | Text | Comment

export interface Root {
  type: 'root'
  children: ElementContent[]
}

export type Parent = Root | Element
export type Node = Root | ElementContent

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

const RAW_TEXT_ELEMENTS = new Set(['script', 'style'])

const kebabToCamel = (name: string): string =>
  name.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase())

const camelToKebab = (name: string): string => name.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)

const escapeText = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const escapeAttr = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

const domNodeToAst = (node: globalThis.Node): ElementContent | null => {
  if (node.nodeType === 3) {
    return { type: 'text', value: node.nodeValue || '' }
  }
  if (node.nodeType === 8) {
    return { type: 'comment', value: node.nodeValue || '' }
  }
  if (node.nodeType !== 1) {
    return null
  }

  const el = node as globalThis.Element
  const properties: Properties = {}
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i]
    const rawName = attr.name.toLowerCase()
    if (rawName === 'class') {
      const classes = attr.value.split(/\s+/).filter(Boolean)
      if (classes.length > 0) {
        properties.className = classes
      }
      continue
    }
    if (rawName.startsWith('data-') || rawName.startsWith('aria-')) {
      properties[kebabToCamel(rawName)] = attr.value
      continue
    }
    properties[rawName] = attr.value
  }

  const children: ElementContent[] = []
  const childNodes = el.childNodes
  for (let i = 0; i < childNodes.length; i++) {
    const converted = domNodeToAst(childNodes[i])
    if (converted) children.push(converted)
  }

  return {
    type: 'element',
    tagName: el.tagName.toLowerCase(),
    properties,
    children
  }
}

export const parseHtmlFragment = (html: string): Root => {
  const template = document.createElement('template')
  template.innerHTML = html

  const children: ElementContent[] = []
  const childNodes = template.content.childNodes
  for (let i = 0; i < childNodes.length; i++) {
    const converted = domNodeToAst(childNodes[i])
    if (converted) children.push(converted)
  }

  return { type: 'root', children }
}

const serializeAttrName = (key: string): string => {
  if (key === 'className') return 'class'
  if (/^(?:aria|data)[A-Z]/.test(key)) return camelToKebab(key)
  return key
}

const serializeProperties = (properties?: Properties): string => {
  if (!properties) return ''
  let out = ''
  for (const key of Object.keys(properties)) {
    const value = properties[key]
    if (value === undefined || value === null || value === false) continue
    const attrName = serializeAttrName(key)
    if (value === true) {
      out += ` ${attrName}`
      continue
    }
    if (key === 'className' && Array.isArray(value)) {
      const joined = value.filter(Boolean).map(String).join(' ')
      if (joined) out += ` class="${escapeAttr(joined)}"`
      continue
    }
    out += ` ${attrName}="${escapeAttr(String(value))}"`
  }
  return out
}

const serializeNode = (node: Node, insideRawText = false): string => {
  if (node.type === 'text') {
    return insideRawText ? node.value : escapeText(node.value)
  }
  if (node.type === 'comment') {
    return `<!--${node.value}-->`
  }
  if (node.type === 'root') {
    let out = ''
    for (let i = 0; i < node.children.length; i++) {
      out += serializeNode(node.children[i], false)
    }
    return out
  }

  const tag = node.tagName
  const attrs = serializeProperties(node.properties)
  if (VOID_ELEMENTS.has(tag)) {
    return `<${tag}${attrs}>`
  }
  const rawChildren = RAW_TEXT_ELEMENTS.has(tag)
  let inner = ''
  for (let i = 0; i < node.children.length; i++) {
    inner += serializeNode(node.children[i], rawChildren)
  }
  return `<${tag}${attrs}>${inner}</${tag}>`
}

export const stringifyHtmlTree = (node: Root | Node): string => serializeNode(node, false)
