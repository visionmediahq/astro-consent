// #156: planLang adds `lang` to the package's component tags a multilingual site already renders,
// and policy_urls.<lang> to privacy.json, editing in place. Inline fixtures, invented content.
import { describe, expect, test } from 'vitest'
import { globToRegExp, type SiteFiles } from '../../../ci/rollout/lib/site-files'
import { applyEdits } from '../../../ci/rollout/wire/engine'
import { planLang, withLang } from '../../../ci/rollout/wire/lang'
import type { LanguagesInfo, Report } from '../../../ci/rollout/types'

function memSite(files: Record<string, string>): SiteFiles {
  return {
    root: '/mem',
    list: (glob) => Object.keys(files).filter((p) => globToRegExp(glob).test(p)).sort(),
    read: (path) => {
      const text = files[path]
      if (text === undefined) throw new Error(`ENOENT ${path}`)
      return text
    },
    exists: (path) => path in files,
  }
}

const report = (languages: Partial<LanguagesInfo> = {}): Report =>
  ({
    domains: ['exempel.se', 'www.exempel.se'],
    languages: { codes: ['en'], astroI18n: false, policyPages: {}, ...languages },
  }) as unknown as Report

/** Each file with the plan's edits applied. */
function applied(files: Record<string, string>, r: Report): Record<string, string> {
  const plan = planLang(memSite(files), r)
  if (!plan.ok) throw new Error(plan.reasons.join('\n'))
  const out = { ...files }
  for (const path of new Set(plan.edits.map((e) => e.file))) out[path] = applyEdits(files[path]!, plan.edits.filter((e) => e.file === path))
  return out
}

const BANNER = "import ConsentBanner from '@visionmediahq/astro-consent/components/ConsentBanner.astro'"
const LINKS = "import PrivacyLinks from '@visionmediahq/astro-consent/components/PrivacyLinks.astro'"
const EMBED = "import ConsentEmbed from '@visionmediahq/astro-consent/components/ConsentEmbed.astro'"

const LAYOUT_LANG = `---
${BANNER}
import Footer from '../components/Footer.astro'
const { title, lang = 'sv' } = Astro.props
---
<html lang={lang}>
  <body>
    <slot />
    <ConsentBanner />
    <Footer lang={lang} />
  </body>
</html>
`
const LAYOUT_NO_LANG = `---
${BANNER}
const { title } = Astro.props
---
<html lang="sv"><body><slot /><ConsentBanner /></body></html>
`
const FOOTER = `---
${LINKS}
interface Props { lang?: string }
const { lang } = Astro.props
---
<footer>
  <PrivacyLinks class="text-sm" />
</footer>
`
const page = (layout: string, body = '<main />', imports = '') => `---
import Layout from '${layout}'
${imports}---
<Layout title="x">${body}</Layout>
`
const MAP_TAG = `<ConsentEmbed
    service="google-maps"
    src="https://www.google.com/maps/embed?pb=1"
    title="Karta"
  />`

/** A site with Swedish pages at / and English ones under /en, one shared layout and footer. */
const site = (layout = LAYOUT_LANG): Record<string, string> => ({
  'src/layouts/Layout.astro': layout,
  'src/components/Footer.astro': FOOTER,
  'src/pages/index.astro': page('../layouts/Layout.astro'),
  'src/pages/en/index.astro': page('../../layouts/Layout.astro'),
})

describe('planLang (#156)', () => {
  test('the banner and PrivacyLinks get lang={lang} where the file declares lang', () => {
    const out = applied(site(), report())
    expect(out['src/layouts/Layout.astro']).toContain('    <ConsentBanner lang={lang} />\n')
    expect(out['src/components/Footer.astro']).toContain('  <PrivacyLinks class="text-sm" lang={lang} />\n')
    expect(out['src/pages/index.astro']).toBe(site()['src/pages/index.astro'])
  })

  test('a layout that renders the banner on both trees without lang is refused, naming the file', () => {
    const plan = planLang(memSite(site(LAYOUT_NO_LANG)), report())
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.reasons).toEqual([
      'src/layouts/Layout.astro: <ConsentBanner> is rendered on Swedish and en pages and the file has no lang variable or prop to pass (needs a human)',
    ])
  })

  // Review of #192: the English page imports the layout through an alias, which the render graph
  // does not follow, so it looked Swedish-only and got no lang. With aliases on the site, a shared
  // file's languages are unknown: refused, never guessed.
  test('a shared file on a site with aliased .astro imports is refused, even when a relative import makes it look Swedish-only', () => {
    const files = { ...site(LAYOUT_NO_LANG), 'src/pages/en/index.astro': page('@/layouts/Layout.astro') }
    const plan = planLang(memSite(files), report())
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.reasons).toEqual(
      ['src/components/Footer.astro', 'src/layouts/Layout.astro'].map(
        (f) => `${f}: the site imports .astro files through path aliases, which are not followed, so the pages that render it are unknown (needs a human)`,
      ),
    )
    // Pages are judged by their own folder and stay wired.
    const pageOnly = planLang(memSite({ 'src/pages/en/karta.astro': `---\n${EMBED}\nimport X from '@/components/X.astro'\n---\n${MAP_TAG}\n` }), report())
    expect(pageOnly.ok).toBe(true)
  })

  test("a site with Astro's i18n gets no tag edits: the components read Astro.currentLocale", () => {
    const plan = planLang(memSite(site(LAYOUT_NO_LANG)), report({ astroI18n: true }))
    expect(plan).toEqual({ ok: true, edits: [], notes: ["Astro i18n: the components follow Astro.currentLocale, no lang passed", 'en: no policy page found, so en pages link to policy_url'] })
  })

  test('an embed on a page under /en gets lang="en"; one on a Swedish page does not', () => {
    const files = {
      ...site(),
      'src/pages/en/kontakt.astro': page('../../layouts/Layout.astro', MAP_TAG, `${EMBED}\n`),
      'src/pages/en.astro': page('../layouts/Layout.astro', '<ConsentEmbed service="youtube" src="https://www.youtube.com/watch?v=abc" title="Film" />', `${EMBED}\n`),
      'src/pages/kontakt.astro': page('../layouts/Layout.astro', MAP_TAG, `${EMBED}\n`),
    }
    const out = applied(files, report())
    expect(out['src/pages/en/kontakt.astro']).toContain('    title="Karta" lang="en"\n  />')
    expect(out['src/pages/en.astro']).toContain('<ConsentEmbed service="youtube" src="https://www.youtube.com/watch?v=abc" title="Film" lang="en" />')
    expect(out['src/pages/kontakt.astro']).toBe(files['src/pages/kontakt.astro'])
  })

  test('an embed on a page under a region folder (/en-gb/) gets lang="en"', () => {
    const files = { 'src/pages/en-gb/karta.astro': `---\n${EMBED}\n---\n${MAP_TAG}\n` }
    expect(applied(files, report({ codes: ['en-gb'] }))['src/pages/en-gb/karta.astro']).toContain('title="Karta" lang="en"')
  })

  test('German pages get lang="de" on a site with both languages', () => {
    const files = { ...site(), 'src/pages/de/kontakt.astro': page('../../layouts/Layout.astro', MAP_TAG, `${EMBED}\n`) }
    const out = applied(files, report({ codes: ['de', 'en'] }))
    expect(out['src/pages/de/kontakt.astro']).toContain('title="Karta" lang="de"')
  })

  test('a shared component with an embed, rendered on both trees without lang, is refused', () => {
    const files = {
      ...site(),
      'src/components/Map.astro': `---\n${EMBED}\n---\n${MAP_TAG}\n`,
      'src/pages/kontakt.astro': page('../layouts/Layout.astro', '<Map />', "import Map from '../components/Map.astro'\n"),
      'src/pages/en/contact.astro': page('../../layouts/Layout.astro', '<Map />', "import Map from '../../components/Map.astro'\n"),
    }
    const plan = planLang(memSite(files), report())
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.reasons).toEqual([
      'src/components/Map.astro: <ConsentEmbed> is rendered on Swedish and en pages and the file has no lang variable or prop to pass (needs a human)',
    ])
    // Rendered only on English pages: the language is known.
    const { 'src/pages/kontakt.astro': _sv, ...enOnly } = files
    expect(applied(enOnly, report())['src/components/Map.astro']).toContain('title="Karta" lang="en"')
    // Rendered only on Swedish pages: nothing to do.
    const { 'src/pages/en/contact.astro': _en, ...svOnly } = files
    expect(applied(svOnly, report())['src/components/Map.astro']).toBe(files['src/components/Map.astro'])
  })

  test('a tag that already has lang is left as it is', () => {
    const layout = LAYOUT_LANG.replace('<ConsentBanner />', '<ConsentBanner lang={Astro.currentLocale} />')
    const files = { ...site(layout), 'src/pages/en/kontakt.astro': page('../../layouts/Layout.astro', '<ConsentEmbed lang="en-GB" service="google-maps" src="https://www.google.com/maps/embed?pb=1" />', `${EMBED}\n`) }
    const plan = planLang(memSite(files), report())
    expect(plan.ok && plan.edits.map((e) => e.file)).toEqual(['src/components/Footer.astro'])
  })

  test('privacy.json gains policy_urls for each language with a policy page, keeping its keys and format', () => {
    const privacy = '{\n  "services": [\n    "google-maps"\n  ],\n  "policy_url": "https://exempel.se/integritetspolicy"\n}\n'
    const files = { ...site(), 'src/data/privacy.json': privacy }
    const out = applied(files, report({ codes: ['de', 'en'], policyPages: { en: '/en/privacy', de: '/de/datenschutz' } }))
    expect(out['src/data/privacy.json']).toBe(
      '{\n  "services": [\n    "google-maps"\n  ],\n  "policy_url": "https://exempel.se/integritetspolicy",\n  "policy_urls": { "de": "https://exempel.se/de/datenschutz", "en": "https://exempel.se/en/privacy" }\n}\n',
    )
    expect(JSON.parse(out['src/data/privacy.json']!)).toEqual({
      services: ['google-maps'],
      policy_url: 'https://exempel.se/integritetspolicy',
      policy_urls: { en: 'https://exempel.se/en/privacy', de: 'https://exempel.se/de/datenschutz' },
    })
  })

  test('privacy.json with policy_urls lacking a language gets it inside, when the file is JSON.stringify-formatted', () => {
    const privacy = `${JSON.stringify({ services: [], policy_urls: { en: 'https://exempel.se/en/gdpr' } }, null, 2)}\n`
    const out = applied({ ...site(), 'src/data/privacy.json': privacy }, report({ codes: ['de', 'en'], policyPages: { en: '/en/privacy', de: '/de/datenschutz' } }))
    // An existing value is the site's choice and stays.
    expect(JSON.parse(out['src/data/privacy.json']!)).toEqual({ services: [], policy_urls: { en: 'https://exempel.se/en/gdpr', de: 'https://exempel.se/de/datenschutz' } })
    const odd = '{ "services": [], "policy_urls": {"en": "https://exempel.se/en/gdpr"} }\n'
    const plan = planLang(memSite({ ...site(), 'src/data/privacy.json': odd }), report({ codes: ['de', 'en'], policyPages: { de: '/de/datenschutz' } }))
    expect(plan.ok ? [] : plan.reasons).toEqual([
      'src/data/privacy.json: policy_urls has no de and the file is not formatted as JSON.stringify writes it: add "de": "https://exempel.se/de/datenschutz" by hand',
    ])
  })

  test('a language without a policy page is noted; no privacy.json is no edit', () => {
    const plan = planLang(memSite(site()), report())
    expect(plan.ok && plan.notes).toEqual(['en: no policy page found, so en pages link to policy_url'])
  })

  test('a site without another supported language: no edits', () => {
    expect(planLang(memSite(site(LAYOUT_NO_LANG)), report({ codes: [] }))).toEqual({ ok: true, edits: [], notes: [] })
    expect(planLang(memSite(site(LAYOUT_NO_LANG)), report({ codes: ['fr'] }))).toEqual({ ok: true, edits: [], notes: [] })
    expect(planLang(memSite(site(LAYOUT_NO_LANG)), { domains: ['x.se'] } as unknown as Report)).toEqual({ ok: true, edits: [], notes: [] })
  })

  test('idempotent: planLang on its own output plans nothing', () => {
    const files = {
      ...site(),
      'src/pages/en/kontakt.astro': page('../../layouts/Layout.astro', MAP_TAG, `${EMBED}\n`),
      'src/data/privacy.json': '{\n  "services": []\n}\n',
    }
    const r = report({ policyPages: { en: '/en/privacy' } })
    const once = applied(files, r)
    expect(once).not.toEqual(files)
    expect(planLang(memSite(once), r)).toEqual({ ok: true, edits: [], notes: [] })
  })

  test('a file that does not parse is refused', () => {
    const plan = planLang(memSite({ ...site(), 'src/components/Broken.astro': `---\n${EMBED}\nconst x = {\n---\n<ConsentEmbed service="youtube" />` }), report())
    expect(plan.ok ? [] : plan.reasons[0]).toMatch(/^src\/components\/Broken\.astro: does not parse/)
  })
})

describe('withLang: planLang on wire output, folded into the wire plan (#156)', () => {
  test('inserts inside new text go into that edit; others move to their original offset; new files take theirs', () => {
    const original = 'abc<X a="1">def</X>ghi'
    const plan = {
      ok: true as const,
      edits: [
        { file: 'f', start: 3, end: 3, text: '<New />', target: 'new' },
        { file: 'f', start: 12, end: 15, text: 'DEF', target: 'replace' },
      ],
      newFiles: [{ path: 'n.json', text: '{}' }],
      skipped: [],
    }
    const after = applyEdits(original, plan.edits)
    expect(after).toBe('abc<New /><X a="1">DEF</X>ghi')
    // Into the new tag, after an original attribute, right before the replaced text, and into a new file.
    const lang = [
      { file: 'f', start: after.indexOf(' />'), end: after.indexOf(' />'), text: ' lang={lang}', target: 'a' },
      { file: 'f', start: after.indexOf('">') + 1, end: after.indexOf('">') + 1, text: ' lang="en"', target: 'b' },
      { file: 'f', start: after.indexOf('DEF'), end: after.indexOf('DEF'), text: '!', target: 'c' },
      { file: 'g', start: 1, end: 1, text: '+', target: 'd' },
      { file: 'n.json', start: 1, end: 1, text: '"x":1', target: 'e' },
    ]
    const read = (p: string) => (p === 'f' ? original : 'xyz')
    const folded = withLang(read, plan, lang)
    const filesOf = (p: typeof folded) => Object.fromEntries(['f', 'g'].map((f) => [f, applyEdits(read(f), p.edits.filter((e) => e.file === f))]))
    expect(filesOf(folded)).toEqual({ f: applyEdits(after, lang.filter((e) => e.file === 'f')), g: 'x+yz' })
    expect(folded.newFiles).toEqual([{ path: 'n.json', text: '{"x":1}' }])
    // The wire plan itself is untouched.
    expect(plan.edits[0]!.text).toBe('<New />')
  })
})
