// The language wiring of a multilingual site (#156), edited in place: `lang` on the package's
// component tags the site already renders, and `policy_urls.<lang>` in an existing privacy.json.
// It reads each file's current text, so `wire` runs it on its own planned output and the
// site-language flow on a site whose banner is live. Nothing is written here.
//
// A tag without `lang` gets one from where it is rendered (pages under `/<lang>/` for each language
// the package has text for, en and de; every other page is Swedish):
//   - a page: `lang="<lang>"` under its language's folder, nothing on a Swedish page;
//   - any other file (layout, footer, component): a refusal on a site with aliased .astro imports
//     (the render graph cannot see them); nothing when only Swedish pages render it;
//     `lang={lang}` when it declares `lang` (from Astro.props or a frontmatter const/let);
//     else `lang="<lang>"` when only that language's pages render it; else a refusal (needs a human).
// On a site with Astro's i18n no tag is edited: the components read Astro.currentLocale.
import ts from 'typescript'
import { type AstroNode, parseAstro } from '../lib/astro-ast'
import { languagesOfReport } from '../lib/report'
import { globToRegExp, type SiteFiles } from '../lib/site-files'
import { aliasedAstroImports, astroImports } from '../lib/site-imports'
import { importsOf, parseModule } from '../lib/ts-ast'
import { isRoute, languageOfRoute, routeOf, siteLangOf, siteLangsOf } from '../detect/structure'
import type { Edit, Report, SiteLang, WirePlan } from '../types'
import { applyEdits } from './engine'
import { componentPath, type PackageComponent } from './markup'
import { PRIVACY_JSON } from './privacy'

export type LangPlan = { ok: true; edits: Edit[]; notes: string[] } | { ok: false; reasons: string[] }

/** The site-language flow's branch (`run.ts lang`): a live banner gets the site's other languages. */
export const LANG_BRANCH = 'site-language'
export const LANG_COMMIT_MESSAGE = 'feat: samtyckesbannern på sajtens språk (astro-consent)'

const COMPONENTS: PackageComponent[] = ['ConsentBanner', 'PrivacyLinks', 'ConsentEmbed', 'ConsentWidget']

/** What a page's text is: one of the package's languages, or Swedish (a Swedish route, or one in a language it has no text for). */
type PageLang = SiteLang | 'sv'

interface Parsed {
  text: string
  root: AstroNode
  frontmatter: string
  /** Local name → package component, for the package's default imports. */
  own: Map<string, PackageComponent>
}

/** Whether the frontmatter declares a top-level `lang`: `const { lang } = Astro.props`, `let lang = …`. */
export function declaresLang(frontmatter: string): boolean {
  if (!frontmatter.includes('lang')) return false
  const binds = (name: ts.BindingName): boolean => {
    if (ts.isIdentifier(name)) return name.text === 'lang'
    return name.elements.some((e) => !ts.isOmittedExpression(e) && binds(e.name))
  }
  return parseModule(frontmatter).statements.some(
    (s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => binds(d.name)),
  )
}

/** Component uses under `root`, in document order. */
function uses(root: AstroNode): AstroNode[] {
  const out: AstroNode[] = []
  const visit = (n: AstroNode): void => {
    if (n.type === 'component') out.push(n)
    n.children.forEach(visit)
  }
  visit(root)
  return out
}

/** "Swedish and en pages", "Swedish, de and en pages". */
function describeLangs(langs: Set<PageLang>): string {
  const names = [...langs].sort((a, b) => (a === 'sv' ? -1 : b === 'sv' ? 1 : a.localeCompare(b))).map((l) => (l === 'sv' ? 'Swedish' : l))
  return `${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]} pages`
}

/** The JSON-encoded policy URLs per language, in the order given. */
const urlsText = (urls: [string, string][]): string => `{ ${urls.map(([l, u]) => `${JSON.stringify(l)}: ${JSON.stringify(u)}`).join(', ')} }`

/**
 * `policy_urls.<lang>` for each language with a policy page that privacy.json does not have yet.
 * A missing `policy_urls` is inserted as the last key, in the file's own indentation and line
 * endings, and nothing else moves. Languages added to an existing `policy_urls` need the file to be
 * exactly as JSON.stringify writes it (wire's own format), which is then rewritten with them.
 */
function planPrivacy(files: SiteFiles, report: Report, langs: SiteLang[], edits: Edit[], notes: string[], reasons: string[]): void {
  const pages = languagesOfReport(report).policyPages
  for (const lang of langs) if (!pages[lang]) notes.push(`${lang}: no policy page found, so ${lang} pages link to policy_url`)
  const wanted = langs.filter((l) => pages[l])
  if (wanted.length === 0) return
  if (!files.exists(PRIVACY_JSON)) {
    notes.push(`no ${PRIVACY_JSON}: policy_urls not added`)
    return
  }
  const text = files.read(PRIVACY_JSON)
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    reasons.push(`${PRIVACY_JSON}: not valid JSON`)
    return
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    reasons.push(`${PRIVACY_JSON}: not a JSON object`)
    return
  }
  const obj = json as Record<string, unknown>
  const domain = report.domains[0]
  const existing = obj['policy_urls']
  if (existing !== undefined && (typeof existing !== 'object' || existing === null || Array.isArray(existing))) {
    reasons.push(`${PRIVACY_JSON}: policy_urls is not an object`)
    return
  }
  const have = (existing ?? {}) as Record<string, unknown>
  const missing = wanted.filter((l) => !Object.hasOwn(have, l))
  if (missing.length === 0) return
  if (!domain) {
    reasons.push(`${PRIVACY_JSON}: no domain for policy_urls (policy pages ${missing.map((l) => pages[l]).join(', ')})`)
    return
  }
  const urls = missing.map((l): [string, string] => [l, `https://${domain}${pages[l]!}`])
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? ''
  const target = `policy_urls (${PRIVACY_JSON})`
  if (existing === undefined) {
    const close = text.lastIndexOf('}')
    const before = text.slice(0, close).trimEnd()
    const at = before.length
    const multiline = indent !== ''
    const sep = before.endsWith('{') ? '' : ','
    const insert = multiline ? `${sep}${eol}${indent}"policy_urls": ${urlsText(urls)}` : `${sep} "policy_urls": ${urlsText(urls)}`
    const after = text.slice(0, at) + insert + text.slice(at)
    if (JSON.stringify((JSON.parse(after) as Record<string, unknown>)['policy_urls']) !== JSON.stringify(Object.fromEntries(urls))) {
      reasons.push(`${PRIVACY_JSON}: could not add policy_urls in place: add ${urlsText(urls)} by hand`)
      return
    }
    edits.push({ file: PRIVACY_JSON, start: at, end: at, text: insert, target })
    return
  }
  const canonical = (o: unknown): string => `${JSON.stringify(o, null, indent || 2).replaceAll('\n', eol)}${eol}`
  if (text !== canonical(obj) && text !== canonical(obj).slice(0, -eol.length)) {
    reasons.push(
      `${PRIVACY_JSON}: policy_urls has no ${missing.join(', ')} and the file is not formatted as JSON.stringify writes it: add ${urls.map(([l, u]) => `${JSON.stringify(l)}: ${JSON.stringify(u)}`).join(', ')} by hand`,
    )
    return
  }
  const next = { ...obj, policy_urls: { ...have, ...Object.fromEntries(urls) } }
  const out = text.endsWith(eol) ? canonical(next) : canonical(next).slice(0, -eol.length)
  edits.push({ file: PRIVACY_JSON, start: 0, end: text.length, text: out, target })
}

/**
 * The in-place language edits for `report`'s site, on the current text of `files`. No edits for a
 * site without another language the package has text for (en, de); on a site with Astro's i18n,
 * only privacy.json. Running it on its own output plans nothing.
 */
export function planLang(files: SiteFiles, report: Report): LangPlan {
  const info = languagesOfReport(report)
  const langs = siteLangsOf(info.codes)
  if (langs.length === 0) return { ok: true, edits: [], notes: [] }
  const edits: Edit[] = []
  const notes: string[] = []
  const reasons: string[] = []

  if (info.astroI18n) notes.push('Astro i18n: the components follow Astro.currentLocale, no lang passed')
  else planTags(files, edits, reasons)
  planPrivacy(files, report, langs, edits, notes, reasons)

  return reasons.length ? { ok: false, reasons } : { ok: true, edits, notes }
}

function planTags(files: SiteFiles, edits: Edit[], reasons: string[]): void {
  const parsed = new Map<string, Parsed>()
  const specs = new Map(COMPONENTS.map((c) => [componentPath(c), c]))
  for (const file of files.list('src/**/*.astro')) {
    const text = files.read(file)
    let tree: ReturnType<typeof parseAstro>
    try {
      tree = parseAstro(text)
    } catch (e) {
      // Only a file that may hold a package tag matters; detect reports the others.
      if (text.includes('astro-consent/components/')) reasons.push(`${file}: does not parse (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`)
      continue
    }
    const frontmatter = tree.frontmatter?.text ?? ''
    const own = new Map<string, PackageComponent>()
    for (const imp of importsOf(parseModule(frontmatter))) {
      const c = specs.get(imp.from)
      if (c && imp.defaultName && !imp.typeOnly) own.set(imp.defaultName, c)
    }
    parsed.set(file, { text, root: tree.root, frontmatter, own })
  }

  // Who renders whom, through relative `.astro` imports (aliases are not followed: see below).
  const renderedBy = new Map<string, Set<string>>()
  for (const [file, p] of parsed) {
    const imports = astroImports(file, p.frontmatter)
    for (const u of uses(p.root)) {
      const target = imports.get(u.name ?? '')
      if (target && parsed.has(target)) renderedBy.set(target, new Set([...(renderedBy.get(target) ?? []), file]))
    }
  }
  const isPage = (f: string): boolean => f.startsWith('src/pages/') && isRoute(f)
  const pageLang = (page: string): PageLang => {
    const code = languageOfRoute(routeOf(page))
    return (code !== null ? siteLangOf(code) : null) ?? 'sv'
  }
  /** The languages of the pages that render `file`. */
  const langsOf = (file: string): Set<PageLang> => {
    const seen = new Set<string>()
    const out = new Set<PageLang>()
    const visit = (f: string): void => {
      if (seen.has(f)) return
      seen.add(f)
      if (isPage(f)) out.add(pageLang(f))
      for (const by of renderedBy.get(f) ?? []) visit(by)
    }
    visit(file)
    return out
  }
  let aliases: boolean | null = null
  const hasAliases = (): boolean => (aliases ??= aliasedAstroImports(files).length > 0)

  for (const [file, p] of parsed) {
    if (p.own.size === 0) continue
    const tags = uses(p.root).filter((n) => p.own.has(n.name ?? '') && !n.attributes.some((a) => a.name === 'lang'))
    if (tags.length === 0) continue
    let value: string | null
    if (isPage(file)) {
      const lang = pageLang(file)
      value = lang === 'sv' ? null : `"${lang}"`
    } else {
      // The render graph follows relative imports only. With aliased .astro imports on the site, a
      // page may render this file through one, so the languages found are not all of them: a file
      // that looks Swedish-only could be on English pages too (review of #192). Never guessed.
      if (hasAliases()) {
        reasons.push(`${file}: the site imports .astro files through path aliases, which are not followed, so the pages that render it are unknown (needs a human)`)
        continue
      }
      const langs = langsOf(file)
      const foreign = [...langs].filter((l) => l !== 'sv')
      if (foreign.length === 0) value = null
      else if (declaresLang(p.frontmatter)) value = '{lang}'
      else if (langs.size === 1) value = `"${foreign[0]!}"`
      else {
        const names = [...new Set(tags.map((t) => p.own.get(t.name!)!))]
        reasons.push(
          `${file}: ${names.map((n) => `<${n}>`).join(', ')} ${names.length > 1 ? 'are' : 'is'} rendered on ${describeLangs(langs)} and the file has no lang variable or prop to pass (needs a human)`,
        )
        continue
      }
    }
    if (value === null) continue
    for (const tag of tags) {
      const last = tag.attributes.at(-1)
      const at = last ? last.end : tag.start + 1 + (tag.name ?? '').length
      edits.push({ file, start: at, end: at, text: ` lang=${value}`, target: `lang on <${tag.name}> (${file}:${lineOf(p.text, tag.start)})` })
    }
  }
}

const lineOf = (text: string, pos: number): number => text.slice(0, pos).split('\n').length

/** `files` with some paths' text replaced or added: what a plan's output reads like before it is written. */
export function overlaySite(files: SiteFiles, texts: ReadonlyMap<string, string>): SiteFiles {
  const extra = [...texts.keys()]
  return {
    root: files.root,
    list: (glob) => [...new Set([...files.list(glob), ...extra.filter((p) => globToRegExp(glob).test(p))])].sort(),
    read: (path) => texts.get(path) ?? files.read(path),
    exists: (path) => texts.has(path) || files.exists(path),
  }
}

/**
 * `plan` with `lang` folded in: `lang` are edits to the text `plan` produces (planLang on wire's
 * output), `plan`'s are offsets into the files as they are. An insertion that falls inside text the
 * plan inserts (a new `<ConsentBanner />`, a wrapped embed) goes into that edit's text; any other is
 * moved to its offset in the file as it is. New files take theirs directly. The result applies to
 * the original files like any plan, so the fonts and Sentry edits still compose with it.
 */
export function withLang(read: (path: string) => string, plan: Extract<WirePlan, { ok: true }>, lang: readonly Edit[]): Extract<WirePlan, { ok: true }> {
  if (lang.length === 0) return plan
  for (const e of lang) if (e.start !== e.end && plan.newFiles.every((f) => f.path !== e.file)) throw new Error(`withLang: ${e.target} is not an insertion`)
  const newFiles = plan.newFiles.map((f) => {
    const mine = lang.filter((e) => e.file === f.path)
    return mine.length ? { ...f, text: applyEdits(f.text, mine) } : f
  })
  const edits = plan.edits.map((e) => ({ ...e }))
  const added: Edit[] = []
  for (const file of [...new Set(lang.map((e) => e.file))]) {
    if (plan.newFiles.some((f) => f.path === file)) continue
    // Edits in applyEdits' order: by start, an insert before a replace at one offset, else plan order.
    const base = edits
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e.file === file)
      .sort((a, b) => a.e.start - b.e.start || (a.e.end - a.e.start === 0 ? 0 : 1) - (b.e.end - b.e.start === 0 ? 0 : 1) || a.i - b.i)
      .map(({ e }) => e)
    const original = read(file)
    // The later inserts, from the last back, so an earlier one's offset in a base text holds.
    for (const l of lang.filter((e) => e.file === file).sort((a, b) => b.start - a.start)) {
      let orig = 0
      let post = 0
      let placed = false
      for (const e of base) {
        const span = e.start - orig
        if (l.start < post + span) {
          added.push({ ...l, start: orig + (l.start - post), end: orig + (l.start - post) })
          placed = true
          break
        }
        post += span
        const len = e.text.length
        if (l.start <= post + len) {
          const at = l.start - post
          e.text = e.text.slice(0, at) + l.text + e.text.slice(at)
          placed = true
          break
        }
        post += len
        orig = e.end
      }
      if (!placed) {
        const at = orig + (l.start - post)
        if (at > original.length) throw new Error(`withLang: ${l.target} is past the end of ${file}`)
        added.push({ ...l, start: at, end: at })
      }
    }
  }
  return { ...plan, edits: [...edits, ...added], newFiles }
}

/**
 * The package embed and widget tags that carry `lang` and a `title` the site wrote, for the PR body:
 * the reviewer checks that the site's own text on those pages is in the page's language (verify
 * does not read it).
 */
export function siteTextEmbeds(files: SiteFiles): { file: string; line: number; title: string }[] {
  const out: { file: string; line: number; title: string }[] = []
  const specs = new Set([componentPath('ConsentEmbed'), componentPath('ConsentWidget')])
  for (const file of files.list('src/**/*.astro')) {
    const text = files.read(file)
    if (!text.includes('astro-consent/components/')) continue
    let tree: ReturnType<typeof parseAstro>
    try {
      tree = parseAstro(text)
    } catch {
      continue
    }
    const names = new Set(importsOf(parseModule(tree.frontmatter?.text ?? '')).filter((i) => specs.has(i.from) && i.defaultName && !i.typeOnly).map((i) => i.defaultName!))
    for (const tag of uses(tree.root)) {
      if (!names.has(tag.name ?? '') || !tag.attributes.some((a) => a.name === 'lang')) continue
      const title = tag.attributes.find((a) => a.name === 'title')
      if (title) out.push({ file, line: lineOf(text, tag.start), title: title.kind === 'expression' ? `{${title.value}}` : title.value })
    }
  }
  return out
}
