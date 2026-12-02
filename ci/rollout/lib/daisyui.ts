// The daisyUI parts the package's markup uses (#101). A site that loads daisyUI with an `include:`
// list without them, or an `exclude:` list with them, ships the banner half-styled: no card padding,
// Neka and Acceptera alla touching, bare checkboxes for the category switches. detect reads the
// `@plugin "daisyui"` block; wire adds the missing parts to its list (unless the site uses one of
// their class names itself); verify step 2 looks for each part in the built CSS.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Part (daisyUI's name in `include:`/`exclude:`) → a class the package uses that only that part
 * styles, and the class a site might style itself. The marker is a modifier, not the base class, so
 * a site's own `.card` or `.toggle` rule does not pass for daisyUI's.
 */
export const PARTS = {
  button: { marker: 'btn-ghost', base: 'btn' },
  card: { marker: 'card-body', base: 'card' },
  toggle: { marker: 'toggle-sm', base: 'toggle' },
  badge: { marker: 'badge-neutral', base: 'badge' },
  link: { marker: 'link-hover', base: 'link' },
  // The embed placeholder's "Visa alltid"; the banner's own switches are toggles.
  checkbox: { marker: 'checkbox-sm', base: 'checkbox', embedsOnly: true },
} as const
// `rounded-box` needs no part: daisyUI's theme extension defines the `box` radius, which no
// include list filters (a demo build with `include: button, link` still has it).

export type Part = keyof typeof PARTS
const NAMES = Object.keys(PARTS) as Part[]

/** Of `parts`, those the site needs: the embed-only ones only when it has a service. */
export function neededParts(parts: readonly Part[], embeds: boolean): Part[] {
  return parts.filter((p) => embeds || !('embedsOnly' in PARTS[p]))
}

export interface DaisyuiPlugin {
  /** An `@plugin "daisyui"` (not `daisyui/theme`) in one of the site's CSS files. */
  plugin: boolean
  /**
   * How many `@plugin "daisyui"` statements there are; wire edits a list only when there is one.
   * Absent in reports written before wire edited the list.
   */
  blocks?: number
  /** Parts the package needs that the plugin's `include:`/`exclude:` leave out. */
  missing: Part[]
  /** The plugin's `prefix:` option; the package's class names are unprefixed. */
  prefix: string
  /**
   * Of the missing parts, those whose base class the site uses itself (a client site's own `.card`):
   * a rule in its CSS or a component `<style>`, or the class in its markup.
   */
  ownClasses: string[]
}

const PLUGIN = /@plugin\s+["']daisyui["']\s*(?:;|\{([^}]*)\})/g

/** `css` with each comment blanked to spaces (newlines kept), so offsets still match the text. */
const blankComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))

const unquote = (s: string): string => s.replace(/^["']|["']$/g, '')

const listOf = (value: string): string[] =>
  value
    .split(',')
    .map((s) => unquote(s.trim()))
    .filter(Boolean)

const word = (name: string): string => String.raw`(?<![\w$-])${name}(?![\w$-])`

/** A selector `.base` (not `.base-row`) in CSS text. */
const styles = (css: string, base: string): boolean => new RegExp(String.raw`\.${base}(?![\w-])`).test(css)

/**
 * Whether markup (an .astro, .jsx, … file) uses class `base`: in a `class`/`className` string, a
 * string or object key in a `class:list={…}` or `className={…}` expression, or a rule in its
 * `<style>`. Prose and scripts that name it do not count.
 */
function markupUses(text: string, base: string): boolean {
  const token = new RegExp(word(base))
  for (const m of text.matchAll(/\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) if (token.test(m[1] ?? m[2]!)) return true
  for (const m of text.matchAll(/\b(?:class(?:Name)?|class:list)\s*=\s*\{/g)) {
    let depth = 1
    let i = m.index + m[0].length
    const from = i
    for (; i < text.length && depth > 0; i++) depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0
    const expr = text.slice(from, i - 1)
    for (const s of expr.matchAll(/(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g)) if (token.test(s[2]!)) return true
    if (new RegExp(String.raw`${word(base)}\s*:`).test(expr)) return true
  }
  for (const m of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) if (styles(m[1]!.replace(/\/\*[\s\S]*?\*\//g, ''), base)) return true
  return false
}

/**
 * Every `@plugin "daisyui"` block in `cssTexts`; comments are ignored. `markup` is the text of the
 * site's own components and pages, read only for the classes it uses.
 */
export function readDaisyuiPlugin(cssTexts: string[], markup: string[] = []): DaisyuiPlugin {
  const texts = cssTexts.map((css) => css.replace(/\/\*[\s\S]*?\*\//g, ''))
  const missing = new Set<Part>()
  let blocks = 0
  let prefix = ''
  for (const text of texts) {
    for (const m of text.matchAll(PLUGIN)) {
      blocks++
      const options = new Map<string, string>()
      for (const decl of (m[1] ?? '').split(';')) {
        const colon = decl.indexOf(':')
        if (colon > 0) options.set(decl.slice(0, colon).trim(), decl.slice(colon + 1).trim())
      }
      const include = options.has('include') ? listOf(options.get('include')!) : null
      const exclude = options.has('exclude') ? listOf(options.get('exclude')!) : []
      for (const part of NAMES) if ((include && !include.includes(part)) || exclude.includes(part)) missing.add(part)
      prefix ||= unquote(options.get('prefix') ?? '')
    }
  }
  const parts = NAMES.filter((p) => missing.has(p))
  const ownClasses = parts
    .map((p) => PARTS[p].base)
    .filter((base) => texts.some((text) => styles(text, base)) || markup.some((text) => markupUses(text, base)))
  return { plugin: blocks > 0, blocks, missing: parts, prefix, ownClasses }
}

/** One splice of a `@plugin "daisyui"` list: offsets into the CSS text it was planned on. */
export interface ListEdit {
  option: 'include' | 'exclude'
  start: number
  end: number
  text: string
}

interface Item {
  name: string
  raw: string
  start: number
  end: number
}

/**
 * The edits that make every `@plugin "daisyui"` block in `css` build `needed`: an `include:` list
 * gets the missing parts after its last item (quoted like its first), and an `exclude:` list loses
 * them, with the separator before each; an `exclude:` of nothing else is removed, with its line
 * when it has one to itself. Comments outside the removed items stay. No edit when nothing is missing.
 */
export function daisyuiListEdits(css: string, needed: readonly Part[]): ListEdit[] {
  const text = blankComments(css)
  const edits: ListEdit[] = []
  for (const m of text.matchAll(PLUGIN)) {
    if (m[1] === undefined) continue
    const body = m.index + m[0].indexOf('{') + 1
    let declStart = body
    for (const decl of m[1].split(';')) {
      const declEnd = declStart + decl.length
      const colon = decl.indexOf(':')
      const option = colon > 0 ? decl.slice(0, colon).trim() : ''
      if (option === 'include' || option === 'exclude') {
        const valueStart = declStart + colon + 1
        const items: Item[] = []
        for (const it of text.slice(valueStart, declEnd).matchAll(/[^,]+/g)) {
          const lead = it[0].length - it[0].trimStart().length
          const raw = it[0].trim()
          if (raw === '') continue
          const start = valueStart + it.index + lead
          items.push({ name: unquote(raw), raw, start, end: start + raw.length })
        }
        const names = items.map((i) => i.name)
        if (option === 'include') {
          const add = needed.filter((p) => !names.includes(p))
          if (add.length > 0) {
            const q = /^["']/.exec(items[0]?.raw ?? '')?.[0] ?? ''
            const at = items.at(-1)?.end ?? valueStart
            const list = add.map((p) => `${q}${p}${q}`).join(', ')
            edits.push({ option, start: at, end: at, text: items.length > 0 ? `, ${list}` : ` ${list}` })
          }
        } else if (items.some((i) => needed.includes(i.name as Part))) {
          const kept = items.filter((i) => !needed.includes(i.name as Part))
          if (kept.length > 0) {
            // Each kept item after the first keeps the separator (and comments) that came before it.
            let out = css.slice(kept[0]!.start, kept[0]!.end)
            for (const k of kept.slice(1)) out += css.slice(items[items.indexOf(k) - 1]!.end, k.end)
            edits.push({ option, start: items[0]!.start, end: items.at(-1)!.end, text: out })
          } else {
            let start = declStart + (decl.length - decl.trimStart().length)
            // Past the `;` when there is one (the last declaration may have none).
            let end = declEnd < body + m[1].length ? declEnd + 1 : declStart + decl.trimEnd().length
            const lineStart = text.lastIndexOf('\n', start - 1) + 1
            const after = /^[ \t]*(?:\r?\n|$)/.exec(text.slice(end))
            if (/^[ \t]*$/.test(text.slice(lineStart, start)) && after && after[0].includes('\n')) {
              start = lineStart
              end += after[0].length
            } else end += /^[ \t]*/.exec(text.slice(end))![0].length
            edits.push({ option, start, end, text: '' })
          }
        }
      }
      declStart = declEnd + 1
    }
  }
  return edits
}

/** Parts whose marker class has no rule in the built CSS (verify step 2). */
export function partsMissingFromBuild(cssTexts: string[]): Part[] {
  return NAMES.filter((part) => !cssTexts.some((css) => new RegExp(String.raw`\.${PARTS[part].marker}(?![\w-])`).test(css)))
}

/** The CSS a build ships: every `.css` file under `dist`, and the `<style>` blocks of its HTML (Astro inlines small sheets). */
export function builtCss(dist: string): string[] {
  let files: string[]
  try {
    files = readdirSync(dist, { recursive: true, encoding: 'utf8' })
  } catch {
    return []
  }
  const out: string[] = []
  for (const file of files.sort()) {
    const path = join(dist, file)
    if (/\.css$/i.test(file) && statSync(path).isFile()) out.push(readFileSync(path, 'utf8'))
    else if (/\.html?$/i.test(file) && statSync(path).isFile())
      for (const m of readFileSync(path, 'utf8').matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) out.push(m[1]!)
  }
  return out
}
