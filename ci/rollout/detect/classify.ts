// Classifies a site from what detect found: `notice`, `consent` or `needs-human` with one reason per
// line. The wire stage converts only `notice` and `consent`, so every doubt is a reason: an unknown
// counts as a problem, never as "probably fine".
import { neededParts, PARTS } from '../lib/daisyui'
import { servicesOf } from '../lib/report'
import type { ServiceSlug } from '../../../src/services'
import type { ScriptBuiltEmbed, ScriptHost } from './scripts'
import type { Classification, IframeInfo, Report } from '../types'

/** Everything detect found, plus what classify needs that the report does not keep. */
export type Findings = Omit<Report, 'classification' | 'reasons' | 'services'> & {
  /** From every detector; the same file may appear more than once. */
  parseErrors: { file: string; message: string }[]
  aliasImports: { file: string; specifier: string }[]
  multiFooterPages: { page: string; footers: number }[]
  /** Ruling 39: pages with their own <html> outside every layout. */
  ownHtmlPages: string[]
  /** Pages under a `[lang]`-style route parameter (review of #192); absent in older callers. */
  dynamicLangRoutes?: string[]
  /** Services of package <ConsentWidget> elements already in the source. */
  wired: ServiceSlug[]
  /** detectWidgets' reasons, each naming its file. */
  widgetReasons: string[]
  /** Embed URLs outside an `<iframe>`, in a `<script>` or an element attribute (#57). */
  scriptBuilt: ScriptBuiltEmbed[]
  /** Script hosts outside the registry and the agreed list (#36). */
  scriptHosts: ScriptHost[]
}

/** The Astro majors the package's peerDependencies accept. */
const ASTRO_MAJORS = [6, 7]

/** A src the browser resolves against the page: no scheme, not protocol-relative. */
const isRelative = (src: string): boolean => {
  const t = src.trim()
  return t !== '' && !t.startsWith('//') && !/^[a-z][a-z0-9+.-]*:/i.test(t)
}

/** The site's own domain, its www and its subdomains. */
const isOwnHost = (host: string, domains: string[]): boolean => domains.some((d) => host === d.toLowerCase() || host.endsWith(`.${d.toLowerCase()}`))

function iframeReason(frame: IframeInfo, domains: string[]): string | null {
  // Keyed on srcKind only: for an unresolved src, host and service are hints and decide nothing.
  if (frame.srcKind === 'unresolved') return `unresolved iframe src in ${frame.file}`
  const host = frame.host
  if (host === null) {
    const srcs = frame.src !== null ? [frame.src] : (frame.callSites ?? []).map((c) => c.src)
    const own = srcs.length > 0 && srcs.every((s) => s !== null && isRelative(s))
    return own ? null : `unknown iframe host in ${frame.file}`
  }
  const own = domains.some((d) => host === d.toLowerCase() || host === `www.${d.toLowerCase()}`)
  if (frame.service === null) return own ? null : `unregistered iframe host ${host}`
  if (frame.service === 'google-maps' || frame.service === 'google-calendar') return null
  // #173: wire does not convert YouTube yet; a person rewires it.
  if (frame.service === 'youtube') return `youtube iframe in ${frame.file}: rewire as <ConsentEmbed service="youtube">`
  return `iframe service ${frame.service} is not wired by this batch`
}

export function classify(f: Findings): { classification: Classification; reasons: string[] } {
  const reasons: string[] = []
  const add = (r: string): void => {
    if (!reasons.includes(r)) reasons.push(r)
  }

  const seenParse = new Set<string>()
  for (const e of f.parseErrors) {
    if (seenParse.has(e.file)) continue
    seenParse.add(e.file)
    add(`parse error in ${e.file}: ${e.message}`)
  }
  for (const a of f.aliasImports) add(`imports through path aliases are not followed: ${a.specifier}`)

  const unknown = [
    ...(f.astro.major === 0 ? ['astro'] : []),
    ...(f.css.tailwindMajor === null ? ['tailwindcss'] : []),
    ...(f.css.daisyuiMajor === null ? ['daisyui'] : []),
  ]
  if (unknown.length > 0) add(`unknown versions: ${unknown.join(', ')}`)
  if (f.astro.major !== 0 && !ASTRO_MAJORS.includes(f.astro.major)) add(`astro ${f.astro.major}: the package supports Astro 6 and 7`)
  if (f.css.tailwindMajor !== null && f.css.tailwindMajor < 4) add(`tailwind ${f.css.tailwindMajor}: @source needs Tailwind 4`)
  if (f.css.daisyuiMajor !== null && f.css.daisyuiMajor < 5) add(`daisyui ${f.css.daisyuiMajor}: the components need daisyUI 5`)
  // #101: an include/exclude list without the parts the banner uses ships it half-styled, and no
  // plugin at all (site 1283944887) ships a transparent banner with plain-text buttons.
  const daisy = f.css.daisyui
  if (daisy && f.css.daisyuiMajor !== null) {
    if (!daisy.plugin) add(`daisyui is installed but no CSS file loads it: add @plugin "daisyui" to ${f.css.entry ?? 'the CSS entry'}`)
    if (daisy.prefix) add(`daisyui prefix "${daisy.prefix}": the banner uses unprefixed class names`)
    const missing = neededParts(daisy.missing, servicesOf(f, f.wired).length > 0)
    // Wire adds them to a single list (wire/daisyui.ts); only what it cannot do is a reason. A
    // report stored before blocks were counted keeps the reason.
    const own = daisy.ownClasses
      .filter((c) => missing.some((p) => PARTS[p].base === c))
      .map((c) => `.${c}`)
      .join(', ')
    if (missing.length > 0 && (own || daisy.blocks !== 1)) {
      const why = own
        ? ` (the site uses ${own} itself, which daisyUI would restyle: scope it to the banner instead)`
        : daisy.blocks !== undefined
          ? ` (${daisy.blocks} @plugin "daisyui" blocks: wire edits only one)`
          : ''
      add(`daisyui include/exclude leaves out ${missing.join(', ')}, which the banner uses: add them to the @plugin "daisyui" list${why}`)
    }
  }

  if (f.config.path === '') add('no astro.config file')
  else if (!f.config.hasIntegrations && !f.config.isDefineConfigObject) {
    add(`config shape: ${f.config.path} has no integrations and is not defineConfig({…})`)
  }
  if (f.css.entry === null) add('no CSS entry with @import "tailwindcss"')

  const used = f.layouts.filter((l) => l.pages.length > 0)
  if (used.length === 0) add('no layout renders <html>/<body> for any page')
  else if (used.length > 1) add(`several layouts and no single shared one: ${used.map((l) => l.file).join(', ')}`)
  for (const m of f.multiFooterPages) add(`footer ambiguous: ${m.page} renders ${m.footers} footers`)
  for (const page of f.ownHtmlPages) add(`page renders its own <html>: ${page}`)
  // Review of #192: without Astro's i18n the components cannot know such a page's language, and
  // neither wire nor verify's language step can tell its pages apart.
  const dynamicLang = f.dynamicLangRoutes ?? []
  if (dynamicLang.length > 0 && !(f.languages?.astroI18n ?? false)) {
    add(`language from a route parameter (${dynamicLang[0]}): the pages it renders cannot be told apart, so the banner would stay Swedish on them (needs a human)`)
  }

  for (const frame of f.iframes) {
    const r = iframeReason(frame, f.domains)
    if (r !== null) add(r)
  }
  for (const e of f.scriptBuilt) add(`script-built embed ${e.service} in ${e.file} (${e.where})`)
  for (const h of f.scriptHosts) if (!isOwnHost(h.host, f.domains)) add(`unregistered script host ${h.host} in ${h.file}`)
  // #93: a Sentry load wire cannot point at the self-hosted bundle would stay on a CDN before consent.
  if (f.sentry?.status === 'needs-human') for (const r of f.sentry.reasons) add(`sentry bundle: ${r}`)
  for (const t of f.trackers) add(`tracker ${t}: the batch wires notice and consent only`)
  for (const b of f.banners) add(`existing banner: ${b}`)
  for (const r of f.widgetReasons) add(r)

  if (reasons.length > 0) return { classification: 'needs-human', reasons }
  return { classification: servicesOf(f, f.wired).length > 0 ? 'consent' : 'notice', reasons }
}
