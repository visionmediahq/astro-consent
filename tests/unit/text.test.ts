import { expect, test } from 'vitest'
import { LANGS, TEXTS, langAttribute, resolveLang } from '../../src/text/index'

const sv = TEXTS.sv

function keysOf(value: unknown, prefix = ''): string[] {
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([k, v]) => keysOf(v, prefix ? `${prefix}.${k}` : k)).sort()
  }
  return [prefix]
}

function valueAt(root: unknown, key: string): unknown {
  return key.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], root)
}

function get(key: string): unknown {
  return valueAt(sv, key)
}

function allStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(allStrings)
  return []
}

const KEYS = [
  'region',
  'notice.title', 'notice.body', 'notice.ok', 'notice.more',
  'consent.title', 'consent.body', 'consent.acceptAll', 'consent.decline', 'consent.settings',
  'consent.save', 'consent.back', 'consent.more', 'consent.alwaysOn', 'consent.serviceRow',
  'categories.necessary.label', 'categories.necessary.description',
  'categories.external.label', 'categories.external.description',
  'categories.statistics.label', 'categories.statistics.description',
  'categories.marketing.label', 'categories.marketing.description',
  'embed.show', 'embed.remember', 'embed.info', 'embed.open', 'embed.unavailable',
  'links.settings', 'links.policy',
]

test('sv.json has every key the components and runtime use', () => {
  for (const key of KEYS) {
    const value = get(key)
    expect(typeof value, key).toBe('string')
    expect(value, key).not.toBe('')
  }
})

test('no string claims there are no cookies or no third parties', () => {
  for (const lang of LANGS) {
    const strings = allStrings(TEXTS[lang])
    expect(strings.length, lang).toBeGreaterThan(0)
    for (const text of strings) {
      expect(text, lang).not.toMatch(/inga (spårnings)?cookies|inga tredjepart|inga externa/i)
      expect(text, lang).not.toMatch(/\bno (tracking )?cookies|\bno third[- ]part|\bno external/i)
    }
  }
})

// Lighthouse's SEO audit "link-text" fails a link whose whole text is a generic phrase from its
// blocklist ("Läs mer", "Read more", "mer", "här", …). The notice link renders on every page of a
// notice-mode site, so a generic text costs every page 8 SEO points. consent.more is in the
// CONSENT_VERSION hash, so changing it would ask every visitor again; it stays as it is for now.
const GENERIC_LINK_TEXT = [
  'läs mer', 'mer', 'här', 'klicka här', 'mer info', 'mer information', 'fortsätt', 'start',
  'read more', 'more', 'here', 'click here', 'learn more', 'more info', 'more information', 'continue', 'go',
]

test('the notice link text says where it leads (Lighthouse link-text)', () => {
  for (const lang of LANGS) {
    const text = TEXTS[lang].notice.more.trim().toLowerCase().replace(/[.!?…]+$/, '')
    expect(GENERIC_LINK_TEXT, `${lang}: "${TEXTS[lang].notice.more}"`).not.toContain(text)
  }
})

test('every language file has exactly the keys of sv.json, none empty', () => {
  for (const lang of LANGS) expect(keysOf(TEXTS[lang]), lang).toEqual(keysOf(TEXTS.sv))
  for (const lang of LANGS) for (const s of allStrings(TEXTS[lang])) expect(s.trim(), lang).not.toBe('')
})

test('every placeholder in a Swedish value is in the other languages too', () => {
  const placeholders = (v: unknown) => [...new Set(String(v).match(/\{\w+\}/g) ?? [])].sort()
  for (const lang of LANGS) {
    for (const key of keysOf(TEXTS.sv)) {
      expect(placeholders(valueAt(TEXTS[lang], key)), `${lang} ${key}`).toEqual(placeholders(valueAt(TEXTS.sv, key)))
    }
  }
})

test('resolveLang: the prop wins, normalised; unsupported is Swedish', () => {
  expect(resolveLang('en')).toBe('en')
  expect(resolveLang('en-GB')).toBe('en')
  expect(resolveLang('EN')).toBe('en')
  expect(resolveLang('fr', 'en')).toBe('sv')
  // #163: German is supported, from the prop or the page's locale.
  expect(resolveLang('de')).toBe('de')
  expect(resolveLang('de-AT')).toBe('de')
  expect(resolveLang(undefined, 'de')).toBe('de')
  // Norwegian is "nb": "no", "nn" and region variants all read Bokmål.
  for (const code of ['nb', 'NB', 'nb-NO', 'nb_NO', 'no', 'no-NO', 'nn', 'nn-NO']) expect(resolveLang(code), code).toBe('nb')
  expect(resolveLang(undefined, 'nb')).toBe('nb')
  expect(resolveLang(undefined, 'no')).toBe('nb')
  expect(resolveLang('', 'nn-NO')).toBe('nb')
  expect(resolveLang('sv', 'nb')).toBe('sv')
  expect(resolveLang('da')).toBe('sv')
  expect(resolveLang('nob')).toBe('sv')
  expect(resolveLang('', 'en')).toBe('en')
  expect(resolveLang(undefined, 'en')).toBe('en')
  expect(resolveLang(undefined, 'sv')).toBe('sv')
  expect(resolveLang(undefined, undefined)).toBe('sv')
  expect(resolveLang(null, 'fr')).toBe('sv')
})

test('placeholders are consistent', () => {
  expect(get('embed.show')).toContain('{name}')
  expect(get('embed.show')).not.toContain('{title}')
  expect(get('embed.remember')).toContain('{name}')
  expect(get('embed.info')).toContain('{title}')
  expect(get('embed.info')).toContain('{name}')
  expect(get('embed.open')).toContain('{name}')
  expect(get('consent.serviceRow')).toContain('{name}')
})

test('the button labels are the agreed Swedish wording', () => {
  expect(get('consent.acceptAll')).toBe('Acceptera alla')
  expect(get('consent.decline')).toBe('Neka')
  expect(get('consent.settings')).toBe('Inställningar')
  expect(get('consent.save')).toBe('Spara val')
  expect(get('categories.necessary.label')).toBe('Nödvändiga')
  expect(get('categories.external.label')).toBe('Externt innehåll')
  expect(get('categories.statistics.label')).toBe('Statistik')
  expect(get('categories.marketing.label')).toBe('Marknadsföring')
  expect(get('embed.open')).toBe('Öppna i {name}')
})

// #156: Swedish text on a page in another language needs lang="sv", or a screen reader reads it with
// that page's voice. Swedish on a Swedish page, or one that says nothing, needs no attribute.
test('langAttribute: the text language unless it is Swedish on a Swedish or unknown page', () => {
  expect(langAttribute(undefined, undefined)).toBeUndefined()
  expect(langAttribute('sv', undefined)).toBeUndefined()
  expect(langAttribute('sv-SE', undefined)).toBeUndefined()
  expect(langAttribute(undefined, 'sv')).toBeUndefined()
  expect(langAttribute('', '')).toBeUndefined()
  expect(langAttribute('en', undefined)).toBe('en')
  expect(langAttribute('en-GB', 'sv')).toBe('en')
  expect(langAttribute(undefined, 'en')).toBe('en')
  // An unsupported page language falls back to Swedish text, which says so.
  expect(langAttribute('fr', undefined)).toBe('sv')
  expect(langAttribute(undefined, 'fr-CA')).toBe('sv')
  expect(langAttribute('sv', 'fr')).toBeUndefined()
  expect(langAttribute(undefined, 'de')).toBe('de')
  // Norwegian text is always marked "nb": on an nb page it matches, on a no or nn page it names the
  // text's own language, and on a Swedish page it is a switch.
  expect(langAttribute('nb', undefined)).toBe('nb')
  expect(langAttribute(undefined, 'nb-NO')).toBe('nb')
  expect(langAttribute(undefined, 'no')).toBe('nb')
  expect(langAttribute(undefined, 'nn')).toBe('nb')
  expect(langAttribute('no', 'sv')).toBe('nb')
})

test('the Norwegian text is Norwegian: it does not repeat the Swedish wording', () => {
  // Words that are the same in both languages.
  const SAME = new Set(['OK', 'Alltid på'])
  for (const key of keysOf(TEXTS.sv)) {
    const nb = String(valueAt(TEXTS.nb, key))
    if (SAME.has(nb)) continue
    expect(nb, key).not.toBe(String(valueAt(TEXTS.sv, key)))
  }
  // Norwegian spelling, not Swedish: "informasjonskapsler" / "personvern", never "integritet" or "inställningar".
  const all = allStrings(TEXTS.nb).join(' ').toLowerCase()
  for (const swedish of ['inställning', 'integritet', 'neka', 'acceptera', 'webbplats', 'läs ', 'sparas', 'tillbaka'])
    expect(all, swedish).not.toContain(swedish)
})
