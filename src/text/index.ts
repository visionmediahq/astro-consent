import de from './de.json'
import en from './en.json'
import sv from './sv.json'

import { LANGS, type Lang } from './lang'

export { LANGS, type Lang }
export type Text = typeof sv

export const TEXTS: Record<Lang, Text> = { sv, en, de }

/**
 * The language of the banner, placeholders and links: the `lang` prop when it
 * is given (non-empty), else the page's locale. The region subtag is dropped
 * ("en-GB" is "en"). Anything unsupported is Swedish.
 */
export function resolveLang(prop?: string | null, currentLocale?: string | null): Lang {
  const raw = prop || currentLocale || ''
  const base = raw.toLowerCase().split(/[-_]/)[0]
  return (LANGS as readonly string[]).includes(base) ? (base as Lang) : 'sv'
}

/**
 * The `lang` attribute for a component root that renders text in `resolveLang(prop, currentLocale)`:
 * that language, except Swedish on a Swedish page or one whose language is not given, which needs
 * none. Swedish fallback text on a page in an unsupported language gets "sv", so a screen reader
 * does not read it with the page's voice (#156).
 */
export function langAttribute(prop?: string | null, currentLocale?: string | null): Lang | undefined {
  const lang = resolveLang(prop, currentLocale)
  if (lang !== 'sv') return lang
  const requested = (prop || currentLocale || '').toLowerCase().split(/[-_]/)[0]
  return requested === '' || requested === 'sv' ? undefined : 'sv'
}
