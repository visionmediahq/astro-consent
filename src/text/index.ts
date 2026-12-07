import de from './de.json'
import en from './en.json'
import nb from './nb.json'
import sv from './sv.json'

import { LANGS, type Lang } from './lang'

export { LANGS, type Lang }
export type Text = typeof sv

export const TEXTS: Record<Lang, Text> = { sv, en, de, nb }

/** Language codes that share another language's text: Norwegian "no" and Nynorsk "nn" read Bokmål. */
const ALIASES: Record<string, Lang> = { no: 'nb', nn: 'nb' }

/**
 * The language of the banner, placeholders and links: the `lang` prop when it
 * is given (non-empty), else the page's locale. The region subtag is dropped
 * ("en-GB" is "en"). Norwegian is `nb` (Bokmål): "nb", "no" and "nn" (and "nb-NO", "no-NO"…)
 * all give it. Anything unsupported is Swedish.
 */
export function resolveLang(prop?: string | null, currentLocale?: string | null): Lang {
  const raw = prop || currentLocale || ''
  const base = raw.toLowerCase().split(/[-_]/)[0]
  const lang = ALIASES[base] ?? base
  return (LANGS as readonly string[]).includes(lang) ? (lang as Lang) : 'sv'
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
