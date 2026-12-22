/**
 * Zero-dependency TeX → native MathML renderer for Chromium 109+.
 * Replaces katex (~252 KiB JS) with a compact recursive-descent parser covering
 * common forum & AI assistant math syntax. Never throws on malformed input.
 */

export interface RenderTexOptions {
  displayMode?: boolean
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const GREEK_LETTERS: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ϵ',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  varkappa: 'ϰ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  omicron: 'ο',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'ϕ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω'
}

const SYMBOLS: Record<string, { char: string; tag: 'mo' | 'mi' }> = {
  // Relations
  le: { char: '≤', tag: 'mo' },
  leq: { char: '≤', tag: 'mo' },
  ge: { char: '≥', tag: 'mo' },
  geq: { char: '≥', tag: 'mo' },
  ne: { char: '≠', tag: 'mo' },
  neq: { char: '≠', tag: 'mo' },
  approx: { char: '≈', tag: 'mo' },
  equiv: { char: '≡', tag: 'mo' },
  sim: { char: '∼', tag: 'mo' },
  simeq: { char: '≃', tag: 'mo' },
  cong: { char: '≅', tag: 'mo' },
  propto: { char: '∝', tag: 'mo' },
  ll: { char: '≪', tag: 'mo' },
  gg: { char: '≫', tag: 'mo' },
  subset: { char: '⊂', tag: 'mo' },
  subseteq: { char: '⊆', tag: 'mo' },
  supset: { char: '⊃', tag: 'mo' },
  supseteq: { char: '⊇', tag: 'mo' },
  in: { char: '∈', tag: 'mo' },
  notin: { char: '∉', tag: 'mo' },
  ni: { char: '∋', tag: 'mo' },
  perp: { char: '⊥', tag: 'mo' },
  parallel: { char: '∥', tag: 'mo' },
  mid: { char: '∣', tag: 'mo' },
  vdash: { char: '⊢', tag: 'mo' },
  models: { char: '⊨', tag: 'mo' },
  triangleq: { char: '≜', tag: 'mo' },
  doteq: { char: '≐', tag: 'mo' },
  // Operators & misc
  pm: { char: '±', tag: 'mo' },
  mp: { char: '∓', tag: 'mo' },
  times: { char: '×', tag: 'mo' },
  div: { char: '÷', tag: 'mo' },
  cdot: { char: '⋅', tag: 'mo' },
  cdots: { char: '⋯', tag: 'mo' },
  ldots: { char: '…', tag: 'mo' },
  dots: { char: '…', tag: 'mo' },
  vdots: { char: '⋮', tag: 'mo' },
  ddots: { char: '⋱', tag: 'mo' },
  circ: { char: '∘', tag: 'mo' },
  bullet: { char: '∙', tag: 'mo' },
  oplus: { char: '⊕', tag: 'mo' },
  otimes: { char: '⊗', tag: 'mo' },
  cup: { char: '∪', tag: 'mo' },
  cap: { char: '∩', tag: 'mo' },
  setminus: { char: '∖', tag: 'mo' },
  wedge: { char: '∧', tag: 'mo' },
  vee: { char: '∨', tag: 'mo' },
  neg: { char: '¬', tag: 'mo' },
  lnot: { char: '¬', tag: 'mo' },
  forall: { char: '∀', tag: 'mo' },
  exists: { char: '∃', tag: 'mo' },
  nexists: { char: '∄', tag: 'mo' },
  partial: { char: '∂', tag: 'mo' },
  nabla: { char: '∇', tag: 'mo' },
  infty: { char: '∞', tag: 'mi' },
  emptyset: { char: '∅', tag: 'mi' },
  varnothing: { char: '∅', tag: 'mi' },
  aleph: { char: 'ℵ', tag: 'mi' },
  hbar: { char: 'ℏ', tag: 'mi' },
  ell: { char: 'ℓ', tag: 'mi' },
  Re: { char: 'ℜ', tag: 'mi' },
  Im: { char: 'ℑ', tag: 'mi' },
  angle: { char: '∠', tag: 'mo' },
  triangle: { char: '△', tag: 'mo' },
  prime: { char: '′', tag: 'mo' },
  degree: { char: '°', tag: 'mo' },
  dagger: { char: '†', tag: 'mo' },
  ddagger: { char: '‡', tag: 'mo' },
  star: { char: '⋆', tag: 'mo' },
  ast: { char: '∗', tag: 'mo' },
  // Arrows
  to: { char: '→', tag: 'mo' },
  rightarrow: { char: '→', tag: 'mo' },
  leftarrow: { char: '←', tag: 'mo' },
  leftrightarrow: { char: '↔', tag: 'mo' },
  Rightarrow: { char: '⇒', tag: 'mo' },
  Leftarrow: { char: '⇐', tag: 'mo' },
  Leftrightarrow: { char: '⇔', tag: 'mo' },
  iff: { char: '⟺', tag: 'mo' },
  implies: { char: '⟹', tag: 'mo' },
  mapsto: { char: '↦', tag: 'mo' },
  uparrow: { char: '↑', tag: 'mo' },
  downarrow: { char: '↓', tag: 'mo' },
  Uparrow: { char: '⇑', tag: 'mo' },
  Downarrow: { char: '⇓', tag: 'mo' },
  nearrow: { char: '↗', tag: 'mo' },
  searrow: { char: '↘', tag: 'mo' },
  hookrightarrow: { char: '↪', tag: 'mo' },
  rightharpoonup: { char: '⇀', tag: 'mo' },
  // Delimiters when used directly
  langle: { char: '⟨', tag: 'mo' },
  rangle: { char: '⟩', tag: 'mo' },
  lfloor: { char: '⌊', tag: 'mo' },
  rfloor: { char: '⌋', tag: 'mo' },
  lceil: { char: '⌈', tag: 'mo' },
  rceil: { char: '⌉', tag: 'mo' },
  backslash: { char: '\\', tag: 'mo' }
}

const BIG_OPERATORS: Record<string, { char: string; tag: 'mo' | 'mi' }> = {
  sum: { char: '∑', tag: 'mo' },
  prod: { char: '∏', tag: 'mo' },
  coprod: { char: '∐', tag: 'mo' },
  int: { char: '∫', tag: 'mo' },
  iint: { char: '∬', tag: 'mo' },
  iiint: { char: '∭', tag: 'mo' },
  oint: { char: '∮', tag: 'mo' },
  bigcup: { char: '⋃', tag: 'mo' },
  bigcap: { char: '⋂', tag: 'mo' },
  bigsqcup: { char: '⨆', tag: 'mo' },
  bigoplus: { char: '⨁', tag: 'mo' },
  bigotimes: { char: '⨂', tag: 'mo' },
  bigvee: { char: '⋁', tag: 'mo' },
  bigwedge: { char: '⋀', tag: 'mo' },
  lim: { char: 'lim', tag: 'mo' },
  limsup: { char: 'lim sup', tag: 'mo' },
  liminf: { char: 'lim inf', tag: 'mo' },
  max: { char: 'max', tag: 'mo' },
  min: { char: 'min', tag: 'mo' },
  sup: { char: 'sup', tag: 'mo' },
  inf: { char: 'inf', tag: 'mo' }
}

const FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'log',
  'ln',
  'lg',
  'exp',
  'det',
  'dim',
  'ker',
  'deg',
  'gcd',
  'arg',
  'mod',
  'bmod',
  'Pr'
])

const ACCENTS: Record<string, { char: string; pos: 'over' | 'under' }> = {
  hat: { char: '^', pos: 'over' },
  widehat: { char: '^', pos: 'over' },
  bar: { char: '¯', pos: 'over' },
  overline: { char: '¯', pos: 'over' },
  underline: { char: '_', pos: 'under' },
  vec: { char: '→', pos: 'over' },
  tilde: { char: '~', pos: 'over' },
  widetilde: { char: '~', pos: 'over' },
  dot: { char: '˙', pos: 'over' },
  ddot: { char: '¨', pos: 'over' },
  overbrace: { char: '⏞', pos: 'over' },
  underbrace: { char: '⏟', pos: 'under' }
}

const SPACING: Record<string, string> = {
  ',': '0.167em',
  ':': '0.222em',
  ';': '0.278em',
  '!': '-0.167em',
  ' ': '0.25em',
  quad: '1em',
  qquad: '2em'
}

const SIZING_COMMANDS = new Set([
  'big',
  'Big',
  'bigg',
  'Bigg',
  'bigl',
  'bigr',
  'Bigl',
  'Bigr',
  'biggl',
  'biggr',
  'Biggl',
  'Biggr',
  'middle',
  'displaystyle',
  'textstyle',
  'scriptstyle',
  'scriptscriptstyle'
])

const DOUBLE_STRUCK: Record<string, string> = {
  A: '𝔸',
  B: '𝔹',
  C: 'ℂ',
  D: '𝔻',
  E: '𝔼',
  F: '𝔽',
  G: '𝔾',
  H: 'ℍ',
  I: '𝕀',
  J: '𝕁',
  K: '𝕂',
  L: '𝕃',
  M: '𝕄',
  N: 'ℕ',
  O: '𝕆',
  P: 'ℙ',
  Q: 'ℚ',
  R: 'ℝ',
  S: '𝕊',
  T: '𝕋',
  U: '𝕌',
  V: '𝕍',
  W: '𝕎',
  X: '𝕏',
  Y: '𝕐',
  Z: 'ℤ'
}

const ENV_DELIMS: Record<string, [string, string]> = {
  pmatrix: ['(', ')'],
  bmatrix: ['[', ']'],
  Bmatrix: ['{', '}'],
  vmatrix: ['|', '|'],
  Vmatrix: ['‖', '‖'],
  cases: ['{', ''],
  dcases: ['{', '']
}

const DELIMITER_MAP: Record<string, string> = {
  '(': '(',
  ')': ')',
  '[': '[',
  ']': ']',
  '{': '{',
  '}': '}',
  '|': '|',
  '\\|': '‖',
  '\\{': '{',
  '\\}': '}',
  '/': '/',
  '\\backslash': '\\',
  '\\langle': '⟨',
  '\\rangle': '⟩',
  '\\lfloor': '⌊',
  '\\rfloor': '⌋',
  '\\lceil': '⌈',
  '\\rceil': '⌉',
  '.': ''
}

interface ParsedItem {
  mathml: string
  isBigOp?: boolean
  forceLimits?: boolean
  forceNoLimits?: boolean
}

class TexParser {
  private pos = 0
  private readonly len: number

  constructor(
    private readonly src: string,
    private readonly displayMode: boolean
  ) {
    this.len = src.length
  }

  private skipSpaces(): void {
    while (this.pos < this.len && /\s/.test(this.src[this.pos])) {
      this.pos++
    }
  }

  private readCommand(): string {
    if (this.pos >= this.len) return ''
    const ch = this.src[this.pos]
    if (/[A-Za-z]/.test(ch)) {
      const start = this.pos
      while (this.pos < this.len && /[A-Za-z]/.test(this.src[this.pos])) this.pos++
      return this.src.slice(start, this.pos)
    }
    this.pos++
    return ch
  }

  private readRawGroup(): string {
    this.skipSpaces()
    if (this.pos >= this.len) return ''
    if (this.src[this.pos] !== '{') {
      if (this.src[this.pos] === '\\') {
        this.pos++
        return `\\${this.readCommand()}`
      }
      return this.src[this.pos++]
    }
    this.pos++
    let depth = 1
    const start = this.pos
    while (this.pos < this.len && depth > 0) {
      const ch = this.src[this.pos]
      if (ch === '\\' && this.pos + 1 < this.len) {
        this.pos += 2
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') depth--
      this.pos++
    }
    const end = depth === 0 ? this.pos - 1 : this.pos
    return this.src.slice(start, end)
  }

  private readOptionalBracket(): string | null {
    this.skipSpaces()
    if (this.pos >= this.len || this.src[this.pos] !== '[') return null
    this.pos++
    let depth = 1
    const start = this.pos
    while (this.pos < this.len && depth > 0) {
      const ch = this.src[this.pos]
      if (ch === '\\' && this.pos + 1 < this.len) {
        this.pos += 2
        continue
      }
      if (ch === '[') depth++
      else if (ch === ']') depth--
      this.pos++
    }
    const end = depth === 0 ? this.pos - 1 : this.pos
    return this.src.slice(start, end)
  }

  private readDelimiter(): string {
    this.skipSpaces()
    if (this.pos >= this.len) return ''
    if (this.src[this.pos] === '\\') {
      this.pos++
      const cmd = `\\${this.readCommand()}`
      return DELIMITER_MAP[cmd] ?? escapeXml(cmd.slice(1))
    }
    const ch = this.src[this.pos++]
    return DELIMITER_MAP[ch] ?? escapeXml(ch)
  }

  private wrapRow(items: ParsedItem[]): string {
    if (items.length === 0) return '<mrow></mrow>'
    if (items.length === 1) return items[0].mathml
    return `<mrow>${items.map(i => i.mathml).join('')}</mrow>`
  }

  private parseSub(raw: string, display = this.displayMode): string {
    return new TexParser(raw, display).parse()
  }

  private parseAtom(): ParsedItem {
    this.skipSpaces()
    if (this.pos >= this.len) return { mathml: '<mrow></mrow>' }
    const ch = this.src[this.pos]
    if (ch === '{') {
      this.pos++
      const inner = this.parseSequence('}')
      if (this.pos < this.len && this.src[this.pos] === '}') this.pos++
      return { mathml: inner }
    }
    if (ch === '\\') {
      this.pos++
      return this.parseCommand(this.readCommand())
    }
    return this.parseSingleChar(this.src[this.pos++])
  }

  private parseSingleChar(ch: string): ParsedItem {
    if (/[0-9]/.test(ch)) {
      let num = ch
      while (this.pos < this.len && /[0-9.]/.test(this.src[this.pos])) {
        if (this.src[this.pos] === '.' && num.includes('.')) break
        num += this.src[this.pos++]
      }
      return { mathml: `<mn>${escapeXml(num)}</mn>` }
    }
    if (/[A-Za-z]/.test(ch)) {
      return { mathml: `<mi>${escapeXml(ch)}</mi>` }
    }
    if (ch === '-') return { mathml: '<mo>−</mo>' }
    return { mathml: `<mo>${escapeXml(ch)}</mo>` }
  }

  private parseEnvironment(env: string): ParsedItem {
    const endMarker = `\\end{${env}}`
    const endIdx = this.src.indexOf(endMarker, this.pos)
    const body = endIdx === -1 ? this.src.slice(this.pos) : this.src.slice(this.pos, endIdx)
    this.pos = endIdx === -1 ? this.len : endIdx + endMarker.length

    let content = body.trim()
    if (env === 'array') {
      // Skip column alignment specification {c|lr}.
      const specParser = new TexParser(content, this.displayMode)
      specParser.readRawGroup()
      content = content.slice(specParser.pos)
    }

    // Split top-level rows on \\ and cells on &.
    const rows = splitTopLevel(content, '\\\\')
    const tableRows = rows
      .filter((r, i) => r.trim().length > 0 || i < rows.length - 1)
      .map(row => {
        const cells = splitTopLevel(row, '&')
        const alignAttr = env === 'cases' || env === 'dcases' ? ' columnalign="left"' : ''
        const tds = cells.map(cell => `<mtd>${this.parseSub(cell.trim(), true)}</mtd>`).join('')
        return `<mtr${alignAttr}>${tds}</mtr>`
      })
      .join('')

    const table = `<mtable>${tableRows}</mtable>`
    const delims = ENV_DELIMS[env]
    if (delims) {
      const [open, close] = delims
      const openEl = open ? `<mo fence="true" stretchy="true">${escapeXml(open)}</mo>` : ''
      const closeEl = close ? `<mo fence="true" stretchy="true">${escapeXml(close)}</mo>` : ''
      return { mathml: `<mrow>${openEl}${table}${closeEl}</mrow>` }
    }
    return { mathml: table }
  }

  private parseStyledText(raw: string, mode: string): ParsedItem {
    if (mode === 'mathbb') {
      const mapped = Array.from(raw, c => DOUBLE_STRUCK[c] ?? c).join('')
      return { mathml: `<mi>${escapeXml(mapped)}</mi>` }
    }
    if (
      mode === 'text' ||
      mode === 'textrm' ||
      mode === 'textit' ||
      mode === 'textbf' ||
      mode === 'mbox'
    ) {
      return { mathml: `<mtext>${escapeXml(raw)}</mtext>` }
    }
    const variantMap: Record<string, string> = {
      mathrm: 'normal',
      operatorname: 'normal',
      mathbf: 'bold',
      boldsymbol: 'bold-italic',
      bm: 'bold-italic',
      mathit: 'italic',
      mathsf: 'sans-serif',
      mathtt: 'monospace',
      mathcal: 'script',
      mathfrak: 'fraktur',
      mathscr: 'script'
    }
    const variant = variantMap[mode] ?? 'normal'
    const inner = raw.trim()
    if (!inner) return { mathml: '<mrow></mrow>' }
    return {
      mathml: `<mi mathvariant="${variant}">${escapeXml(inner)}</mi>`
    }
  }

  private parseCommand(cmd: string): ParsedItem {
    if (!cmd) return { mathml: '' }

    if (cmd in GREEK_LETTERS) {
      return { mathml: `<mi>${GREEK_LETTERS[cmd]}</mi>` }
    }
    if (cmd in BIG_OPERATORS) {
      const op = BIG_OPERATORS[cmd]
      return {
        mathml: `<${op.tag}>${escapeXml(op.char)}</${op.tag}>`,
        isBigOp: true
      }
    }
    if (cmd in SYMBOLS) {
      const sym = SYMBOLS[cmd]
      return { mathml: `<${sym.tag}>${escapeXml(sym.char)}</${sym.tag}>` }
    }
    if (FUNCTIONS.has(cmd)) {
      return { mathml: `<mi mathvariant="normal">${escapeXml(cmd)}</mi>` }
    }
    if (cmd in SPACING) {
      return { mathml: `<mspace width="${SPACING[cmd]}"></mspace>` }
    }
    if (SIZING_COMMANDS.has(cmd)) {
      return { mathml: '' }
    }

    if (cmd === 'limits') {
      return { mathml: '', forceLimits: true }
    }
    if (cmd === 'nolimits') {
      return { mathml: '', forceNoLimits: true }
    }

    if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
      const num = this.parseSub(this.readRawGroup())
      const den = this.parseSub(this.readRawGroup())
      return { mathml: `<mfrac>${num}${den}</mfrac>` }
    }
    if (cmd === 'binom' || cmd === 'dbinom' || cmd === 'tbinom') {
      const top = this.parseSub(this.readRawGroup())
      const bot = this.parseSub(this.readRawGroup())
      return {
        mathml: `<mrow><mo>(</mo><mfrac linethickness="0">${top}${bot}</mfrac><mo>)</mo></mrow>`
      }
    }
    if (cmd === 'sqrt') {
      const degree = this.readOptionalBracket()
      const radicand = this.parseSub(this.readRawGroup())
      if (degree !== null) {
        return { mathml: `<mroot>${radicand}${this.parseSub(degree)}</mroot>` }
      }
      return { mathml: `<msqrt>${radicand}</msqrt>` }
    }
    if (cmd in ACCENTS) {
      const acc = ACCENTS[cmd]
      const base = this.parseSub(this.readRawGroup())
      const tag = acc.pos === 'over' ? 'mover' : 'munder'
      return {
        mathml: `<${tag} accent="true">${base}<mo>${escapeXml(acc.char)}</mo></${tag}>`
      }
    }
    if (cmd === 'cancel') {
      const body = this.parseSub(this.readRawGroup())
      return { mathml: `<menclose notation="updiagonalstrike">${body}</menclose>` }
    }
    if (cmd === 'boxed') {
      const body = this.parseSub(this.readRawGroup())
      return { mathml: `<menclose notation="box">${body}</menclose>` }
    }
    if (cmd === 'color' || cmd === 'textcolor') {
      const color = this.readRawGroup().trim()
      const body = this.parseSub(this.readRawGroup())
      const safeColor = /^[#A-Za-z0-9(),.%\s-]+$/.test(color) ? color : ''
      return safeColor
        ? { mathml: `<mstyle mathcolor="${escapeXml(safeColor)}">${body}</mstyle>` }
        : { mathml: body }
    }
    if (cmd === 'pmod') {
      const modArg = this.parseSub(this.readRawGroup())
      return {
        mathml: `<mrow><mspace width="0.5em"></mspace><mo>(</mo><mi mathvariant="normal">mod</mi><mspace width="0.25em"></mspace>${modArg}<mo>)</mo></mrow>`
      }
    }
    if (cmd === 'substack') {
      const raw = this.readRawGroup()
      const rows = splitTopLevel(raw, '\\\\')
        .map(r => `<mtr><mtd>${this.parseSub(r.trim(), false)}</mtd></mtr>`)
        .join('')
      return { mathml: `<mtable>${rows}</mtable>` }
    }
    if (
      cmd === 'text' ||
      cmd === 'textrm' ||
      cmd === 'textit' ||
      cmd === 'textbf' ||
      cmd === 'mbox' ||
      cmd === 'operatorname' ||
      cmd === 'mathrm' ||
      cmd === 'mathbf' ||
      cmd === 'boldsymbol' ||
      cmd === 'bm' ||
      cmd === 'mathit' ||
      cmd === 'mathsf' ||
      cmd === 'mathtt' ||
      cmd === 'mathbb' ||
      cmd === 'mathcal' ||
      cmd === 'mathfrak' ||
      cmd === 'mathscr'
    ) {
      return this.parseStyledText(this.readRawGroup(), cmd)
    }
    if (cmd === 'left') {
      const open = this.readDelimiter()
      const inner = this.parseSequence('__right__')
      const close = this.readDelimiter()
      const openEl = open ? `<mo fence="true" stretchy="true">${open}</mo>` : ''
      const closeEl = close ? `<mo fence="true" stretchy="true">${close}</mo>` : ''
      return { mathml: `<mrow>${openEl}${inner}${closeEl}</mrow>` }
    }
    if (cmd === 'right') {
      return { mathml: '' }
    }
    if (cmd === 'begin') {
      const env = this.readRawGroup().trim()
      return this.parseEnvironment(env)
    }
    if (cmd === 'end') {
      this.readRawGroup()
      return { mathml: '' }
    }
    if (cmd === '\\') {
      return { mathml: '<mo linebreak="newline"></mo>' }
    }
    if (
      cmd === '{' ||
      cmd === '}' ||
      cmd === '%' ||
      cmd === '$' ||
      cmd === '#' ||
      cmd === '&' ||
      cmd === '_'
    ) {
      return { mathml: `<mo>${escapeXml(cmd)}</mo>` }
    }
    if (cmd === '|') {
      return { mathml: '<mo>‖</mo>' }
    }
    if (cmd === 'not') {
      const next = this.parseAtom()
      return { mathml: `<mo≯</mo>${next.mathml}` }
    }

    return { mathml: `<mi>${escapeXml(cmd)}</mi>` }
  }

  private parseSequence(stopAt?: '}' | '__right__'): string {
    const items: ParsedItem[] = []
    let infixOp: 'over' | 'choose' | null = null
    let infixSplit = -1

    while (this.pos < this.len) {
      this.skipSpaces()
      if (this.pos >= this.len) break
      const ch = this.src[this.pos]

      if (stopAt === '}' && ch === '}') break

      if (ch === '\\') {
        const savedPos = this.pos
        this.pos++
        const cmd = this.readCommand()
        if (stopAt === '__right__' && cmd === 'right') break
        if (cmd === 'over' || cmd === 'choose') {
          infixOp = cmd
          infixSplit = items.length
          continue
        }
        if (cmd === 'limits' && items.length > 0) {
          items[items.length - 1].forceLimits = true
          continue
        }
        if (cmd === 'nolimits' && items.length > 0) {
          items[items.length - 1].forceNoLimits = true
          continue
        }
        this.pos = savedPos
      }

      if (ch === '}' && stopAt !== '}') {
        this.pos++
        continue
      }

      if (ch === '^' || ch === '_') {
        const isSup = ch === '^'
        this.pos++
        const script = this.parseAtom().mathml
        const baseItem = items.pop() ?? { mathml: '<mrow></mrow>' }
        let sub: string | null = isSup ? null : script
        let sup: string | null = isSup ? script : null

        this.skipSpaces()
        if (this.pos < this.len && (this.src[this.pos] === '_' || this.src[this.pos] === '^')) {
          const nextIsSup = this.src[this.pos] === '^'
          if (nextIsSup !== isSup) {
            this.pos++
            const second = this.parseAtom().mathml
            if (nextIsSup) sup = second
            else sub = second
          }
        }

        const useUnderOver =
          baseItem.isBigOp &&
          (baseItem.forceLimits || (!baseItem.forceNoLimits && this.displayMode))

        let combined: string
        if (sub !== null && sup !== null) {
          combined = useUnderOver
            ? `<munderover>${baseItem.mathml}${sub}${sup}</munderover>`
            : `<msubsup>${baseItem.mathml}${sub}${sup}</msubsup>`
        } else if (sub !== null) {
          combined = useUnderOver
            ? `<munder>${baseItem.mathml}${sub}</munder>`
            : `<msub>${baseItem.mathml}${sub}</msub>`
        } else {
          combined = useUnderOver
            ? `<mover>${baseItem.mathml}${sup}</mover>`
            : `<msup>${baseItem.mathml}${sup}</msup>`
        }
        items.push({ mathml: combined })
        continue
      }

      const atom = this.parseAtom()
      if (atom.mathml) items.push(atom)
    }

    if (infixOp && infixSplit !== -1) {
      const top = this.wrapRow(items.slice(0, infixSplit))
      const bot = this.wrapRow(items.slice(infixSplit))
      if (infixOp === 'choose') {
        return `<mrow><mo>(</mo><mfrac linethickness="0">${top}${bot}</mfrac><mo>)</mo></mrow>`
      }
      return `<mfrac>${top}${bot}</mfrac>`
    }

    return this.wrapRow(items)
  }

  parse(): string {
    return this.parseSequence()
  }
}

function splitTopLevel(input: string, delimiter: '\\\\' | '&'): string[] {
  const parts: string[] = []
  let depth = 0
  let envDepth = 0
  let start = 0
  const dLen = delimiter.length

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '\\') {
      if (input.startsWith('\\begin{', i)) {
        envDepth++
      } else if (input.startsWith('\\end{', i)) {
        envDepth = Math.max(0, envDepth - 1)
      } else if (
        delimiter === '\\\\' &&
        depth === 0 &&
        envDepth === 0 &&
        input.startsWith('\\\\', i)
      ) {
        parts.push(input.slice(start, i))
        start = i + dLen
        i++
        continue
      } else {
        i++
        continue
      }
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1)
    } else if (delimiter === '&' && depth === 0 && envDepth === 0 && ch === '&') {
      parts.push(input.slice(start, i))
      start = i + 1
    }
  }
  parts.push(input.slice(start))
  return parts
}

export function renderTexToMathML(tex: string, options: RenderTexOptions = {}): string {
  const displayMode = Boolean(options.displayMode)
  const displayAttr = displayMode ? 'block' : 'inline'
  const escapedTex = escapeXml(tex)

  try {
    const body = new TexParser(tex, displayMode).parse()
    return `<span class="katex"><math xmlns="http://www.w3.org/1998/Math/MathML" display="${displayAttr}"><semantics>${body}<annotation encoding="application/x-tex">${escapedTex}</annotation></semantics></math></span>`
  } catch {
    return `<span class="katex"><math xmlns="http://www.w3.org/1998/Math/MathML" display="${displayAttr}"><semantics><mtext>${escapedTex}</mtext><annotation encoding="application/x-tex">${escapedTex}</annotation></semantics></math></span>`
  }
}
