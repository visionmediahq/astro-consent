// The language check (#156): a page under another language's folder (`/en/`, `/de/`) must not show
// the package's Swedish text in the banner (both views), an embed placeholder or the privacy links.
// Swedish there means a tag wire left without `lang` (or one the site set wrong). The site's own
// text inside a placeholder (an embed's `title`, a widget's slot) is not the package's and is never
// one of the fragments; the PR body lists it for the reviewer instead.
import type { Browser } from '@playwright/test'
import { languageOfRoute, siteLangOf, siteLangsOf } from '../detect/structure'
import { SERVICE_SLUGS, SERVICES, serviceText } from '../../../src/services'
import type { Text } from '../../../src/text/index'
import type { SiteLang } from '../types'
import { freshPage, gotoPage } from './requests'

export interface LanguageResult {
  path: string
  lang: SiteLang
  /** The Swedish fragments found on the page; empty when it passes. */
  found: string[]
  /** What was read: the banner and placeholders and links found, so an empty page is not a silent pass. */
  read: { banner: boolean; placeholders: number; links: boolean }
}

/** Every string leaf of a text file. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(strings)
  return []
}

/**
 * The pieces of Swedish text to look for: every sv.json string cut at its `{placeholders}` and
 * trimmed. A whole string counts from 4 characters ("Neka"), a cut piece from 5 ("Visa " of "Visa
 * {name}" is an English word too). A piece the page's own language also has (`except`: German's
 * "Statistik") is no evidence and is left out.
 */
export function swedishFragments(sv: Text, except?: Text): string[] {
  const own = except ? strings(except) : []
  const out = new Set<string>()
  for (const value of strings(sv)) {
    const pieces = value.split(/\{\w+\}/)
    const cut = pieces.length > 1
    for (const piece of pieces) {
      const t = piece.trim()
      if (t.length < (cut ? 5 : 4)) continue
      if (own.some((o) => o.includes(t))) continue
      out.add(t)
    }
  }
  return [...out]
}

/**
 * The Swedish service text the banner's settings view and the placeholders show, which lives in
 * services.ts, not sv.json (review of #192): each service's Swedish `name` where `lang`'s name
 * differs ("Google Kalender" on an English page, not on a German one), and every `description_sv`
 * that `lang`'s description is not.
 */
export function swedishServiceFragments(lang: SiteLang): string[] {
  const out = new Set<string>()
  for (const slug of SERVICE_SLUGS) {
    const own = serviceText(slug, lang)
    if (SERVICES[slug].name !== own.name) out.add(SERVICES[slug].name)
    if (SERVICES[slug].description_sv !== own.description) out.add(SERVICES[slug].description_sv)
  }
  return [...out]
}

/** The fragments found in any of `texts`, in the order of `fragments`. */
export function fragmentsIn(texts: string[], fragments: string[]): string[] {
  return fragments.filter((f) => texts.some((t) => t.includes(f)))
}

const norm = (path: string): string => (path.length > 1 ? path.replace(/\/+$/, '') : path)

/** The package's language of `path` (`/en/kontakt` → `en`), or null for Swedish and languages it has no text for. */
const langOf = (path: string): SiteLang | null => {
  const code = languageOfRoute(norm(path))
  return code !== null ? siteLangOf(code) : null
}

/**
 * The pages the language step reads: for each of `codes` the package speaks (en, de), the first
 * `max` built pages under its folder plus every one of them with an embed, in page order.
 */
export function languagePages(paths: string[], embedPaths: string[], codes: string[], max = 5): { path: string; lang: SiteLang }[] {
  const embeds = new Set(embedPaths.map(norm))
  const out: { path: string; lang: SiteLang }[] = []
  for (const lang of siteLangsOf(codes)) {
    const mine = paths.filter((p) => langOf(p) === lang)
    for (const [i, path] of mine.entries()) if (i < max || embeds.has(norm(path))) out.push({ path, lang })
  }
  return out
}

/** The first of `paths` under each of `codes` the package speaks: clip adds them to its pages (#156). */
export function firstLanguagePages(paths: string[], codes: string[]): string[] {
  return siteLangsOf(codes).flatMap((lang) => {
    const first = paths.find((p) => langOf(p) === lang)
    return first ? [first] : []
  })
}

// Passed as a string: tsx adds __name helpers to functions, which don't exist in the page.
const READ = `(() => {
  const visible = (el) => !!(el.offsetParent || el.getClientRects().length)
  const labels = (root) => [root, ...root.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label') || '').filter(Boolean)
  const of = (sel) => [...document.querySelectorAll(sel)].filter(visible)
  const banner = of('[data-consent-banner]')
  const placeholders = of('[data-consent-embed] [data-placeholder]')
  const links = of('[data-privacy-links]')
  const texts = [...banner, ...placeholders, ...links].flatMap((el) => [el.innerText || '', ...labels(el)])
  return { texts, banner: banner.length > 0, placeholders: placeholders.length, links: links.length > 0 }
})()`

/**
 * Reads each page in a fresh context (no stored choice, so the banner shows): the visible text and
 * labels of the banner, the placeholders and the privacy links, then the banner's settings view
 * (consent mode), opened as checkClip does. A page fails when any of `fragments(lang)` is there.
 */
export async function checkLanguage(
  browser: Browser,
  base: string,
  pages: { path: string; lang: SiteLang }[],
  fragments: (lang: SiteLang) => string[],
  opts: { stub?: boolean } = {},
): Promise<LanguageResult[]> {
  const results: LanguageResult[] = []
  for (const { path, lang } of pages) {
    const { context, page } = await freshPage(browser, opts.stub ?? true, { width: 1280, height: 800 })
    try {
      await gotoPage(page, base + path)
      await page.waitForTimeout(300)
      type Read = { texts: string[]; banner: boolean; placeholders: number; links: boolean }
      const first = (await page.evaluate(READ)) as Read
      const texts = [...first.texts]
      const settings = page.locator('[data-consent-banner] [data-consent-action="settings"]')
      if (await settings.isVisible().catch(() => false)) {
        // The button's own click: a covered button would make Playwright's wait 30 s (review of #140).
        await settings.evaluate((b) => (b as HTMLElement).click())
        await page.waitForTimeout(200)
        texts.push(...((await page.evaluate(READ)) as Read).texts)
      }
      results.push({ path, lang, found: fragmentsIn(texts, fragments(lang)), read: { banner: first.banner, placeholders: first.placeholders, links: first.links } })
    } finally {
      await context.close()
    }
  }
  return results
}
