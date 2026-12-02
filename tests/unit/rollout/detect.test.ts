import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { classify, type Findings } from '../../../ci/rollout/detect/classify'
import { detect } from '../../../ci/rollout/detect/index'
import { detectScripts } from '../../../ci/rollout/detect/scripts'
import { aliasedAstroImports } from '../../../ci/rollout/lib/site-imports'
import { diskSite, fixtureSite, globToRegExp, type SiteFiles } from '../../../ci/rollout/lib/site-files'
import { normaliseReport, servicesOf } from '../../../ci/rollout/lib/report'
import type { IframeInfo, WidgetInfo } from '../../../ci/rollout/types'

const FIXTURES = join(import.meta.dirname, 'fixtures')
const pilot = (site: string, side: 'before' | 'merged' = 'before') => fixtureSite(join(FIXTURES, site, side))

/** `base` with `extra` files added (or replaced), in memory. */
function withFiles(base: SiteFiles, extra: Record<string, string>): SiteFiles {
  return {
    root: base.root,
    list: (glob) => [...new Set([...base.list(glob), ...Object.keys(extra).filter((p) => globToRegExp(glob).test(p))])].sort(),
    read: (path) => extra[path] ?? base.read(path),
    exists: (path) => path in extra || base.exists(path),
  }
}

const dirs: string[] = []
function inline(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'detect-'))
  dirs.push(dir)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  return diskSite(dir)
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const page = (body: string, frontmatter = '') =>
  `${frontmatter ? `---\n${frontmatter}\n---\n` : ''}<html><head>${body}</head><body><main /></body></html>\n`

describe('detectScripts: trackers', () => {
  test('a gtag.js script tag is google-analytics (via matchesRegistry)', () => {
    const r = detectScripts(
      inline({ 'src/layouts/Base.astro': page('<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC123"></script>') }),
    )
    expect(r.trackers).toEqual(['google-analytics'])
  })

  test('a gtag.js src built in an expression from a frontmatter id is listed', () => {
    const r = detectScripts(
      inline({
        'src/layouts/Base.astro': page(
          '<script is:inline async src={`https://www.googletagmanager.com/gtag/js?id=${id}`}></script>',
          "const id = 'G-ABC123'",
        ),
      }),
    )
    expect(r.trackers).toEqual(['google-analytics'])
  })

  test('an inline GTM snippet is listed', () => {
    const gtm =
      "<script is:inline>(function(w,d,s,l,i){var j=d.createElement(s);j.src='//www.googletagmanager.com/gtm.js?id='+i;})(window,document,'script','dataLayer','GTM-XYZ')</script>"
    expect(detectScripts(inline({ 'src/layouts/Base.astro': page(gtm) })).trackers).toEqual(['google-analytics'])
  })

  test("an inline Meta pixel (fbq('init')) is listed", () => {
    const r = detectScripts(inline({ 'src/layouts/Base.astro': page("<script is:inline>fbq('init', '1234567890'); fbq('track', 'PageView')</script>") }))
    expect(r.trackers).toEqual(['meta-pixel'])
  })

  test('a tracker in a non-.astro file under src/ or public/ is listed', () => {
    const r = detectScripts(
      inline({
        'src/layouts/Base.astro': page('<script src="/analytics.js"></script>'),
        'public/analytics.js': "var s=document.createElement('script');s.src='https://connect.facebook.net/en_US/fbevents.js'\n",
      }),
    )
    expect(r.trackers).toEqual(['meta-pixel'])
  })

  test('a frontmatter import of an analytics package or component is listed', () => {
    const r = detectScripts(
      inline({
        'src/layouts/Base.astro': page('<GoogleAnalytics id="G-ABC123" />', "import { GoogleAnalytics } from 'astro-google-analytics'"),
      }),
    )
    expect(r.trackers).toEqual(['google-analytics'])
  })

  test('an analytics integration in astro.config or a package.json dependency is listed', () => {
    expect(
      detectScripts(
        inline({
          'astro.config.ts': "import { defineConfig } from 'astro/config'\nimport gtm from '@example/astro-gtm'\nexport default defineConfig({ integrations: [gtm()] })\n",
        }),
      ).trackers,
    ).toEqual(['google-analytics'])
    expect(detectScripts(inline({ 'package.json': JSON.stringify({ dependencies: { 'astro-meta-pixel': '^1.0.0' } }) })).trackers).toEqual([
      'meta-pixel',
    ])
  })

  test('a Google Maps JavaScript API script is listed: the batch only converts map iframes', () => {
    const r = detectScripts(inline({ 'src/components/Map.astro': '<div id="map" />\n<script src="https://maps.googleapis.com/maps/api/js?key=abc"></script>\n' }))
    expect(r.trackers).toEqual(['google-maps'])
  })

  test('Facebook page links, JSON-LD sameAs/hasMap and Umami are not trackers', () => {
    const r = detectScripts(
      inline({
        'src/layouts/Base.astro': page(
          `<script type="application/ld+json">{"sameAs":["https://www.facebook.com/site-1243335919"],"hasMap":"https://maps.google.com/?cid=123"}</script>
<script is:inline async src={umamiScriptUrl} data-website-id={umamiWebsiteId}></script>`,
          'const umamiScriptUrl = import.meta.env.UMAMI_SCRIPT_URL\nconst umamiWebsiteId = import.meta.env.UMAMI_WEBSITE_ID',
        ),
        'src/components/Footer.astro': '<footer><a href="https://www.facebook.com/site-1243335919" data-umami-event="facebook">Facebook</a></footer>\n',
      }),
    )
    expect(r.trackers).toEqual([])
  })
})

describe('detectScripts: Google Maps loads outside an iframe', () => {
  test('a Google Calendar embed URL in frontmatter data is no tracker: detectIframes reports it', () => {
    const fm = "const cals = [{ src: 'https://calendar.google.com/calendar/embed?src=x&ctz=Europe%2FStockholm' }]"
    const r = detectScripts(inline({ 'src/pages/kalendrar.astro': page('', fm) }))
    expect(r.trackers).toEqual([])
  })

  test('a Static Maps <img> is tracker google-maps', () => {
    const r = detectScripts(inline({ 'src/components/Map.astro': '<img src="https://maps.googleapis.com/maps/api/staticmap?center=57.1,12.2&zoom=14" alt="Karta" />\n' }))
    expect(r.trackers).toEqual(['google-maps'])
  })

  test('a .ts file that injects the Maps JavaScript API is tracker google-maps', () => {
    const r = detectScripts(
      inline({ 'src/scripts/map.ts': "const s = document.createElement('script')\ns.src = 'https://maps.googleapis.com/maps/api/js?key=abc'\ndocument.head.append(s)\n" }),
    )
    expect(r.trackers).toEqual(['google-maps'])
  })

  test('@googlemaps/js-api-loader in package.json or an import is tracker google-maps', () => {
    expect(detectScripts(inline({ 'package.json': JSON.stringify({ dependencies: { '@googlemaps/js-api-loader': '^1.16.0' } }) })).trackers).toEqual([
      'google-maps',
    ])
    expect(
      detectScripts(inline({ 'src/components/Map.astro': "---\nimport { Loader } from '@googlemaps/js-api-loader'\n---\n<div id=\"map\" />\n" })).trackers,
    ).toEqual(['google-maps'])
  })

  test('a <link> to maps.gstatic.com is tracker google-maps', () => {
    const r = detectScripts(inline({ 'src/layouts/Base.astro': page('<link rel="preconnect" href="https://maps.gstatic.com" />') }))
    expect(r.trackers).toEqual(['google-maps'])
  })

  test('a "Hitta hit" link to google.com/maps and a maps.google. link stay clean', () => {
    const r = detectScripts(
      inline({
        'src/components/Contact.astro':
          '<a href="https://www.google.com/maps/place/Exempelgatan+1">Hitta hit</a>\n<a href="https://maps.google.com/?q=Exempelby">Karta</a>\n',
      }),
    )
    expect(r.trackers).toEqual([])
  })

  test('a map iframe src is not also a tracker, even on maps.googleapis.com', () => {
    const r = detectScripts(
      inline({
        'src/components/Map.astro': '<iframe title="Karta" src="https://www.google.com/maps/embed/v1/place?key=abc&q=Exempelby"></iframe>\n<iframe title="Karta" src="https://maps.googleapis.com/maps/embed?x"></iframe>\n',
      }),
    )
    expect(r.trackers).toEqual([])
  })
})

// Two home-made click-to-load maps, copied unchanged from the sites' main before they were wired:
// site 1272266556 src/components/KontaktContent.astro at 6337541aa (embed URL in a `data-map-src`
// template literal; detect classed the site notice) and site 1270086671 src/components/KontaktMap.astro
// at 10315351d (embed URL string in the <script>; detect said `tracker google-maps`).
const DATA_ATTR_MAP = readFileSync(join(FIXTURES, 'map-script-site-1272266556.astro.txt'), 'utf8')
const SCRIPT_MAP = readFileSync(join(FIXTURES, 'map-script-site-1270086671.astro.txt'), 'utf8')
// The same, with the URL reaching `data-src` through a variable: site 1369770831 src/pages/kontakt.astro
// at 5bd19c266 (frontmatter `const mapSrc = `…&output=embed``), and site 1348189257
// src/pages/kontakta-oss.astro + src/data/company.ts at 9debb06c4 (imported `mapsEmbedUrl`, a `+`
// concatenation with `&output=embed` in its own literal). Both were classed notice.
const VAR_MAP = readFileSync(join(FIXTURES, 'map-script-site-1369770831.astro.txt'), 'utf8')
const IMPORTED_PAGE = readFileSync(join(FIXTURES, 'map-script-site-1348189257.astro.txt'), 'utf8')
const IMPORTED_COMPANY = readFileSync(join(FIXTURES, 'map-script-site-1348189257-company.ts.txt'), 'utf8')

describe('detectScripts: embeds built by a script (#57)', () => {
  test('an embed URL in a data- attribute template literal is a script-built embed, not a tracker', () => {
    const r = detectScripts(inline({ 'src/components/KontaktContent.astro': DATA_ATTR_MAP }))
    expect(r.scriptBuilt).toEqual([{ service: 'google-maps', file: 'src/components/KontaktContent.astro', where: 'data-map-src' }])
    expect(r.trackers).toEqual([])
  })

  test('an embed URL string inside a <script> is a script-built embed, not a tracker', () => {
    const r = detectScripts(inline({ 'src/components/KontaktMap.astro': SCRIPT_MAP }))
    expect(r.scriptBuilt).toEqual([{ service: 'google-maps', file: 'src/components/KontaktMap.astro', where: 'script' }])
    expect(r.trackers).toEqual([])
  })

  test.each([
    ['a quoted data-src on a div', '<div data-src="https://www.google.com/maps/embed?pb=!1m2" />', 'data-src'],
    ['a Calendar embed in a data- attribute', '<div data-cal="https://calendar.google.com/calendar/embed?src=x" />', 'data-cal'],
    ['a Calendar embed in a script', "<script>f.src = 'https://calendar.google.com/calendar/embed?src=x'</script>", 'script'],
    ['an Embed API URL in a script', '<script is:inline>f.src = `https://www.google.com/maps/embed/v1/place?q=${q}`</script>', 'script'],
  ])('%s is a script-built embed', (_name, markup, where) => {
    const r = detectScripts(inline({ 'src/components/M.astro': `${markup}\n` }))
    expect(r.scriptBuilt.map((s) => s.where)).toEqual([where])
    expect(r.trackers).toEqual([])
  })

  test('links, iframes and component props are not script-built embeds', () => {
    const r = detectScripts(
      inline({
        'src/components/M.astro':
          "---\nimport Map from './Map.astro'\n---\n" +
          '<a href={`https://www.google.com/maps/search/?api=1&query=${q}`}>Hitta hit</a>\n' +
          '<a href="https://calendar.google.com/calendar/render?action=TEMPLATE">Lägg till</a>\n' +
          '<div data-href="https://maps.google.com/?q=Exempelby" />\n' +
          '<iframe title="Karta" data-src="https://www.google.com/maps/embed?pb=!1m2"></iframe>\n' +
          '<Map src="https://www.google.com/maps/embed?pb=!1m2" />\n' +
          '<!-- <div data-map-src="https://www.google.com/maps/embed?pb=!1m2" /> -->\n',
      }),
    )
    expect(r.scriptBuilt).toEqual([])
    expect(r.trackers).toEqual([])
  })

  test('a Maps JavaScript API script stays tracker google-maps', () => {
    const r = detectScripts(inline({ 'src/components/Map.astro': "<script>s.src = 'https://maps.googleapis.com/maps/api/js?key=abc'</script>\n" }))
    expect(r.trackers).toEqual(['google-maps'])
    expect(r.scriptBuilt).toEqual([])
  })

  test('a link to an embed URL is not a script-built embed', () => {
    const r = detectScripts(inline({ 'src/components/M.astro': '<a href="https://www.google.com/maps/embed?pb=!1m2">Karta</a>\n' }))
    expect(r.scriptBuilt).toEqual([])
  })

  test.each([
    ['&amp; before output=embed', '<div data-src="https://maps.google.com/maps?q=Exempelby&amp;output=embed" />'],
    ['My Maps /maps/d/embed', '<div data-src="https://www.google.com/maps/d/embed?mid=abc" />'],
    ['My Maps /maps/d/u/0/embed', '<div data-src="https://www.google.com/maps/d/u/0/embed?mid=abc" />'],
    ['Calendar /calendar/u/0/embed', '<div data-src="https://calendar.google.com/calendar/u/0/embed?src=x" />'],
  ])('embed URL shape: %s', (_name, markup) => {
    expect(detectScripts(inline({ 'src/components/M.astro': `${markup}\n` })).scriptBuilt.map((s) => s.where)).toEqual(['data-src'])
  })

  test('data-src={mapSrc} from a frontmatter template literal, iframe made in the script', () => {
    const r = detectScripts(inline({ 'src/pages/kontakt.astro': VAR_MAP }))
    expect(r.scriptBuilt).toEqual([{ service: 'google-maps', file: 'src/pages/kontakt.astro', where: 'createElement' }])
    expect(r.trackers).toEqual([])
  })

  test('the embed URL is a + concatenation in an imported data module', () => {
    const r = detectScripts(inline({ 'src/pages/kontakta-oss.astro': IMPORTED_PAGE, 'src/data/company.ts': IMPORTED_COMPANY }))
    expect(r.scriptBuilt).toEqual([{ service: 'google-maps', file: 'src/pages/kontakta-oss.astro', where: 'createElement' }])
    expect(r.trackers).toEqual([])
  })

  test('createElement(iframe) with no Maps or Calendar embed in reach is not flagged (a leasing calculator on a client site)', () => {
    const r = detectScripts(
      inline({
        'src/pages/formanscykel.astro':
          "---\nimport { FORMAN } from '../data/site'\n---\n" +
          '<div data-kalkyl-fasad data-src="https://example.leaseabike.se/kalkyl"><button data-kalkyl-start>Räkna</button></div>\n' +
          '<a href="https://www.google.com/maps/search/?api=1&query=Exempelby">Hitta hit</a>\n' +
          "<script>\n  const iframe = document.createElement('iframe')\n  iframe.src = fasad.dataset.src\n</script>\n",
        'src/data/site.ts': "export const FORMAN = 1\nexport const mapsUrl = 'https://www.google.com/maps/place/Exempelby'\n",
      }),
    )
    expect(r.scriptBuilt).toEqual([])
  })

  test('createElement(iframe) beside a literal map <iframe> in the same file is not flagged by that iframe', () => {
    const r = detectScripts(
      inline({
        'src/pages/x.astro':
          '<iframe title="Karta" src="https://www.google.com/maps/embed?pb=!1m2"></iframe>\n' +
          "<script>\n  const v = document.createElement('iframe')\n  v.src = 'https://player.vimeo.com/video/1'\n</script>\n",
      }),
    )
    expect(r.scriptBuilt).toEqual([])
  })
})

describe('detectScripts: banners, reCAPTCHA, already wired', () => {
  test.each([
    ['Cookiebot', '<script id="Cookiebot" src="https://consent.cookiebot.com/uc.js" data-cbid="x"></script>', 'cookiebot'],
    ['CookieYes', '<script src="https://cdn-cookieyes.com/client_data/abc/script.js"></script>', 'cookieyes'],
  ])('%s is an existing banner', (_name, tag, expected) => {
    expect(detectScripts(inline({ 'src/layouts/Base.astro': page(tag) })).banners).toEqual([expected])
  })

  test('an Elfsight loader is neither a banner nor a tracker', () => {
    for (const src of ['https://static.elfsight.com/platform/platform.js', 'https://elfsightcdn.com/platform.js']) {
      const r = detectScripts(inline({ 'src/layouts/Base.astro': page(`<script src="${src}" async></script><script is:inline>var u='${src}'</script>`) }))
      expect(r.banners).toEqual([])
      expect(r.trackers).toEqual([])
    }
  })

  test('a home-made localStorage consent gate is an existing banner', () => {
    const r = detectScripts(
      inline({
        'src/components/KontaktMap.astro':
          "<iframe id=\"m\" title=\"Karta\"></iframe>\n<script>\nif (localStorage.getItem('maps-consent') === '1') load()\n</script>\n",
      }),
    )
    expect(r.banners).toEqual(["home-made gate: localStorage 'maps-consent' in src/components/KontaktMap.astro"])
  })

  test('a consent gate whose localStorage key is in a variable is an existing banner', () => {
    const r = detectScripts(
      inline({ 'src/components/Gate.astro': "<script>\nconst KEY = 'cookie-consent'\nif (localStorage.getItem(KEY) === '1') load()\n</script>\n" }),
    )
    expect(r.banners).toEqual(["home-made gate: localStorage with 'cookie-consent' in src/components/Gate.astro"])
  })

  test('a consent gate whose document.cookie name is in a variable is an existing banner', () => {
    const r = detectScripts(
      inline({ 'src/scripts/gate.ts': "const NAME = 'site_consent'\nexport const ok = () => document.cookie.includes(NAME)\n" }),
    )
    expect(r.banners).toEqual(["home-made gate: document.cookie with 'site_consent' in src/scripts/gate.ts"])
  })

  test('a file with localStorage and no consent-like literal is not a banner', () => {
    const r = detectScripts(
      inline({ 'src/components/Theme.astro': "<button class=\"btn\">Acceptera</button>\n<script>\nconst KEY = 'theme'\nlocalStorage.setItem(KEY, 'dark')\n</script>\n" }),
    )
    expect(r.banners).toEqual([])
  })

  test('localStorage that is not about consent is not a banner', () => {
    const r = detectScripts(inline({ 'src/components/Theme.astro': "<script>localStorage.setItem('theme', 'dark')</script>\n" }))
    expect(r.banners).toEqual([])
  })

  test('reCAPTCHA is detected from recaptcha/api.js or PUBLIC_RECAPTCHA_SITE_KEY', () => {
    expect(detectScripts(inline({ 'src/layouts/Base.astro': page('<script src="https://www.google.com/recaptcha/api.js?render=x"></script>') })).recaptcha).toBe(
      true,
    )
    expect(
      detectScripts(inline({ 'src/layouts/Base.astro': page('', 'const key = import.meta.env.PUBLIC_RECAPTCHA_SITE_KEY') })).recaptcha,
    ).toBe(true)
    expect(detectScripts(inline({ 'src/layouts/Base.astro': page('') })).recaptcha).toBe(false)
  })

  test('reCAPTCHA is not a tracker', () => {
    const r = detectScripts(inline({ 'src/layouts/Base.astro': page('<script src="https://www.google.com/recaptcha/api.js?render=x"></script>') }))
    expect(r.trackers).toEqual([])
  })

  test("alreadyWired: the package in package.json's dependencies", () => {
    const r = detectScripts(
      inline({ 'package.json': JSON.stringify({ dependencies: { '@visionmediahq/astro-consent': 'github:visionmediahq/astro-consent#semver:^1.0.0' } }) }),
    )
    expect(r.alreadyWired).toEqual(['dependency'])
  })

  test('alreadyWired: a merged pilot site shows every piece of wiring', () => {
    expect(detectScripts(pilot('site-1271984151', 'merged')).alreadyWired).toEqual(['dependency', 'config', 'css', 'components', 'privacy.json'])
    expect(detectScripts(pilot('site-1271984151')).alreadyWired).toEqual([])
  })

  test('a file that does not parse is recorded', () => {
    const r = detectScripts(inline({ 'src/pages/broken.astro': '---\nconst a = 1\n---\n<div>{</div>\n' }))
    expect(r.parseErrors.map((e) => e.file)).toEqual(['src/pages/broken.astro'])
  })
})

describe('aliasedAstroImports', () => {
  test('@/ and ~/ imports of .astro files, and tsconfig paths keys, are listed; relative and package imports are not', () => {
    const r = aliasedAstroImports(
      inline({
        'tsconfig.json': '{\n  // comment\n  "compilerOptions": { "paths": { "@components/*": ["src/components/*"], "$layout": ["src/layouts/Base.astro"] } }\n}\n',
        'src/pages/index.astro': `---
import Base from '$layout'
import Footer from '@/components/Footer.astro'
import Card from '~/components/Card.astro'
import Hero from '@components/Hero.astro'
import Rel from '../components/Rel.astro'
import Icon from '@lucide/astro/icons/x'
import data from '@/data/site.json'
---
<Base />
`,
      }),
    )
    expect(r).toEqual([
      { file: 'src/pages/index.astro', specifier: '$layout' },
      { file: 'src/pages/index.astro', specifier: '@/components/Footer.astro' },
      { file: 'src/pages/index.astro', specifier: '~/components/Card.astro' },
      { file: 'src/pages/index.astro', specifier: '@components/Hero.astro' },
    ])
  })
})

const MAPS_SRC = 'https://www.google.com/maps/embed?pb=!1m18!1m12!4v1712345678901'

function frame(over: Partial<IframeInfo>): IframeInfo {
  return {
    file: 'src/components/Map.astro',
    start: 0,
    end: 10,
    srcKind: 'literal',
    src: MAPS_SRC,
    host: 'www.google.com',
    service: 'google-maps',
    title: 'Karta',
    classes: null,
    height: null,
    style: null,
    ...over,
  }
}

const CSS: Findings['css'] = { entry: 'src/styles/global.css', tailwindMajor: 4, daisyuiMajor: 5, primaries: [] }

/** A site the batch can wire as notice. */
function clean(over: Partial<Findings> = {}): Findings {
  return {
    site: 'example',
    domains: ['example.se'],
    astro: { major: 6, output: 'server' },
    config: { path: 'astro.config.ts', hasIntegrations: true, hasTailwindVite: true, isDefineConfigObject: true },
    css: { entry: 'src/styles/global.css', tailwindMajor: 4, daisyuiMajor: 5, primaries: [] },
    layouts: [{ file: 'src/layouts/Base.astro', pages: ['src/pages/index.astro'], footerRef: null }],
    footers: [],
    footerless: [],
    policyPage: null,
    iframes: [],
    trackers: [],
    banners: [],
    recaptcha: false,
    inventedMaps: [],
    alreadyWired: [],
    widgets: [],
    parseErrors: [],
    aliasImports: [],
    multiFooterPages: [],
    ownHtmlPages: [],
    wired: [],
    widgetReasons: [],
    scriptBuilt: [],
    scriptHosts: [],
    ...over,
  }
}

describe('classify', () => {
  // Review of #192: pages from a [lang] parameter are another language the tool cannot see; without
  // Astro's i18n the banner on them would stay Swedish, and the language step would skip them.
  test('a [lang] route without Astro i18n is needs-human; with it, or with no such route, no reason', () => {
    const reason = 'language from a route parameter (/[lang]): the pages it renders cannot be told apart, so the banner would stay Swedish on them (needs a human)'
    expect(classify(clean({ dynamicLangRoutes: ['/[lang]'] })).reasons).toEqual([reason])
    const i18n = { codes: [], astroI18n: true, policyPages: {} }
    expect(classify(clean({ dynamicLangRoutes: ['/[lang]'], languages: i18n })).reasons).toEqual([])
    expect(classify(clean()).reasons).toEqual([])
  })

  test('a clean site with no iframes is notice', () => {
    expect(classify(clean())).toEqual({ classification: 'notice', reasons: [] })
  })

  test('a resolved Google Maps iframe makes the site consent', () => {
    expect(classify(clean({ iframes: [frame({})] }))).toEqual({ classification: 'consent', reasons: [] })
    expect(classify(clean({ iframes: [frame({ srcKind: 'data-file', dataPath: 'src/data/k.json' })] }))).toEqual({
      classification: 'consent',
      reasons: [],
    })
  })

  test('a Google Calendar iframe makes the site consent', () => {
    expect(classify(clean({ iframes: [frame({ service: 'google-calendar', host: 'calendar.google.com' })] }))).toEqual({
      classification: 'consent',
      reasons: [],
    })
  })

  test('an invented map alone keeps the site consent with no reasons', () => {
    expect(classify(clean({ iframes: [frame({})], inventedMaps: [MAPS_SRC] }))).toEqual({ classification: 'consent', reasons: [] })
  })

  test('reCAPTCHA and alreadyWired add no reasons', () => {
    expect(classify(clean({ recaptcha: true, alreadyWired: ['dependency'] }))).toEqual({ classification: 'notice', reasons: [] })
  })

  test('own-domain iframes add nothing', () => {
    const own = [
      frame({ src: 'https://example.se/widget', host: 'example.se', service: null }),
      frame({ src: 'https://www.example.se/widget', host: 'www.example.se', service: null }),
      frame({ src: '/widget.html', host: 'example.se', service: null }),
    ]
    expect(classify(clean({ iframes: own }))).toEqual({ classification: 'notice', reasons: [] })
  })

  test('a relative iframe src with no known domain is still the site itself', () => {
    expect(classify(clean({ domains: [], iframes: [frame({ src: '/widget.html', host: null, service: null })] }))).toEqual({
      classification: 'notice',
      reasons: [],
    })
  })

  test.each<[string, Partial<Findings>, string]>([
    ['unresolved src', { iframes: [frame({ srcKind: 'unresolved', src: null })] }, 'unresolved iframe src in src/components/Map.astro'],
    [
      'unresolved src whose hint says Maps is still unresolved',
      { iframes: [frame({ srcKind: 'unresolved', src: null, host: 'www.google.com', service: 'google-maps' })] },
      'unresolved iframe src in src/components/Map.astro',
    ],
    [
      'unregistered host',
      { iframes: [frame({ src: 'https://calendar.google.com/calendar/embed?x', host: 'calendar.google.com', service: null })] },
      'unregistered iframe host calendar.google.com',
    ],
    [
      'resolved iframe with no host that is not relative',
      { iframes: [frame({ src: 'https://', host: null, service: null })] },
      'unknown iframe host in src/components/Map.astro',
    ],
    [
      'a registry service other than Maps in an iframe',
      { iframes: [frame({ src: 'https://www.googletagmanager.com/ns.html?id=GTM-X', host: 'www.googletagmanager.com', service: 'google-analytics' })] },
      'iframe service google-analytics is not wired by this batch',
    ],
    ['existing banner', { banners: ['cookiebot'] }, 'existing banner: cookiebot'],
    ['GA present', { trackers: ['google-analytics'] }, 'tracker google-analytics: the batch wires notice and consent only'],
    ['tailwind 3', { css: { entry: 'src/styles/global.css', tailwindMajor: 3, daisyuiMajor: 5, primaries: [] } }, 'tailwind 3: @source needs Tailwind 4'],
    ['daisyui 4', { css: { entry: 'src/styles/global.css', tailwindMajor: 4, daisyuiMajor: 4, primaries: [] } }, 'daisyui 4: the components need daisyUI 5'],
    // #101: site 1283944887 had daisyui installed and no @plugin, so no daisyUI CSS at all.
    [
      'daisyui installed, never loaded',
      { css: { ...CSS, daisyui: { plugin: false, missing: [], prefix: '', ownClasses: [] } } },
      'daisyui is installed but no CSS file loads it: add @plugin "daisyui" to src/styles/global.css',
    ],
    [
      'daisyui include list without the banner parts',
      { css: { ...CSS, daisyui: { plugin: true, missing: ['card', 'toggle', 'badge'], prefix: '', ownClasses: [] } } },
      'daisyui include/exclude leaves out card, toggle, badge, which the banner uses: add them to the @plugin "daisyui" list',
    ],
    [
      'daisyui include list without card, and the site has its own .card',
      { css: { ...CSS, daisyui: { plugin: true, missing: ['card', 'checkbox'], prefix: '', ownClasses: ['card'] } } },
      'daisyui include/exclude leaves out card, which the banner uses: add them to the @plugin "daisyui" list (the site uses .card itself, which daisyUI would restyle: scope it to the banner instead)',
    ],
    [
      'daisyui prefix',
      { css: { ...CSS, daisyui: { plugin: true, missing: [], prefix: 'd-', ownClasses: [] } } },
      'daisyui prefix "d-": the banner uses unprefixed class names',
    ],
    [
      'unknown tailwind and daisyui versions',
      { css: { entry: 'src/styles/global.css', tailwindMajor: null, daisyuiMajor: null, primaries: [] } },
      'unknown versions: tailwindcss, daisyui',
    ],
    ['unknown astro version', { astro: { major: 0, output: 'static' } }, 'unknown versions: astro'],
    ['astro 5', { astro: { major: 5, output: 'static' } }, 'astro 5: the package supports Astro 6 and 7'],
    ['no CSS entry', { css: { entry: null, tailwindMajor: 4, daisyuiMajor: 5, primaries: [] } }, 'no CSS entry with @import "tailwindcss"'],
    [
      'two layouts',
      {
        layouts: [
          { file: 'src/layouts/A.astro', pages: ['src/pages/a.astro'], footerRef: null },
          { file: 'src/layouts/B.astro', pages: ['src/pages/b.astro'], footerRef: null },
        ],
      },
      'several layouts and no single shared one: src/layouts/A.astro, src/layouts/B.astro',
    ],
    ['no layout', { layouts: [{ file: 'src/layouts/Unused.astro', pages: [], footerRef: null }] }, 'no layout renders <html>/<body> for any page'],
    [
      'footer ambiguous',
      { multiFooterPages: [{ page: 'src/pages/index.astro', footers: 2 }] },
      'footer ambiguous: src/pages/index.astro renders 2 footers',
    ],
    [
      'own <html> page (Ruling 39)',
      { ownHtmlPages: ['src/pages/kampanj.astro'] },
      'page renders its own <html>: src/pages/kampanj.astro',
    ],
    [
      'config shape',
      { config: { path: 'astro.config.mjs', hasIntegrations: false, hasTailwindVite: true, isDefineConfigObject: false } },
      'config shape: astro.config.mjs has no integrations and is not defineConfig({…})',
    ],
    ['no config', { config: { path: '', hasIntegrations: false, hasTailwindVite: false, isDefineConfigObject: false } }, 'no astro.config file'],
    [
      'parse error',
      { parseErrors: [{ file: 'src/pages/x.astro', message: 'Astro parse error: boom (1:2)' }] },
      'parse error in src/pages/x.astro: Astro parse error: boom (1:2)',
    ],
    [
      'path alias',
      { aliasImports: [{ file: 'src/pages/index.astro', specifier: '@/components/Footer.astro' }] },
      'imports through path aliases are not followed: @/components/Footer.astro',
    ],
  ])('needs-human, one reason: %s', (_name, over, reason) => {
    expect(classify(clean(over))).toEqual({ classification: 'needs-human', reasons: [reason] })
  })

  test('widget reasons are listed as they are; wired services alone make the site consent', () => {
    expect(classify(clean({ widgetReasons: ['elfsight: src/pages/x.astro: two elfsight scripts'] }))).toEqual({
      classification: 'needs-human',
      reasons: ['elfsight: src/pages/x.astro: two elfsight scripts'],
    })
    expect(classify(clean({ wired: ['elfsight'] }))).toEqual({ classification: 'consent', reasons: [] })
  })

  // #101: checkbox is the embed placeholder's ("Visa alltid"); the banner's switches are toggles.
  test('daisyui without checkbox: fine on a notice site, a reason on a site with an embed', () => {
    const css = { ...CSS, daisyui: { plugin: true, missing: ['checkbox' as const], prefix: '', ownClasses: ['checkbox'] } }
    expect(classify(clean({ css }))).toEqual({ classification: 'notice', reasons: [] })
    expect(classify(clean({ css, iframes: [frame({})] }))).toEqual({
      classification: 'needs-human',
      reasons: [
        'daisyui include/exclude leaves out checkbox, which the banner uses: add them to the @plugin "daisyui" list (the site uses .checkbox itself, which daisyUI would restyle: scope it to the banner instead)',
      ],
    })
  })

  // #101: wire adds the parts to a single @plugin "daisyui" list, so only what it cannot do is a reason.
  describe('daisyui include/exclude that wire can fix (#101)', () => {
    const daisy = (over: Partial<NonNullable<Findings['css']['daisyui']>>) => ({
      css: { ...CSS, daisyui: { plugin: true, blocks: 1, missing: ['card' as const, 'toggle' as const, 'badge' as const], prefix: '', ownClasses: [], ...over } },
    })

    test('one block, no class of its own: no reason, wire adds the parts', () => {
      expect(classify(clean(daisy({})))).toEqual({ classification: 'notice', reasons: [] })
    })

    test('the site uses a missing part\'s class itself: a reason naming it', () => {
      expect(classify(clean(daisy({ ownClasses: ['card'] }))).reasons).toEqual([
        'daisyui include/exclude leaves out card, toggle, badge, which the banner uses: add them to the @plugin "daisyui" list (the site uses .card itself, which daisyUI would restyle: scope it to the banner instead)',
      ])
    })

    test('several @plugin "daisyui" blocks: a reason, wire edits only one', () => {
      expect(classify(clean(daisy({ blocks: 2 }))).reasons).toEqual([
        'daisyui include/exclude leaves out card, toggle, badge, which the banner uses: add them to the @plugin "daisyui" list (2 @plugin "daisyui" blocks: wire edits only one)',
      ])
    })

    test('a report written before blocks were counted keeps the reason', () => {
      const { blocks: _, ...old } = daisy({}).css.daisyui
      expect(classify(clean({ css: { ...CSS, daisyui: old } })).classification).toBe('needs-human')
    })
  })

  test('a Maps iframe next to a needs-human reason is needs-human', () => {
    expect(classify(clean({ iframes: [frame({})], trackers: ['google-analytics'] })).classification).toBe('needs-human')
  })

  test('parse errors are deduplicated by file (each detector reports its own)', () => {
    const e = { file: 'src/pages/x.astro', message: 'Astro parse error: boom' }
    expect(classify(clean({ parseErrors: [e, e, { ...e, message: 'other' }] })).reasons).toEqual(['parse error in src/pages/x.astro: Astro parse error: boom'])
  })

  test('the same reason from several iframes is listed once', () => {
    const u = frame({ srcKind: 'unresolved', src: null })
    expect(classify(clean({ iframes: [u, { ...u, start: 20 }] })).reasons).toEqual(['unresolved iframe src in src/components/Map.astro'])
  })
})

describe('detect', () => {
  test('stores site and domains and classifies; a parse error anywhere makes it needs-human', () => {
    const r = detect(
      inline({
        'astro.config.ts': "import { defineConfig } from 'astro/config'\nexport default defineConfig({ integrations: [] })\n",
        'src/pages/broken.astro': '<div>{</div>\n',
      }),
      'example',
      ['example.se'],
    )
    expect(r.site).toBe('example')
    expect(r.domains).toEqual(['example.se'])
    expect(r.classification).toBe('needs-human')
    expect(r.reasons.filter((x) => x.startsWith('parse error in src/pages/broken.astro: '))).toHaveLength(1)
  })

  test('a component with an HTML comment inside a {…} conditional is read like any other', () => {
    const hero =
      "---\nconst wide = true\n---\n<section>\n  {wide ? (\n    <!-- wide: image right -->\n    <div class=\"a\" />\n  ) : (\n    <!-- narrow -->\n    <div class=\"b\" />\n  )}\n</section>\n"
    const clean = detect(withFiles(pilot('site-1286040212'), { 'src/components/Hero.astro': hero }), 'x', ['x.se'])
    expect(clean.reasons).toEqual([])
    expect(clean.classification).toBe('notice')
    // Every detector reads the file: a tracker in it is still found.
    const gtag = '<script async src="https://www.googletagmanager.com/gtag/js?id=G-X"></script>\n'
    const tracked = detect(withFiles(pilot('site-1286040212'), { 'src/components/Hero.astro': hero + gtag }), 'x', ['x.se'])
    expect(tracked.classification).toBe('needs-human')
    expect(tracked.trackers).toContain('google-analytics')
  })

  test('#38: a NUL byte in a non-binary file does not hide a tracker from the text sweep', () => {
    const gtag = '<script async src="https://www.googletagmanager.com/gtag/js?id=G-X"></script>\n'
    const r = detect(withFiles(pilot('site-1286040212'), { 'public/x.html': `a\u0000b${gtag}` }), 'x', ['x.se'])
    expect(r.trackers).toContain('google-analytics')
    expect(r.classification).toBe('needs-human')
  })

  test('#38: office documents under public/ are binary, not read as text (they hold NUL bytes and were only skipped by them)', () => {
    const gtag = 'https://www.googletagmanager.com/gtag/js?id=G-X'
    for (const file of ['public/dokument/a.docx', 'public/dokument/b.doc', 'public/uploads/c.xlsx']) {
      const r = detect(withFiles(pilot('site-1286040212'), { [file]: `PK\u0003\u0004\u0000${gtag}` }), 'x', ['x.se'])
      expect(r.trackers).toEqual([])
    }
  })

  const FEED_PAGE =
    "---\nimport Base from '../layouts/Base.astro'\n---\n<Base title=\"Flöde\">\n  <section>\n    <!-- Elfsight Instagram Feed | Flöde -->\n" +
    '    <script src="https://elfsightcdn.com/platform.js" async></script>\n' +
    '    <div class="elfsight-app-00000000-0000-0000-0000-000000000001" data-elfsight-app-lazy></div>\n  </section>\n</Base>\n'

  test('an Elfsight widget makes a notice site consent, with no banner and no tracker', () => {
    const r = detect(withFiles(pilot('site-1286040212'), { 'src/pages/flode.astro': FEED_PAGE }), 'x', ['x.se'])
    expect(r.banners).toEqual([])
    expect(r.trackers).toEqual([])
    expect(r.reasons).toEqual([])
    expect(r.classification).toBe('consent')
    expect(r.services).toEqual(['elfsight'])
    expect(r.widgets.map((w) => [w.file, w.pages])).toEqual([['src/pages/flode.astro', ['src/pages/flode.astro']]])
  })

  test('a Cookiebot script beside the widget is still a banner', () => {
    const cookiebot = '<script id="Cookiebot" src="https://consent.cookiebot.com/uc.js" data-cbid="x"></script>\n'
    const r = detect(withFiles(pilot('site-1286040212'), { 'src/pages/flode.astro': FEED_PAGE + cookiebot }), 'x', ['x.se'])
    expect(r.banners).toEqual(['cookiebot'])
    expect(r.classification).toBe('needs-human')
    expect(r.reasons).toContain('existing banner: cookiebot')
  })

  test('an Elfsight reason makes the site needs-human', () => {
    const r = detect(withFiles(pilot('site-1286040212'), { 'src/pages/flode.astro': FEED_PAGE.replace(' async>', ' defer>') }), 'x', ['x.se'])
    expect(r.classification).toBe('needs-human')
    expect(r.reasons).toEqual(['elfsight: src/pages/flode.astro: script attribute defer not understood', 'elfsight: src/pages/flode.astro: elfsight outside a recognised widget'])
  })

  test('an already wired widget re-detects as consent', () => {
    const wired =
      "---\nimport Base from '../layouts/Base.astro'\nimport ConsentWidget from '@visionmediahq/astro-consent/components/ConsentWidget.astro'\n---\n" +
      '<Base title="Flöde"><ConsentWidget service="elfsight" script="https://elfsightcdn.com/platform.js" title="Innehållet">' +
      '<div class="elfsight-app-00000000-0000-0000-0000-000000000001" data-elfsight-app-lazy></div></ConsentWidget></Base>\n'
    const r = detect(withFiles(pilot('site-1286040212'), { 'src/pages/flode.astro': wired }), 'x', ['x.se'])
    expect(r.reasons).toEqual([])
    expect(r.widgets).toEqual([])
    expect(r.classification).toBe('consent')
    expect(r.services).toEqual(['elfsight'])
  })

  test('a notice site with a click-to-load map in a data- attribute is needs-human, not notice (#57)', () => {
    const r = detect(withFiles(pilot('site-1286040212'), { 'src/components/KontaktContent.astro': DATA_ATTR_MAP }), 'x', ['x.se'])
    expect(r.classification).toBe('needs-human')
    expect(r.reasons).toEqual(['script-built embed google-maps in src/components/KontaktContent.astro (data-map-src)'])
    expect(r.trackers).toEqual([])
  })

  test('a map built in a <script> gives the same kind of reason', () => {
    const r = detect(withFiles(pilot('site-1286040212'), { 'src/components/KontaktMap.astro': SCRIPT_MAP }), 'x', ['x.se'])
    expect(r.classification).toBe('needs-human')
    expect(r.reasons).toEqual(['script-built embed google-maps in src/components/KontaktMap.astro (script)'])
  })

  test.each([
    ['site-1369770831', { 'src/pages/kontakt.astro': VAR_MAP }, 'src/pages/kontakt.astro'],
    ['site-1348189257', { 'src/pages/kontakta-oss.astro': IMPORTED_PAGE, 'src/data/company.ts': IMPORTED_COMPANY }, 'src/pages/kontakta-oss.astro'],
  ])('a notice site with %s\'s map behind a variable is needs-human', (_site, extra, file) => {
    const r = detect(withFiles(pilot('site-1286040212'), extra), 'x', ['x.se'])
    expect(r.classification).toBe('needs-human')
    expect(r.reasons).toEqual([`script-built embed google-maps in ${file} (createElement)`])
  })

  test.each([
    ['site-1286040212', 'notice'],
    ['site-1277834673', 'needs-human'],
    ['site-1271984151', 'needs-human'],
    ['site-1245311266', 'consent'],
    ['site-1218869363', 'consent'],
    ['site-1243511314', 'consent'],
    ['site-1243335919', 'consent'],
  ])('pilot %s: %s, matching the committed snapshot', (site, classification) => {
    const r = detect(pilot(site), site, [`${site}.se`])
    expect(r.classification).toBe(classification)
    expect(r).toMatchSnapshot()
  })
})

// #156: the languages a site publishes, Astro's i18n and the policy page of each language.
describe('detect: languages (#156)', () => {
  test('a site with en/ and de pages and an i18n config carries all three fields', () => {
    const r = detect(
      withFiles(pilot('site-1245311266'), {
        'src/pages/en/index.astro': '<main />\n',
        'src/pages/en/privacy-policy.astro': '<main />\n',
        'src/pages/de/kontakt.astro': '<main />\n',
        'astro.config.mjs': "import { defineConfig } from 'astro/config'\nexport default defineConfig({ i18n: { defaultLocale: 'sv', locales: ['sv', 'en', 'de'] } })\n",
      }),
      'x',
      ['x.se'],
    )
    expect(r.languages).toEqual({ codes: ['de', 'en'], astroI18n: true, policyPages: { en: '/en/privacy-policy' } })
    expect(r.policyPage).toBe('/gdpr')
  })

  test('a Swedish-only site: no codes', () => {
    expect(detect(pilot('site-1245311266'), 'x', ['x.se']).languages).toEqual({ codes: [], astroI18n: false, policyPages: {} })
  })

  test('a report stored before languages loads with none', () => {
    const { languages: _l, ...old } = detect(inline({}), 'x', ['x.se'])
    expect(normaliseReport(old).languages).toEqual({ codes: [], astroI18n: false, policyPages: {} })
  })
})

describe('servicesOf and normaliseReport', () => {
  const widget: WidgetInfo = {
    file: 'src/pages/index.astro',
    start: 0,
    end: 10,
    service: 'elfsight',
    script: 'https://elfsightcdn.com/platform.js',
    scriptAt: { start: 20, end: 30 },
    pages: ['src/pages/index.astro'],
  }

  test('sorted and unique; unresolved and own iframes are left out', () => {
    const iframes = [
      frame({ service: 'google-maps' }),
      frame({ service: 'google-calendar', host: 'calendar.google.com' }),
      frame({ service: 'google-maps' }),
      frame({ srcKind: 'unresolved', src: null, service: 'google-ads' }),
      frame({ service: null, host: null }),
    ]
    expect(servicesOf({ iframes, widgets: [widget] })).toEqual(['elfsight', 'google-calendar', 'google-maps'])
    expect(servicesOf({ iframes: [], widgets: [] }, ['google-ads', 'elfsight'])).toEqual(['elfsight', 'google-ads'])
  })

  test('an old stored report with maps loads as consent with services and widgets', () => {
    const { services: _s, widgets: _w, ...rest } = detect(inline({}), 'x', ['x.se'])
    const old = { ...rest, classification: 'maps', iframes: [frame({})] }
    const r = normaliseReport(old)
    expect(r.classification).toBe('consent')
    expect(r.services).toEqual(['google-maps'])
    expect(r.widgets).toEqual([])
  })
})

// #173: YouTube outside a ConsentEmbed goes to a human, who rewires it. `wire` does not convert it.
describe('detect: YouTube outside ConsentEmbed (#173)', () => {
  const ID = 'dQw4w9WgXcQ'
  /** A home-made click-to-load like the one #166 describes: a site poster and a play button that swap in the player. */
  const CLICK_TO_LOAD =
    "---\nimport poster from '../assets/video.jpg'\nconst { id, title } = Astro.props\n---\n" +
    '<div class="video" data-video-id={id}>\n' +
    '  <img src={poster.src} alt="" />\n' +
    '  <button type="button" aria-label={`Spela ${title}`}>▶</button>\n' +
    '</div>\n' +
    '<script>\n' +
    "  for (const box of document.querySelectorAll<HTMLElement>('.video')) {\n" +
    "    box.querySelector('button')!.addEventListener('click', () => {\n" +
    "      const iframe = document.createElement('iframe')\n" +
    '      iframe.src = `https://www.youtube-nocookie.com/embed/${box.dataset.videoId}?autoplay=1`\n' +
    "      iframe.allow = 'autoplay; encrypted-media'\n" +
    '      box.replaceChildren(iframe)\n' +
    '    })\n' +
    '  }\n' +
    '</script>\n'
  const notice = (extra: Record<string, string>) => detect(withFiles(pilot('site-1286040212'), extra), 'x', ['x.se'])
  /**
   * A client site's click-to-load, copied verbatim: the player URL is a frontmatter template
   * literal in `data-youtube={embed}`, and the script builds the iframe with createElement. The page
   * that renders it passes only a video id; it is trimmed to that section, names anonymised.
   */
  const SITE_COMPONENT = readFileSync(join(FIXTURES, 'youtube-site-1452721157.astro.txt'), 'utf8')
  const SITE_PAGE = readFileSync(join(FIXTURES, 'youtube-site-1452721157-page.astro.txt'), 'utf8')

  test('the clean pilot is notice, so every reason below comes from the YouTube file', () => {
    expect(notice({}).classification).toBe('notice')
  })

  test('a bare YouTube iframe is needs-human with a YouTube reason naming the file', () => {
    for (const host of ['www.youtube.com', 'www.youtube-nocookie.com']) {
      const r = notice({ 'src/components/Video.astro': `<iframe src="https://${host}/embed/${ID}" title="Film"></iframe>\n` })
      expect(r.classification, host).toBe('needs-human')
      expect(r.reasons, host).toEqual(['youtube iframe in src/components/Video.astro: rewire as <ConsentEmbed service="youtube">'])
      expect(r.trackers, host).toEqual([])
    }
  })

  test('a YouTube iframe in Markdown is an unresolved iframe, as any iframe there', () => {
    const r = notice({ 'src/content/blog/film.md': `# Film\n\n<iframe src="https://www.youtube.com/embed/${ID}"></iframe>\n` })
    expect(r.reasons).toEqual(['unresolved iframe src in src/content/blog/film.md'])
  })

  test("a client site's click-to-load component is a script-built YouTube embed (createElement)", () => {
    const files = { 'src/components/YouTubeVideo.astro': SITE_COMPONENT, 'src/pages/var-judo.astro': SITE_PAGE }
    const scripts = detectScripts(inline(files))
    expect(scripts.scriptBuilt).toEqual([{ service: 'youtube', file: 'src/components/YouTubeVideo.astro', where: 'createElement' }])
    expect(scripts.trackers).toEqual([])
    const r = notice(files)
    expect(r.classification).toBe('needs-human')
    expect(r.reasons).toEqual(['script-built embed youtube in src/components/YouTubeVideo.astro (createElement)'])
  })

  test('the same page rewired as ConsentEmbed, the component deleted, is no YouTube hit', () => {
    const page = SITE_PAGE.replace(
      "import YouTubeVideo from '../components/YouTubeVideo.astro'",
      "import ConsentEmbed from '@visionmediahq/astro-consent/components/ConsentEmbed.astro'\nimport poster from '../assets/exempel-poster.webp'",
    ).replace(
      /<YouTubeVideo[\s\S]*?\/>/,
      '<ConsentEmbed service="youtube" src="https://www.youtube.com/watch?v=ExempelVid1" title="Exempelklubben - börja träna med oss" poster={poster} />',
    )
    expect(page).toContain('<ConsentEmbed service="youtube"')
    const r = notice({ 'src/pages/var-judo.astro': page })
    expect(r.reasons).toEqual([])
    expect(r.classification).toBe('notice')
  })

  test('a home-made click-to-load component is a script-built YouTube embed', () => {
    const r = notice({ 'src/components/YouTubeVideo.astro': CLICK_TO_LOAD })
    expect(r.classification).toBe('needs-human')
    expect(r.reasons).toEqual(['script-built embed youtube in src/components/YouTubeVideo.astro (script)'])
    expect(r.trackers).toEqual([])
  })

  test.each([
    ['an embed URL in a data- attribute', `<div data-src="https://www.youtube.com/embed/${ID}"></div>`, 'data-src'],
    ['a nocookie embed URL in a template-literal attribute', '<div data-embed={`https://www.youtube-nocookie.com/embed/${id}`}></div>', 'data-embed'],
    ['a thumbnail from i.ytimg.com (a request to YouTube before consent)', `<img src="https://i.ytimg.com/vi/${ID}/hqdefault.jpg" alt="" />`, 'src'],
    ['the IFrame Player API script', '<script src="https://www.youtube.com/iframe_api"></script>', 'script'],
    ['an embed URL built by concatenation in a script', "<script>f.src = 'https://www.youtube.com/embed/' + id</script>", 'script'],
  ])('%s is a script-built YouTube embed', (_name, markup, where) => {
    const r = detectScripts(inline({ 'src/components/V.astro': `${markup}\n` }))
    expect(r.scriptBuilt).toEqual([{ service: 'youtube', file: 'src/components/V.astro', where }])
    expect(r.trackers).toEqual([])
  })

  test('an embed URL in a frontmatter variable, iframe made in the script', () => {
    const page =
      '---\nconst { id } = Astro.props\nconst embed = `https://www.youtube-nocookie.com/embed/${id}`\n---\n' +
      '<div data-embed={embed}><button>Spela</button></div>\n' +
      "<script>\n  const box = document.querySelector('[data-embed]')\n  const f = document.createElement('iframe')\n  f.src = box.dataset.embed\n</script>\n"
    const r = detectScripts(inline({ 'src/components/V.astro': page }))
    expect(r.scriptBuilt).toEqual([{ service: 'youtube', file: 'src/components/V.astro', where: 'createElement' }])
  })

  test('a script module outside .astro that builds the player is a script-built embed', () => {
    const r = detectScripts(inline({ 'public/js/video.js': "f.src = 'https://www.youtube-nocookie.com/embed/' + id\n" }))
    expect(r.scriptBuilt).toEqual([{ service: 'youtube', file: 'public/js/video.js', where: 'script' }])
    expect(r.trackers).toEqual([])
  })

  test('in plain HTML, a link or a comment is no hit, and a player URL in a script is', () => {
    const links =
      `<a href="https://www.youtube.com/embed/${ID}">Film</a>\n<a href='https://i.ytimg.com/vi/${ID}/0.jpg'>Bild</a>\n` +
      `<!-- <script>f.src = 'https://www.youtube.com/embed/${ID}'</script> -->\n`
    expect(detectScripts(inline({ 'public/film.html': links })).scriptBuilt).toEqual([])
    const built = detectScripts(inline({ 'public/film.html': `${links}<script>f.src = 'https://www.youtube.com/embed/' + id</script>\n` }))
    expect(built.scriptBuilt).toEqual([{ service: 'youtube', file: 'public/film.html', where: 'script' }])
  })

  // Review of #184: on a YouTube host, everything but a known link form is a load.
  test.each([
    ['a player script on another path', '<script src="https://www.youtube.com/s/player/abc/www-widgetapi.vflset/www-widgetapi.js"></script>', 'script'],
    ['an oEmbed fetch in a script', "<script>fetch('https://www.youtube.com/oembed?url=' + u)</script>", 'script'],
    ['a thumbnail from img.youtube.com', `<img src="https://img.youtube.com/vi/${ID}/hqdefault.jpg" alt="" />`, 'src'],
    ['a preload of a thumbnail', `<link rel="preload" as="image" href="https://i.ytimg.com/vi/${ID}/hqdefault.jpg" />`, 'href'],
    ['a preconnect to the player host', '<link rel="preconnect" href="https://www.youtube-nocookie.com" />', 'href'],
  ])('%s is a YouTube load', (_name, markup, where) => {
    const r = detectScripts(inline({ 'src/components/V.astro': `${markup}\n` }))
    expect(r.scriptBuilt).toEqual([{ service: 'youtube', file: 'src/components/V.astro', where }])
    expect(r.trackers).toEqual([])
  })

  test('a player URL passed to a site component is a hit in the file that passes it', () => {
    const page =
      "---\nimport Lazy from '../components/Lazy.astro'\n---\n" + `<Lazy src="https://www.youtube.com/embed/${ID}" title="Film" />\n`
    const lazy =
      '---\nconst { src } = Astro.props\n---\n<div class="lazy" data-src={src}><button>Spela</button></div>\n' +
      "<script>for (const b of document.querySelectorAll('.lazy')) b.innerHTML = '<iframe src=\"' + b.dataset.src + '\"></iframe>'</script>\n"
    const r = detectScripts(inline({ 'src/pages/film.astro': page, 'src/components/Lazy.astro': lazy }))
    expect(r.scriptBuilt).toEqual([{ service: 'youtube', file: 'src/pages/film.astro', where: 'src' }])
  })

  test('a player URL in MDX markup is a hit; one in a Markdown link is not', () => {
    const r = detectScripts(
      inline({
        'src/content/blog/a.mdx': `# Film\n\n<div data-src="https://www.youtube.com/embed/${ID}"></div>\n`,
        'src/content/blog/b.md': `[Spelaren](https://www.youtube.com/embed/${ID})\n`,
      }),
    )
    expect(r.scriptBuilt).toEqual([{ service: 'youtube', file: 'src/content/blog/a.mdx', where: 'script' }])
  })

  test('a Markdown image from a YouTube host is a load', () => {
    const r = detectScripts(inline({ 'src/content/blog/c.md': `[Se filmen](https://youtu.be/${ID})\n\n![Film](https://i.ytimg.com/vi/${ID}/hqdefault.jpg)\n` }))
    expect(r.scriptBuilt).toEqual([{ service: 'youtube', file: 'src/content/blog/c.md', where: 'script' }])
  })

  test('a link or JSON-LD in a framework component or plain HTML is no hit', () => {
    const link = `<a href="https://www.youtube.com/embed/${ID}">Film</a>\n`
    const jsonLd = `<script type="application/ld+json">{"embedUrl":"https://www.youtube.com/embed/${ID}"}</script>\n`
    const r = detectScripts(
      inline({ 'src/components/F.vue': `<template>${link}</template>\n`, 'src/components/F.tsx': `export const F = () => ${link}`, 'public/f.html': jsonLd }),
    )
    expect(r.scriptBuilt).toEqual([])
  })

  test.each([
    ['@astro-community/astro-embed-youtube'],
    ['astro-embed'],
    ['lite-youtube-embed'],
    ['@justinribeiro/lite-youtube'],
  ])('the YouTube embed package %s is a hit, as a dependency and as an import', (name) => {
    const r = detectScripts(
      inline({
        'package.json': JSON.stringify({ dependencies: { [name]: '^1.0.0' } }),
        'src/pages/film.astro': `---\nimport { YouTube } from '${name}'\n---\n<YouTube id="${ID}" />\n`,
      }),
    )
    expect(r.scriptBuilt).toEqual([
      { service: 'youtube', file: 'package.json', where: `dependency ${name}` },
      { service: 'youtube', file: 'src/pages/film.astro', where: `import ${name}` },
    ])
  })

  test("a site's own component with YouTube in its name is not a package, whatever the import path", () => {
    const link = '---\nconst { channel } = Astro.props\n---\n<a href={`https://www.youtube.com/@${channel}`}>YouTube</a>\n'
    const page =
      "---\nimport YouTubeLink from '../components/YouTubeLink.astro'\nimport YouTubeIcon from '@/components/YouTubeIcon.astro'\n" +
      "import YouTubeBadge from '~/components/YouTubeBadge.astro'\n---\n<YouTubeLink channel=\"klubben\" /><YouTubeIcon /><YouTubeBadge />\n"
    const r = detectScripts(inline({ 'src/components/YouTubeLink.astro': link, 'src/pages/index.astro': page }))
    expect(r.scriptBuilt).toEqual([])
  })

  test('a script from a Google Calendar host is a tracker again; a Calendar link in a script is not', () => {
    expect(detectScripts(inline({ 'src/components/C.astro': '<script src="https://calendar.google.com/x.js"></script>\n' })).trackers).toEqual([
      'google-calendar',
    ])
    const link = "<script>a.href = 'https://calendar.google.com/calendar/render?action=TEMPLATE'</script>\n"
    expect(detectScripts(inline({ 'src/components/C.astro': link })).trackers).toEqual([])
  })

  test('links, ConsentEmbed, comments, data and Markdown text are no YouTube hit', () => {
    const files = {
      'src/components/Footer.astro':
        '<footer>\n' +
        '  <a href="https://www.youtube.com/@exempelklubben">YouTube</a>\n' +
        `  <a href="https://youtu.be/${ID}">Se filmen</a>\n` +
        `  <a href="https://www.youtube.com/embed/${ID}">Spelaren</a>\n` +
        `  <!-- <iframe src="https://www.youtube.com/embed/${ID}" title="Film"></iframe> -->\n` +
        '</footer>\n' +
        `<script>\n  share.href = 'https://www.youtube.com/watch?v=${ID}'\n</script>\n` +
        '<script type="application/ld+json">' +
        `{"@type":"VideoObject","embedUrl":"https://www.youtube.com/embed/${ID}","thumbnailUrl":"https://i.ytimg.com/vi/${ID}/hqdefault.jpg"}` +
        '</script>\n',
      'src/pages/film.astro':
        "---\nimport Base from '../layouts/Base.astro'\nimport ConsentEmbed from '@visionmediahq/astro-consent/components/ConsentEmbed.astro'\n---\n" +
        '<Base title="Film">\n' +
        `  <ConsentEmbed service="youtube" src="https://www.youtube.com/watch?v=${ID}" title="Träning" />\n` +
        `  <ConsentEmbed service="youtube" src="https://www.youtube.com/embed/${ID}" title="Träning" />\n` +
        '</Base>\n',
      'src/data/videos.json': JSON.stringify([{ url: `https://www.youtube.com/embed/${ID}` }, { url: `https://youtu.be/${ID}` }]),
      'src/data/videos.ts': `export const videos = ['https://www.youtube.com/watch?v=${ID}', 'https://youtu.be/${ID}', 'https://m.youtube.com/shorts/${ID}', 'https://www.youtube.com/live/${ID}', 'https://www.youtube.com/playlist?list=PLx', 'https://www.youtube.com/channel/UC1', 'https://www.youtube.com/@klubben/videos', 'https://www.youtube.com/']\n`,
      'src/content/blog/post.md': `Se filmen på https://www.youtube.com/watch?v=${ID} eller [YouTube](https://youtu.be/${ID}).\n`,
    }
    const scripts = detectScripts(inline(files))
    expect(scripts.trackers).toEqual([])
    expect(scripts.scriptBuilt).toEqual([])
    const r = notice(files)
    expect(r.reasons).toEqual([])
    expect(r.classification).toBe('notice')
  })
})
