// Self-hosting a site's Google Fonts (site-factory#220, PR 2: wire). Every response is recorded:
// fixtures/fonts-wire/css2/ holds Google's css2 answers to a Chrome User-Agent, woff2 bodies are
// tiny fakes ("wOF2" + their URL), licence texts are two-line stand-ins. Nothing reaches the network.
//
// The before trees are the detect fixtures (fixtures/fonts/<site>/); fixtures/fonts-wire/expected/
// holds every file wire edits, written by hand before the code.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { detectFonts } from '../../../ci/rollout/detect/fonts'
import { diskSite, fixtureSite, globToRegExp, type SiteFiles } from '../../../ci/rollout/lib/site-files'
import { parseFontsArgs, parseWireArgs, runDetect, runFonts, runWire } from '../../../ci/rollout/run'
import type { FontsInfo, FontsPlan } from '../../../ci/rollout/types'
import { applyEdits } from '../../../ci/rollout/wire/engine'
import { codePointsOf, fontFileName, parseCss2, parseUnicodeRange, selectFaces } from '../../../ci/rollout/wire/fonts-css'
import { CHROME_UA, commitFonts, FONTS_BRANCH, FONTS_COMMIT_MESSAGE, type FontFetch, fontsFiles, licenceUrls, planFonts } from '../../../ci/rollout/wire/fonts'
import { selfHostFonts } from '../../../ci/rollout/wire/fonts-host'
import { BRANCH, COMMIT_MESSAGE } from '../../../ci/rollout/wire/index'

const FIXTURES = join(import.meta.dirname, 'fixtures')
const WIRE = join(FIXTURES, 'fonts-wire')
const ENTRY = 'src/styles/global.css'
const DATE = new Date('2026-10-19T12:00:00Z')

const URLS = {
  'oswald-barlow': 'https://fonts.googleapis.com/css2?family=Oswald:wght@400;500;600;700&family=Barlow:ital,wght@0,300;0,400;0,500;0,600;1,400&display=swap',
  'fraunces-hanken': 'https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400..700&family=Hanken+Grotesk:wght@400;500;600;700&display=swap',
  'kanit-opensans': 'https://fonts.googleapis.com/css2?family=Kanit:wght@500;600;700;800&family=Open+Sans:wght@400;500;600;700&display=swap',
  figtree: 'https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700;800&display=swap',
  'barlow-condensed': 'https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700&family=Barlow:wght@400;500&display=swap',
  'barlow-bigshoulders': 'https://fonts.googleapis.com/css2?family=Barlow:wght@400;500&family=Big+Shoulders+Text:wght@600;700;800&display=swap',
  'bricolage-dmsans':
    'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,600;12..96,700;12..96,800&family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600;9..40,700&display=swap',
} as const
const css2 = (name: keyof typeof URLS): string => readFileSync(join(WIRE, 'css2', `${name}.css.txt`), 'utf8')
/**
 * Site 1218869363's css2 answer (Montserrat and Poppins) is not recorded: Figtree's stands in, once
 * under each name, so every family the URL asks for comes back (#98 refuses one that does not).
 */
const pilotCss2 = (): string =>
  ['Montserrat', 'Poppins'].map((name) => css2('figtree').replaceAll("'Figtree'", `'${name}'`).replaceAll('/s/figtree/', `/s/${name.toLowerCase()}/`)).join('')

interface Answer {
  status: number
  contentType: string
  body: Uint8Array
}
const text = (s: string, contentType = 'text/plain; charset=utf-8', status = 200): Answer => ({ status, contentType, body: new TextEncoder().encode(s) })
/**
 * A woff2 stand-in: the signature, a NUL (binary, as detect tells it) and a hash of the URL, so
 * every file differs, hashes are stable and no Google host is in the bytes.
 */
const fakeWoff2 = (url: string): Uint8Array => new TextEncoder().encode(`wOF2\u0000${createHash('sha256').update(url).digest('hex').slice(0, 16)}`)
const licenceText = (dir: string): string =>
  `Copyright 2020 The ${dir} Project Authors (https://example.org/${dir})\n\nThis Font Software is licensed under the SIL Open Font License, Version 1.1.\n`

/**
 * A recorded network: the css2 fixtures by URL (only for the Chrome User-Agent), a fake woff2 for
 * every fonts.gstatic.com URL, an OFL text for every google/fonts ofl/ path. `over` replaces any URL.
 */
function network(over: Record<string, Answer | Error> = {}, extraCss: Record<string, string> = {}): FontFetch & { calls: string[] } {
  const calls: string[] = []
  const byUrl = new Map<string, string>([...Object.entries(URLS).map(([k, u]) => [u, css2(k as keyof typeof URLS)] as const), ...Object.entries(extraCss)])
  const fetch = async (url: string, headers: Record<string, string>): Promise<Answer> => {
    calls.push(url)
    const o = over[url]
    if (o instanceof Error) throw o
    if (o) return o
    const css = byUrl.get(url)
    if (css !== undefined) {
      expect(headers['User-Agent']).toBe(CHROME_UA)
      return text(css, 'text/css; charset=utf-8')
    }
    if (/^https:\/\/fonts\.gstatic\.com\/.+\.woff2$/.test(url)) return { status: 200, contentType: 'font/woff2', body: fakeWoff2(url) }
    const ofl = /^https:\/\/raw\.githubusercontent\.com\/google\/fonts\/main\/ofl\/([a-z0-9]+)\/OFL\.txt$/.exec(url)
    if (ofl) return text(licenceText(ofl[1]!))
    return text('404: Not Found', 'text/plain', 404)
  }
  return Object.assign(fetch, { calls })
}

/** `base` with `extra` files added or replaced (string), or removed (null), in memory. */
function withFiles(base: SiteFiles | null, extra: Record<string, string | null>): SiteFiles {
  const added = Object.entries(extra).flatMap(([p, t]) => (t === null ? [] : [p]))
  const removed = new Set(Object.entries(extra).flatMap(([p, t]) => (t === null ? [p] : [])))
  return {
    root: base?.root ?? '/nowhere',
    list: (glob) => [...new Set([...(base?.list(glob) ?? []), ...added.filter((p) => globToRegExp(glob).test(p))])].filter((p) => !removed.has(p)).sort(),
    read: (path) => {
      const t = extra[path]
      if (typeof t === 'string') return t
      if (removed.has(path) || !base) throw new Error(`ENOENT ${path}`)
      return base.read(path)
    },
    exists: (path) => typeof extra[path] === 'string' || (!removed.has(path) && (base?.exists(path) ?? false)),
  }
}

/** Every `.txt` file under `dir`, site-relative, suffix removed. */
function treeOf(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name)
      if (e.isDirectory()) visit(full)
      else if (e.name.endsWith('.txt')) out.set(relative(dir, full).split(sep).join('/').slice(0, -'.txt'.length), readFileSync(full, 'utf8'))
    }
  }
  visit(dir)
  return out
}

const fontsSite = (name: string): SiteFiles => fixtureSite(join(FIXTURES, 'fonts', name))
const MIDDLEWARE = readFileSync(join(FIXTURES, 'fonts', 'site-1239527744', 'src', 'middleware.ts.txt'), 'utf8')
/** The before tree of each golden case. */
const CASES: Record<string, () => SiteFiles> = {
  'site-1228881255': () => fontsSite('site-1228881255'),
  'site-1230607492': () => fontsSite('site-1230607492'),
  'site-1270108078': () => fontsSite('site-1270108078'),
  'site-1272266556': () => fontsSite('site-1272266556'),
  'site-1222250001': () => fontsSite('site-1222250001'),
  'site-1230972300': () => fontsSite('site-1230972300'),
  'site-1249129412': () => fontsSite('site-1249129412'),
  'site-1228881255-middleware': () => withFiles(fontsSite('site-1228881255'), { 'src/middleware.ts': MIDDLEWARE }),
}

const reportOf = (files: SiteFiles, entry: string | null = ENTRY): { fonts: FontsInfo; css: { entry: string | null } } => ({ fonts: detectFonts(files, entry), css: { entry } })

function ok(plan: FontsPlan): Extract<FontsPlan, { ok: true }> {
  if (!plan.ok) throw new Error(`refused: ${JSON.stringify(plan.refusals, null, 2)}`)
  return plan
}

async function refused(files: SiteFiles, fetch: FontFetch, fragment: string | RegExp, report = reportOf(files)): Promise<void> {
  const plan = await planFonts(files, report, { fetch, now: DATE })
  expect(plan.ok).toBe(false)
  if (plan.ok) return
  const reasons = plan.refusals.map((r) => r.reason).join('\n')
  if (typeof fragment === 'string') expect(reasons).toContain(fragment)
  else expect(reasons).toMatch(fragment)
}

/** The site after the plan, edits applied and new files added, as SiteFiles (binary files as latin1 text). */
function after(files: SiteFiles, plan: Extract<FontsPlan, { ok: true }>): SiteFiles {
  const over: Record<string, string> = {}
  for (const path of new Set(plan.edits.map((e) => e.file))) over[path] = applyEdits(files.read(path), plan.edits.filter((e) => e.file === path))
  for (const f of plan.newFiles) over[f.path] = f.text
  for (const f of plan.fontFiles) over[f.path] = Buffer.from(f.bytes).toString('latin1')
  return withFiles(files, over)
}

// ── css2 parsing, unicode ranges, subsets, names ─────────────────────────────────────────────

describe('parseCss2', () => {
  test('a two-family css2 answer: 35 faces in Google order, each with its subset, family, style, weight and woff2 url', () => {
    const faces = parseCss2(css2('oswald-barlow'))
    expect(faces).toHaveLength(35)
    expect(new Set(faces.map((f) => f.family))).toEqual(new Set(['Oswald', 'Barlow']))
    expect(new Set(faces.map((f) => f.subset))).toEqual(new Set(['cyrillic-ext', 'cyrillic', 'vietnamese', 'latin-ext', 'latin']))
    for (const f of faces) {
      expect(f.src).toMatch(/^https:\/\/fonts\.gstatic\.com\/s\/.+\.woff2$/)
      expect(f.block.startsWith('@font-face {')).toBe(true)
      expect(f.block.endsWith('}')).toBe(true)
      expect(f.block).toContain(f.src)
    }
    expect(faces.filter((f) => f.family === 'Barlow' && f.style === 'italic').map((f) => f.weight)).toEqual(['400', '400', '400'])
  })

  test('a variable face keeps its weight range ("400 700") and opsz fonts parse like any other', () => {
    const faces = parseCss2(css2('fraunces-hanken'))
    expect(faces.filter((f) => f.family === 'Fraunces').every((f) => f.weight === '400 700')).toBe(true)
  })

  test('a response without @font-face, with a non-woff2 face, or a face without its subset comment is an error', () => {
    expect(() => parseCss2('<!doctype html><title>Error</title>')).toThrow(/no @font-face/)
    const ttf = "/* latin */\n@font-face {\n  font-family: 'Oswald';\n  font-style: normal;\n  font-weight: 400;\n  src: url(https://fonts.gstatic.com/s/oswald/v1/a.ttf) format('truetype');\n}\n"
    expect(() => parseCss2(ttf)).toThrow(/woff2/)
    const bare = "@font-face {\n  font-family: 'Oswald';\n  font-style: normal;\n  font-weight: 400;\n  src: url(https://fonts.gstatic.com/s/oswald/v1/a.woff2) format('woff2');\n}\n"
    expect(() => parseCss2(bare)).toThrow(/subset/)
    const elsewhere = "/* latin */\n@font-face {\n  font-family: 'Oswald';\n  font-style: normal;\n  font-weight: 400;\n  src: url(https://example.org/a.woff2) format('woff2');\n}\n"
    expect(() => parseCss2(elsewhere)).toThrow(/fonts\.gstatic\.com/)
  })
})

describe('parseUnicodeRange', () => {
  test('single points, ranges and ? wildcards', () => {
    expect(parseUnicodeRange('U+0000-00FF, U+0131, U+2190-21FF')).toEqual([
      [0, 0xff],
      [0x131, 0x131],
      [0x2190, 0x21ff],
    ])
    expect(parseUnicodeRange('U+4??')).toEqual([[0x400, 0x4ff]])
    expect(parseUnicodeRange('u+1F600-1F64F')).toEqual([[0x1f600, 0x1f64f]])
  })
})

describe('codePointsOf: the characters a site shows', () => {
  test('literal characters, HTML entities (named, decimal, hex), JS and CSS escapes', () => {
    const has = (s: string, cp: number) => codePointsOf(s).has(cp)
    expect(has('Ring oss → nu', 0x2192)).toBe(true)
    expect(has('Läs mer &rarr;', 0x2192)).toBe(true)
    expect(has('&#8594;', 0x2192)).toBe(true)
    expect(has('&#x2192;', 0x2192)).toBe(true)
    expect(has("const arrow = '\\u2192'", 0x2192)).toBe(true)
    expect(has("const arrow = '\\u{1F4DE}'", 0x1f4de)).toBe(true)
    expect(has('a::after { content: "\\2192"; }', 0x2192)).toBe(true)
    expect(has('Привет', 0x41f)).toBe(true)
  })
})

describe('selectFaces: latin, latin-ext, and any subset that covers a character the site shows', () => {
  const swedish = codePointsOf('Välkommen till oss – vi fixar bilen åt dig. Öppet 08–17. © 2026 “Bäst”\n\t')

  test('Swedish text: latin + latin-ext only; cyrillic, cyrillic-ext and vietnamese left out', () => {
    const { kept, extra, dropped } = selectFaces(parseCss2(css2('oswald-barlow')), swedish)
    expect(new Set(kept.map((f) => f.subset))).toEqual(new Set(['latin', 'latin-ext']))
    expect(kept).toHaveLength(18)
    expect(extra).toEqual([])
    expect(dropped).toEqual(['cyrillic', 'cyrillic-ext', 'vietnamese'])
  })

  test('an arrow (U+2192) keeps Open Sans math and symbols, nothing extra for Kanit (no subset has it)', () => {
    const { kept, extra } = selectFaces(parseCss2(css2('kanit-opensans')), new Set([...swedish, 0x2192]))
    const subsets = (family: string) => [...new Set(kept.filter((f) => f.family === family).map((f) => f.subset))].sort()
    expect(subsets('Open Sans')).toEqual(['latin', 'latin-ext', 'math', 'symbols'])
    expect(subsets('Kanit')).toEqual(['latin', 'latin-ext'])
    expect(extra).toEqual([
      { subset: 'math', codePoints: [0x2192] },
      { subset: 'symbols', codePoints: [0x2192] },
    ])
  })

  test('↑ and ↓ are in latin: no extra subset', () => {
    const { extra } = selectFaces(parseCss2(css2('kanit-opensans')), new Set([...swedish, 0x2191, 0x2193]))
    expect(extra).toEqual([])
  })

  test('Cyrillic text keeps the cyrillic subset of every family that has one (Oswald; Barlow has none)', () => {
    const { kept, extra } = selectFaces(parseCss2(css2('oswald-barlow')), new Set([...swedish, ...codePointsOf('Привет')]))
    expect(new Set(kept.filter((f) => f.subset === 'cyrillic').map((f) => f.family))).toEqual(new Set(['Oswald']))
    expect(extra.map((e) => e.subset)).toEqual(['cyrillic'])
  })

  test('tabs, newlines and other controls never pull in a subset (Open Sans symbols covers U+0001-000C)', () => {
    const { extra } = selectFaces(parseCss2(css2('kanit-opensans')), codePointsOf('a\tb\nc\r\u0007'))
    expect(extra).toEqual([])
  })
})

describe('fontFileName', () => {
  const sha8 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex').slice(0, 8)
  const bytes = fakeWoff2('https://fonts.gstatic.com/s/barlow/v1/a.woff2')

  test('<family>-<style>-<weight>-<subset>-<sha256 of the bytes, 8 hex>.woff2', () => {
    expect(fontFileName('Barlow', 'italic', ['400'], 'latin', bytes)).toBe(`barlow-italic-400-latin-${sha8(bytes)}.woff2`)
    expect(fontFileName('Big Shoulders Text', 'normal', ['700'], 'latin-ext', bytes)).toBe(`big-shoulders-text-normal-700-latin-ext-${sha8(bytes)}.woff2`)
  })

  test('stable: the same bytes give the same name, one changed byte another', () => {
    const copy = Uint8Array.from(bytes)
    expect(fontFileName('Barlow', 'normal', ['400'], 'latin', copy)).toBe(fontFileName('Barlow', 'normal', ['400'], 'latin', bytes))
    copy[copy.length - 1] = copy[copy.length - 1]! ^ 1
    expect(fontFileName('Barlow', 'normal', ['400'], 'latin', copy)).not.toBe(fontFileName('Barlow', 'normal', ['400'], 'latin', bytes))
  })

  test('a file several weights share (a variable font) is named by its weight range', () => {
    expect(fontFileName('Oswald', 'normal', ['400', '500', '600', '700'], 'latin', bytes)).toMatch(/^oswald-normal-400_700-latin-[0-9a-f]{8}\.woff2$/)
    expect(fontFileName('Fraunces', 'normal', ['400 700'], 'latin', bytes)).toMatch(/^fraunces-normal-400_700-latin-/)
  })
})

describe('licenceUrls', () => {
  test('ofl, apache, ufl in google/fonts, by the family name lower-cased without spaces', () => {
    expect(licenceUrls('Big Shoulders Text')).toEqual([
      { licence: 'OFL', url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/bigshoulderstext/OFL.txt' },
      { licence: 'Apache-2.0', url: 'https://raw.githubusercontent.com/google/fonts/main/apache/bigshoulderstext/LICENSE.txt' },
      { licence: 'UFL', url: 'https://raw.githubusercontent.com/google/fonts/main/ufl/bigshoulderstext/UFL.txt' },
    ])
  })
})

// ── planFonts: golden edits per load pattern ─────────────────────────────────────────────────

describe('planFonts on the detect fixtures: every edited file comes out as fonts-wire/expected/', () => {
  test.each(Object.keys(CASES))('%s', async (name) => {
    const files = CASES[name]!()
    const report = reportOf(files)
    expect(report.fonts.status).toBe('wire')
    const plan = ok(await planFonts(files, report, { fetch: network(), now: DATE }))
    const expected = treeOf(join(WIRE, 'expected', name))
    expect([...new Set(plan.edits.map((e) => e.file))].sort()).toEqual([...expected.keys()].sort())
    for (const [path, want] of expected) expect(applyEdits(files.read(path), plan.edits.filter((e) => e.file === path)), path).toBe(want)
    expect(plan.newFiles.map((f) => f.path)).toContain('src/styles/fonts.css')
    for (const f of plan.fontFiles) expect(f.path).toMatch(/^public\/fonts\/[a-z0-9-]+-(?:normal|italic)-[0-9_]+-[a-z-]+-[0-9a-f]{8}\.woff2$/)
    // After wiring, detect sees a self-hosted site: no Google reference is left anywhere.
    const wired = detectFonts(after(files, plan), ENTRY)
    expect(wired).toMatchObject({ status: 'self-hosted', reasons: [], locations: [], csp: [] })
  })

  test('fonts.css is the header, then Google\'s latin and latin-ext blocks verbatim with local urls', async () => {
    const files = CASES['site-1228881255']!()
    const plan = ok(await planFonts(files, reportOf(files), { fetch: network(), now: DATE }))
    const css = plan.newFiles.find((f) => f.path === 'src/styles/fonts.css')!.text
    const header = [
      '/*',
      ` * Generated from ${URLS['oswald-barlow']}`,
      ' * on 2026-10-19 by the astro-consent rollout tool: Google\'s own faces, served from /fonts/.',
      ' * Subsets: latin, latin-ext. Left out: cyrillic, cyrillic-ext, vietnamese.',
      ' * Licences: /fonts/LICENSE-barlow.txt (OFL), /fonts/LICENSE-oswald.txt (OFL).',
      ' */',
      '',
    ].join('\n')
    expect(css.slice(0, header.length)).toBe(header)
    const google = parseCss2(css2('oswald-barlow')).filter((f) => f.subset === 'latin' || f.subset === 'latin-ext')
    const local = parseCss2Local(css.slice(header.length))
    expect(local).toHaveLength(google.length)
    const byPath = new Map(plan.fontFiles.map((f) => [f.path, f.bytes]))
    google.forEach((g, i) => {
      const l = local[i]!
      expect(l.subset).toBe(g.subset)
      expect(l.block).toBe(g.block.replace(g.src, l.src))
      expect(l.src).toMatch(/^\/fonts\//)
      // The local file holds exactly the bytes Google served for that face.
      expect(Buffer.from(byPath.get(`public${l.src}`)!).toString()).toBe(Buffer.from(fakeWoff2(g.src)).toString())
    })
    // Oswald is variable: its four weights share one file per subset.
    expect(plan.fontFiles.filter((f) => f.path.startsWith('public/fonts/oswald-'))).toHaveLength(2)
    expect(plan.fontFiles.map((f) => f.path).filter((p) => p.startsWith('public/fonts/oswald-')).every((p) => p.includes('-400_700-'))).toBe(true)
    expect(plan.fontFiles).toHaveLength(new Set(google.map((g) => g.src)).size)
    expect(plan.newFiles.map((f) => f.path).sort()).toEqual(['public/fonts/LICENSE-barlow.txt', 'public/fonts/LICENSE-oswald.txt', 'src/styles/fonts.css'])
    expect(plan.newFiles.find((f) => f.path === 'public/fonts/LICENSE-oswald.txt')!.text).toBe(licenceText('oswald'))
    expect(css.endsWith('}\n')).toBe(true)
  })

  test('every face keeps font-display: swap (added where Google left it out)', async () => {
    const files = CASES['site-1222250001']!()
    const noSwap = css2('figtree').replaceAll('  font-display: swap;\n', '')
    const plan = ok(await planFonts(files, reportOf(files), { fetch: network({ [URLS.figtree]: text(noSwap, 'text/css') }), now: DATE }))
    const css = plan.newFiles.find((f) => f.path === 'src/styles/fonts.css')!.text
    expect(css.match(/@font-face/g)).toHaveLength(10)
    expect(css.match(/font-display: swap;/g)).toHaveLength(10)
  })

  test('an arrow in the site\'s text keeps the subset that has it, and says why in the header', async () => {
    const files = withFiles(CASES['site-1272266556']!(), { 'src/pages/index.astro': '<a href="/kontakt">Kontakta oss →</a>\n' })
    const plan = ok(await planFonts(files, reportOf(files), { fetch: network(), now: DATE }))
    const css = plan.newFiles.find((f) => f.path === 'src/styles/fonts.css')!.text
    expect(css).toContain(' * Subsets: latin, latin-ext, math (U+2192), symbols (U+2192).')
    expect(plan.fontFiles.some((f) => f.path.startsWith('public/fonts/open-sans-normal-400_700-symbols-'))).toBe(true)
  })

  test('the plan is deterministic: the same inputs give the same plan', async () => {
    const files = CASES['site-1270108078']!()
    const a = await planFonts(files, reportOf(files), { fetch: network(), now: DATE })
    const b = await planFonts(files, reportOf(files), { fetch: network(), now: DATE })
    expect(a).toEqual(b)
  })

  test('the css entry gets the import relative to its own folder', async () => {
    const base = CASES['site-1228881255']!()
    const files = withFiles(base, { 'src/global.css': base.read(ENTRY), [ENTRY]: null, 'src/layouts/Base.astro': base.read('src/layouts/Base.astro').replace('../styles/global.css', '../global.css') })
    const plan = ok(await planFonts(files, reportOf(files, 'src/global.css'), { fetch: network(), now: DATE }))
    expect(applyEdits(files.read('src/global.css'), plan.edits.filter((e) => e.file === 'src/global.css'))).toBe('@import "tailwindcss";\n@import "./styles/fonts.css";\n@plugin "daisyui";\n')
  })

  test('a Google Fonts comment right above the links goes with them; a blank line between keeps it', async () => {
    const base = CASES['site-1228881255']!()
    const layout = base.read('src/layouts/Base.astro')
    const commented = layout.replace('    <link rel="preconnect" href="https://fonts.googleapis.com" />', '\n    <!-- Google Fonts: Oswald (headings) + Barlow (body) -->\n    <link rel="preconnect" href="https://fonts.googleapis.com" />')
    const files = withFiles(base, { 'src/layouts/Base.astro': `${commented.replace('  </head>', '\n  </head>')}` })
    const plan = ok(await planFonts(files, reportOf(files), { fetch: network(), now: DATE }))
    const out = applyEdits(files.read('src/layouts/Base.astro'), plan.edits.filter((e) => e.file === 'src/layouts/Base.astro'))
    expect(out).toContain('    <link rel="icon" href="/favicon.webp" />\n\n  </head>')
    expect(out).not.toContain('Google Fonts')

    const apart = layout.replace('    <link rel="preconnect" href="https://fonts.googleapis.com" />', '    <!-- Site icons -->\n\n    <link rel="preconnect" href="https://fonts.googleapis.com" />')
    const files2 = withFiles(base, { 'src/layouts/Base.astro': apart })
    const plan2 = ok(await planFonts(files2, reportOf(files2), { fetch: network(), now: DATE }))
    const out2 = applyEdits(apart, plan2.edits.filter((e) => e.file === 'src/layouts/Base.astro'))
    expect(out2).toContain('<!-- Site icons -->\n  </head>')
  })
})

/** fonts.css after its header: each `/* subset *\/` + @font-face block, with its local url. */
function parseCss2Local(css: string): { subset: string; block: string; src: string }[] {
  return [...css.matchAll(/\/\* ([\w-]+) \*\/\n(@font-face \{[^}]*\})/g)].map((m) => ({
    subset: m[1]!,
    block: m[2]!,
    src: /url\(([^)]+)\)/.exec(m[2]!)![1]!,
  }))
}

// ── refusals: nothing planned, nothing written ───────────────────────────────────────────────

describe('planFonts refuses, with nothing planned', () => {
  const linkSite = (): SiteFiles => CASES['site-1228881255']!()

  test('a report from before fonts detection: run detect again; no request is made', async () => {
    const net = network()
    const plan = await planFonts(linkSite(), { css: { entry: ENTRY } }, { fetch: net, now: DATE })
    expect(plan).toEqual({ ok: false, refusals: [{ file: '', target: 'google fonts', reason: expect.stringMatching(/run detect again/) }] })
    expect(net.calls).toEqual([])
  })

  test('status needs-human (its reasons), none and self-hosted (nothing to do); no request is made', async () => {
    const net = network()
    const files = linkSite()
    const base = reportOf(files)
    await refused(files, net, 'needs a look', { ...base, fonts: { ...base.fonts, status: 'needs-human', url: null, reasons: ['src/x.ts: Google Fonts host mentioned'] } })
    await refused(files, net, 'src/x.ts: Google Fonts host mentioned', { ...base, fonts: { ...base.fonts, status: 'needs-human', url: null, reasons: ['src/x.ts: Google Fonts host mentioned'] } })
    await refused(files, net, /no Google Fonts to self-host \(status none\)/, { ...base, fonts: { status: 'none', url: null, urls: [], locations: [], csp: [], reasons: [] } })
    await refused(files, net, /status self-hosted/, { ...base, fonts: { status: 'self-hosted', url: null, urls: [], locations: [], csp: [], reasons: [] } })
    expect(net.calls).toEqual([])
  })

  test('src/styles/fonts.css or anything in public/fonts/ already there', async () => {
    const files = linkSite()
    const report = reportOf(files)
    await refused(withFiles(files, { 'src/styles/fonts.css': '' }), network(), 'src/styles/fonts.css already exists', report)
    await refused(withFiles(files, { 'public/fonts/a.woff2': 'x' }), network(), 'public/fonts/ already exists', report)
  })

  test('the css2 request fails, answers 404, or answers without @font-face', async () => {
    const files = linkSite()
    await refused(files, network({ [URLS['oswald-barlow']]: new Error('getaddrinfo ENOTFOUND fonts.googleapis.com') }), /fonts\.googleapis\.com\/css2.*ENOTFOUND/)
    await refused(files, network({ [URLS['oswald-barlow']]: text('nope', 'text/html', 404) }), /answered 404/)
    await refused(files, network({ [URLS['oswald-barlow']]: text('<!doctype html><p>Sorry</p>', 'text/html') }), /no @font-face/)
  })

  test('a response with truetype faces (what an old User-Agent gets) or without latin', async () => {
    const files = linkSite()
    const ttf = css2('oswald-barlow').replaceAll(".woff2) format('woff2')", ".ttf) format('truetype')")
    await refused(files, network({ [URLS['oswald-barlow']]: text(ttf, 'text/css') }), /woff2/)
    const noLatin = css2('oswald-barlow').replace(/\/\* latin \*\/\n@font-face \{[^}]*\}\n/g, '')
    await refused(files, network({ [URLS['oswald-barlow']]: text(noLatin, 'text/css') }), /no latin subset/)
  })

  test('a woff2 download fails, answers 500, or is not a woff2', async () => {
    const files = linkSite()
    const first = parseCss2(css2('oswald-barlow')).find((f) => f.subset === 'latin')!.src
    await refused(files, network({ [first]: new Error('socket hang up') }), /socket hang up/)
    await refused(files, network({ [first]: { status: 500, contentType: 'text/html', body: new Uint8Array() } }), /answered 500/)
    await refused(files, network({ [first]: text('<html>', 'text/html') }), /not a woff2/)
  })

  test('a family whose licence is in none of ofl/, apache/, ufl/, or whose licence request fails', async () => {
    const files = linkSite()
    const [ofl] = licenceUrls('Oswald')
    await refused(files, network({ [ofl!.url]: text('404: Not Found', 'text/plain', 404) }), /no licence for Oswald in google\/fonts/)
    await refused(files, network({ [ofl!.url]: text('oops', 'text/plain', 500) }), /answered 500/)
    await refused(files, network({ [ofl!.url]: text('Hello', 'text/plain') }), /not the OFL/)
  })

  test('an Apache family gets its LICENSE.txt', async () => {
    const files = linkSite()
    const [ofl, apache] = licenceUrls('Barlow')
    const plan = ok(
      await planFonts(files, reportOf(files), {
        fetch: network({ [ofl!.url]: text('404', 'text/plain', 404), [apache!.url]: text('                                 Apache License\n                           Version 2.0, January 2004\n') }),
        now: DATE,
      }),
    )
    expect(plan.newFiles.find((f) => f.path === 'public/fonts/LICENSE-barlow.txt')!.text).toContain('Apache License')
    expect(plan.newFiles.find((f) => f.path === 'src/styles/fonts.css')!.text).toContain('/fonts/LICENSE-barlow.txt (Apache-2.0)')
  })

  test('a CSP directive that would be left with no source', async () => {
    const base = linkSite()
    const layout = base.read('src/layouts/Base.astro').replace(
      '    <link rel="icon"',
      `    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src https://fonts.gstatic.com" />\n    <link rel="icon"`,
    )
    const files = withFiles(base, { 'src/layouts/Base.astro': layout })
    expect(reportOf(files).fonts.status).toBe('wire')
    await refused(files, network(), /connect-src would be left with no source/)
  })

  test('a css entry without @import "tailwindcss"', async () => {
    const files = withFiles(linkSite(), { [ENTRY]: '@plugin "daisyui";\n' })
    await refused(files, network(), /@import "tailwindcss"/, { ...reportOf(linkSite()), css: { entry: ENTRY } })
  })
})

/** A css2 answer without `family`'s faces, as Google answers when it cannot serve the axes asked for (#98). */
const withoutFamily = (css: string, family: string): string => css.replace(new RegExp(`/\\* [\\w-]+ \\*/\\n@font-face \\{[^}]*font-family: '${family}';[^}]*\\}\\n`, 'g'), '')

describe('#98: a family Google leaves out of the css2 answer refuses the plan', () => {
  const linkSite = (): SiteFiles => CASES['site-1228881255']!()

  test('the fake answer really lacks the family, and keeps the other', () => {
    const families = new Set(parseCss2(withoutFamily(css2('oswald-barlow'), 'Barlow')).map((f) => f.family))
    expect(families).toEqual(new Set(['Oswald']))
  })

  test('planFonts: Barlow missing from the answer is refused, naming the family and its axes', async () => {
    const files = linkSite()
    await refused(
      files,
      network({ [URLS['oswald-barlow']]: text(withoutFamily(css2('oswald-barlow'), 'Barlow'), 'text/css') }),
      'Google returned no faces for Barlow (ital,wght): check the axes in the URL',
    )
  })

  test('the case from the issue: Noto Serif with opsz left out, Open Sans served', async () => {
    const url = 'https://fonts.googleapis.com/css2?family=Noto+Serif:ital,opsz,wght@0,6..72,300;0,6..72,400;1,6..72,300&family=Open+Sans:wght@400;500;600&display=swap'
    const answer = withoutFamily(css2('kanit-opensans'), 'Kanit')
    const net = network({}, { [url]: answer })
    await expect(selfHostFonts(linkSite(), url, { fetch: net, now: DATE })).rejects.toThrow('Google returned no faces for Noto Serif (ital,opsz,wght): check the axes in the URL')
    expect(net.calls).toEqual([url])
  })

  test('names with + and spaces (Open+Sans, Open%20Sans) match the answer\'s Open Sans; all families back passes', async () => {
    const plus = URLS['kanit-opensans']
    const spaced = plus.replace('Open+Sans', 'Open%20Sans')
    const net = network({}, { [spaced]: css2('kanit-opensans') })
    for (const url of [plus, spaced]) {
      const hosted = await selfHostFonts(linkSite(), url, { fetch: net, now: DATE })
      expect(hosted.notes[0]).toMatch(/2 families/)
    }
  })

  test('Open Sans missing is refused with its axes; a family named without axes is named alone', async () => {
    const net = network({ [URLS['kanit-opensans']]: text(withoutFamily(css2('kanit-opensans'), 'Open Sans'), 'text/css') })
    await expect(selfHostFonts(linkSite(), URLS['kanit-opensans'], { fetch: net, now: DATE })).rejects.toThrow('Google returned no faces for Open Sans (wght): check the axes in the URL')
    const bare = 'https://fonts.googleapis.com/css2?family=Kanit:wght@500;600;700;800&family=Open+Sans&display=swap'
    const net2 = network({}, { [bare]: withoutFamily(css2('kanit-opensans'), 'Open Sans') })
    await expect(selfHostFonts(linkSite(), bare, { fetch: net2, now: DATE })).rejects.toThrow('Google returned no faces for Open Sans: check the family name in the URL')
  })

  test('a css v1 URL (family=A:400,700|B:300): each family after | is compared; a dropped Lato is refused with its styles', async () => {
    const v1 = 'https://fonts.googleapis.com/css?family=Oswald:400,700|Lato:300,400i&display=swap'
    const answer = readFileSync(join(WIRE, 'css2', 'css1-oswald-lato.css.txt'), 'utf8')
    const net = network({}, { [v1]: withoutFamily(answer, 'Lato') })
    await expect(selfHostFonts(linkSite(), v1, { fetch: net, now: DATE })).rejects.toThrow('Google returned no faces for Lato (300,400i): check the axes in the URL')
  })

  test('two families both left out are named together', async () => {
    const url = 'https://fonts.googleapis.com/css2?family=Noto+Serif:opsz@6..72&family=Fake+Font:wght@400&family=Open+Sans:wght@400&display=swap'
    const net = network({}, { [url]: withoutFamily(css2('kanit-opensans'), 'Kanit') })
    await expect(selfHostFonts(linkSite(), url, { fetch: net, now: DATE })).rejects.toThrow('Google returned no faces for Noto Serif (opsz), Fake Font (wght): check the axes in the URL')
  })
})

// ── on disk: run.ts fonts and wire (each describe: 20 s, git clones time out under full-suite load) ──

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
function writeTree(dir: string, tree: Map<string, string>): void {
  for (const [path, t] of tree) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), t)
  }
}
/** A clone of a bare origin whose main holds `tree`. */
function checkout(tree: Map<string, string>): string {
  const origin = temp('fonts-origin-')
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  const seed = temp('fonts-seed-')
  git(seed, 'init', '-q', '-b', 'main')
  writeTree(seed, tree)
  git(seed, 'add', '-A')
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@example.se', 'commit', '-q', '-m', 'site')
  git(seed, 'push', '-q', origin, 'main')
  const parent = temp('fonts-clone-')
  git(parent, 'clone', '-q', origin, 'site')
  const dir = join(parent, 'site')
  git(dir, 'config', 'user.name', 't')
  git(dir, 'config', 'user.email', 't@example.se')
  return dir
}
/** A minimal wireable site: site 1228881255's layout and entry, plus what detect needs. */
function linkTree(): Map<string, string> {
  return new Map([
    ...treeOf(join(FIXTURES, 'fonts', 'site-1228881255')),
    ['package.json', JSON.stringify({ dependencies: { astro: '^6.1.6' } })],
    ['astro.config.mjs', "import { defineConfig } from 'astro/config'\nexport default defineConfig({})\n"],
  ])
}
const status = (dir: string) => git(dir, 'status', '--porcelain', '--untracked-files=all')
/** No open consent-banner PR on GitHub (the real lookup runs gh; tests never do). */
const noPrs = async (): Promise<string[]> => []

describe('run.ts fonts', { timeout: 20_000 }, () => {
  test('parseFontsArgs: a dir and an optional --dry-run', () => {
    expect(parseFontsArgs(['site'])).toEqual({ dir: 'site', dryRun: false })
    expect(parseFontsArgs(['--dry-run', 'site'])).toEqual({ dir: 'site', dryRun: true })
    expect(() => parseFontsArgs([])).toThrow(/usage/)
    expect(() => parseFontsArgs(['site', '--force'])).toThrow(/--force/)
    expect(() => parseFontsArgs(['a', 'b'])).toThrow(/one site dir/)
  })

  test('constants: the branch and the commit message', () => {
    expect(FONTS_BRANCH).toBe('fonts-selfhost')
    expect(FONTS_COMMIT_MESSAGE).toBe('feat: Google Fonts från sajten själv (self-hosted)')
  })

  test('--dry-run prints the diff and the new files, and writes nothing', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    const { code, output } = await runFonts(dir, { dryRun: true, fetch: network(), now: DATE, openPrs: noPrs })
    expect(code).toBe(0)
    expect(output).toContain('--- a/src/layouts/Base.astro')
    expect(output).toContain('-    <link rel="preconnect" href="https://fonts.googleapis.com" />')
    expect(output).toContain('+@import "./fonts.css";')
    expect(output).toContain('+++ b/src/styles/fonts.css')
    expect(output).toMatch(/new +public\/fonts\/oswald-normal-400_700-latin-[0-9a-f]{8}\.woff2 \(\d+ bytes\)/)
    expect(output).toMatch(/new +public\/fonts\/LICENSE-oswald\.txt/)
    expect(status(dir)).toBe('')
    expect(git(dir, 'branch', '--show-current')).toBe('main')
  })

  test('commits everything on fonts-selfhost from origin/main, one commit, nothing else changed', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    const net = network()
    const { code, output } = await runFonts(dir, { dryRun: false, fetch: net, now: DATE, openPrs: noPrs })
    expect(code).toBe(0)
    expect(output).toContain(`committed on ${FONTS_BRANCH}`)
    expect(git(dir, 'branch', '--show-current')).toBe(FONTS_BRANCH)
    expect(git(dir, 'rev-parse', 'HEAD~1')).toBe(git(dir, 'rev-parse', 'origin/main'))
    expect(git(dir, 'log', '-1', '--format=%s')).toBe(FONTS_COMMIT_MESSAGE)
    expect(status(dir)).toBe('')
    const changed = git(dir, 'diff', '--name-only', 'HEAD~1', 'HEAD').split('\n')
    expect(changed.filter((p) => !p.startsWith('public/fonts/')).sort()).toEqual(['src/layouts/Base.astro', 'src/styles/fonts.css', 'src/styles/global.css'])
    expect(readFileSync(join(dir, 'src/layouts/Base.astro'), 'utf8')).toBe(treeOf(join(WIRE, 'expected', 'site-1228881255')).get('src/layouts/Base.astro'))
    // The woff2 files are written byte for byte.
    const woff2 = changed.filter((p) => p.endsWith('.woff2'))
    expect(woff2.length).toBeGreaterThan(0)
    for (const p of woff2) expect(readFileSync(join(dir, p)).subarray(0, 4).toString()).toBe('wOF2')
  })

  test('refuses (exit 3, nothing written) when the plan is refused', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    const { code, output } = await runFonts(dir, { dryRun: false, fetch: network({ [URLS['oswald-barlow']]: new Error('offline') }), now: DATE, openPrs: noPrs })
    expect(code).toBe(3)
    expect(output).toContain('nothing was written')
    expect(git(dir, 'branch', '--show-current')).toBe('main')
    expect(status(dir)).toBe('')
  })

  test('an existing fonts-selfhost branch, locally or on origin, or a dirty tree: an error, nothing written', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    git(dir, 'branch', FONTS_BRANCH)
    await expect(runFonts(dir, { dryRun: false, fetch: network(), now: DATE, openPrs: noPrs })).rejects.toThrow(/fonts-selfhost already exists locally/)
    git(dir, 'push', '-q', 'origin', FONTS_BRANCH)
    git(dir, 'branch', '-D', FONTS_BRANCH)
    await expect(runFonts(dir, { dryRun: false, fetch: network(), now: DATE, openPrs: noPrs })).rejects.toThrow(/origin already has a fonts-selfhost branch/)
    expect(status(dir)).toBe('')

    const dirty = checkout(linkTree())
    runDetect(dirty, ['site-1228881255.se'])
    writeFileSync(join(dirty, 'stray.txt'), 'x')
    await expect(runFonts(dirty, { dryRun: false, fetch: network(), now: DATE, openPrs: noPrs })).rejects.toThrow(/not clean/)
    expect(existsSync(join(dirty, 'public/fonts'))).toBe(false)
  })
})

describe('run.ts wire: fonts as a second commit on consent-banner', { timeout: 20_000 }, () => {
  const PILOT_FONTS_URL = 'https://fonts.googleapis.com/css2?family=Montserrat:wght@100;200;300;400&family=Poppins:wght@300;400&display=swap'
  const pilotNet = (over: Record<string, Answer | Error> = {}) => network(over, { [PILOT_FONTS_URL]: pilotCss2() })
  const pilotDir = (): string => checkout(treeOf(join(FIXTURES, 'site-1218869363', 'before')))

  test('parseWireArgs (PR 3): fonts are on by default, --no-fonts skips them; --fonts is gone and says so', () => {
    expect(parseWireArgs(['site'])).toEqual({ dir: 'site', dryRun: false, fonts: true, sentry: true })
    expect(parseWireArgs(['--dry-run', 'site', '--no-fonts'])).toEqual({ dir: 'site', dryRun: true, fonts: false, sentry: true })
    expect(() => parseWireArgs(['site', '--fonts'])).toThrow(/unknown option --fonts \(fonts are self-hosted by default now; --no-fonts skips them\)/)
  })

  test('--no-fonts: wire is what it was before the fonts: one commit, no request, fonts untouched', async () => {
    const dir = pilotDir()
    runDetect(dir, ['site-1218869363.se'])
    const net = pilotNet()
    const { code, output } = await runWire(dir, { sentry: false, dryRun: false, fonts: false, fetch: net, install: () => {}, openPrs: noPrs })
    expect(code).toBe(0)
    expect(output).toContain(`committed on ${BRANCH}\n`)
    expect(git(dir, 'log', '-1', '--format=%s')).toBe(COMMIT_MESSAGE)
    expect(git(dir, 'rev-parse', 'HEAD~1')).toBe(git(dir, 'rev-parse', 'origin/main'))
    expect(readFileSync(join(dir, 'src/layouts/Base.astro'), 'utf8')).toContain('fonts.googleapis.com')
    expect(net.calls).toEqual([])
  })

  test('two commits: the banner exactly as before, then the fonts commit with only the fonts paths', async () => {
    const dir = pilotDir()
    const report = runDetect(dir, ['site-1218869363.se'])
    expect(report.fonts?.status).toBe('wire')
    // PR 3: no option needed, the fonts are self-hosted by default.
    const { code, output } = await runWire(dir, { sentry: false, dryRun: false, fetch: pilotNet(), now: DATE, install: () => {}, openPrs: noPrs })
    expect(code).toBe(0)
    expect(output).toContain(`committed on ${BRANCH} (2 commits)`)
    expect(git(dir, 'branch', '--show-current')).toBe(BRANCH)
    expect(git(dir, 'log', '-2', '--format=%s').split('\n')).toEqual([FONTS_COMMIT_MESSAGE, COMMIT_MESSAGE])
    expect(git(dir, 'rev-parse', 'HEAD~2')).toBe(git(dir, 'rev-parse', 'origin/main'))
    // The banner commit is the banner wiring alone: expected/ of the pilot fixture.
    const expected = treeOf(join(FIXTURES, 'site-1218869363', 'expected'))
    for (const [path, want] of expected) expect(execFileSync('git', ['show', `HEAD~1:${path}`], { cwd: dir, encoding: 'utf8' }), path).toBe(want)
    const fontsPaths = git(dir, 'diff', '--name-only', 'HEAD~1', 'HEAD').split('\n')
    expect(fontsPaths.filter((p) => !p.startsWith('public/fonts/')).sort()).toEqual(['src/layouts/Base.astro', 'src/styles/fonts.css', 'src/styles/global.css'])
    const layout = readFileSync(join(dir, 'src/layouts/Base.astro'), 'utf8')
    expect(layout).not.toContain('fonts.g')
    expect(layout).toContain('<ConsentBanner />')
    const css = readFileSync(join(dir, 'src/styles/global.css'), 'utf8')
    expect(css.startsWith('@import "tailwindcss";\n@import "./fonts.css";\n@plugin "daisyui";\n@source ')).toBe(true)
    expect(status(dir)).toBe('')
  })

  test('a refused fonts plan refuses the whole wire (exit 3, nothing written) and says how to wire the banner alone', async () => {
    const dir = pilotDir()
    runDetect(dir, ['site-1218869363.se'])
    const { code, output } = await runWire(dir, { sentry: false, dryRun: false, fetch: pilotNet({ [PILOT_FONTS_URL]: new Error('offline') }), install: () => {}, openPrs: noPrs })
    expect(code).toBe(3)
    expect(output).toContain('wire --no-fonts wires the banner alone')
    expect(git(dir, 'branch', '--show-current')).toBe('main')
    expect(status(dir)).toBe('')
  })

  test('--dry-run shows the banner diff and the fonts diff, writes nothing', async () => {
    const dir = pilotDir()
    runDetect(dir, ['site-1218869363.se'])
    const { code, output } = await runWire(dir, { sentry: false, dryRun: true, fetch: pilotNet(), now: DATE })
    expect(code).toBe(0)
    expect(output).toContain("+import ConsentBanner from '@visionmediahq/astro-consent/components/ConsentBanner.astro'")
    expect(output).toContain('+++ b/src/styles/fonts.css')
    expect(output).toContain('+@import "./fonts.css";')
    expect(status(dir)).toBe('')
  })
})

// ── review of #75 ────────────────────────────────────────────────────────────────────────────

describe('review of #75: stale reports, files changed on disk, recovery', { timeout: 20_000 }, () => {
  const pilotUrl = 'https://fonts.googleapis.com/css2?family=Montserrat:wght@100;200;300;400&family=Poppins:wght@300;400&display=swap'

  test('a report whose offsets no longer fit the checkout is refused (run detect again), no request made; after detect it plans cleanly', async () => {
    // The repro: detect, wire the banner, that branch becomes main, fonts without re-detecting.
    // Sentry is self-hosted in the same wire (a stand-in bundle), or fonts would wait for run.ts sentry.
    const dir = checkout(treeOf(join(FIXTURES, 'site-1218869363', 'before')))
    runDetect(dir, ['site-1218869363.se'])
    expect((await runWire(dir, { sentryBundle: async () => new TextEncoder().encode('/*! @sentry/browser stand-in */\n'), dryRun: false, fonts: false, install: () => {}, openPrs: noPrs })).code).toBe(0)
    git(dir, 'push', '-q', 'origin', `${BRANCH}:main`)
    git(dir, 'fetch', '-q', 'origin')
    git(dir, 'switch', '-q', 'main')
    git(dir, 'reset', '-q', '--hard', 'origin/main')
    git(dir, 'branch', '-q', '-D', BRANCH)
    const net = network({}, { [pilotUrl]: pilotCss2() })
    const stale = await runFonts(dir, { dryRun: true, fetch: net, now: DATE, openPrs: noPrs })
    expect(stale.code).toBe(3)
    expect(stale.output).toMatch(/report\.fonts no longer matches the checkout: run detect again/)
    expect(net.calls).toEqual([])

    runDetect(dir, ['site-1218869363.se'])
    const fresh = await runFonts(dir, { dryRun: true, fetch: net, now: DATE, openPrs: noPrs })
    expect(fresh.code).toBe(0)
    expect(fresh.output).not.toMatch(/^-.*(?:viewport|favicon)/m)
    expect(fresh.output).toMatch(/^-.*fonts\.googleapis\.com\/css2/m)
    // Only the fonts.css header comment may name the URL.
    expect(fresh.output).not.toMatch(/^\+(?! \*).*fonts\.g(?:oogleapis|static)\.com/m)
  })

  test('planFonts refuses a report.fonts that a fresh detect does not reproduce', async () => {
    const files = CASES['site-1228881255']!()
    const report = reportOf(files)
    const shifted = { ...report, fonts: { ...report.fonts, locations: report.fonts.locations.map((l) => ({ ...l, start: l.start + 3, end: l.end + 3 })) } }
    await refused(files, network(), /run detect again/, shifted)
  })

  test('a file changed on disk after planning: commitFonts refuses before writing or switching branch', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    const site = diskSite(dir)
    const report = JSON.parse(readFileSync(join(dir, '.rollout/report.json'), 'utf8')) as { fonts: FontsInfo; css: { entry: string | null } }
    const plan = ok(await planFonts(site, report, { fetch: network(), now: DATE }))
    const files = fontsFiles((p) => site.read(p), plan)
    writeFileSync(join(dir, 'src/layouts/Base.astro'), `${site.read('src/layouts/Base.astro')}\n`)
    expect(() => commitFonts(dir, files, { branch: FONTS_BRANCH })).toThrow(/src\/layouts\/Base\.astro changed since it was planned/)
    expect(existsSync(join(dir, 'public/fonts'))).toBe(false)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
  })

  test('a fonts commit that fails after the banner commit says the banner is committed and the fonts are not', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    const site = diskSite(dir)
    const report = JSON.parse(readFileSync(join(dir, '.rollout/report.json'), 'utf8')) as { fonts: FontsInfo; css: { entry: string | null } }
    const files = fontsFiles((p) => site.read(p), ok(await planFonts(site, report, { fetch: network(), now: DATE })))
    writeFileSync(join(dir, 'stray.txt'), 'x')
    expect(() => commitFonts(dir, files, { onto: BRANCH })).toThrow(/the banner is committed on consent-banner, the fonts are not/)
  })

  test('wire --fonts: a file changed since planning, after the banner commit, also gets the banner-is-committed recovery text', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    const site = diskSite(dir)
    const report = JSON.parse(readFileSync(join(dir, '.rollout/report.json'), 'utf8')) as { fonts: FontsInfo; css: { entry: string | null } }
    const files = fontsFiles((p) => site.read(p), ok(await planFonts(site, report, { fetch: network(), now: DATE })))
    writeFileSync(join(dir, 'src/layouts/Base.astro'), `${site.read('src/layouts/Base.astro')}\n`)
    expect(() => commitFonts(dir, files, { onto: BRANCH })).toThrow(/changed since it was planned[\s\S]*the banner is committed on consent-banner, the fonts are not/)
    expect(existsSync(join(dir, 'public/fonts'))).toBe(false)
  })
})

describe('review of #75: run.ts fonts and consent-banner', { timeout: 20_000 }, () => {
  test('a consent-banner branch on origin that main has (or none) is no obstacle', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    git(dir, 'push', '-q', 'origin', 'main:consent-banner')
    expect((await runFonts(dir, { dryRun: true, fetch: network(), now: DATE, openPrs: noPrs })).code).toBe(0)
  })

  test('refused (exit 3) while origin has a consent-banner branch main does not have, or an open consent-banner PR', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    git(dir, 'switch', '-q', '-c', 'consent-banner')
    writeFileSync(join(dir, 'x.txt'), 'x')
    git(dir, 'add', 'x.txt')
    git(dir, 'commit', '-q', '-m', 'banner')
    git(dir, 'push', '-q', 'origin', 'consent-banner')
    git(dir, 'switch', '-q', 'main')
    git(dir, 'branch', '-q', '-D', 'consent-banner')
    git(dir, 'update-ref', '-d', 'refs/remotes/origin/consent-banner')
    const branch = await runFonts(dir, { dryRun: false, fetch: network(), now: DATE, openPrs: noPrs })
    expect(branch.code).toBe(3)
    expect(branch.output).toMatch(/origin has a consent-banner branch \([0-9a-f]{7}\) that is not in origin\/main: if it was already merged \(squash\), delete it on GitHub/)
    expect(git(dir, 'branch', '--show-current')).toBe('main')

    git(dir, 'push', '-q', 'origin', '--delete', 'consent-banner')
    const pr = await runFonts(dir, { dryRun: false, fetch: network(), now: DATE, openPrs: async () => ['https://github.com/visionmediahq/site/pull/9'] })
    expect(pr.code).toBe(3)
    expect(pr.output).toContain('open consent-banner PR https://github.com/visionmediahq/site/pull/9')
    expect(status(dir)).toBe('')
  })

  test('main moved on GitHub since the last fetch: a branch merged there is still seen as merged', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    // Someone else merges a banner branch on GitHub: origin's main and consent-banner move, the clone has not fetched.
    const other = temp('fonts-other-')
    git(other, 'clone', '-q', git(dir, 'remote', 'get-url', 'origin'), 'o')
    const o = join(other, 'o')
    git(o, 'config', 'user.name', 't')
    git(o, 'config', 'user.email', 't@example.se')
    writeFileSync(join(o, 'x.txt'), 'x')
    git(o, 'add', 'x.txt')
    git(o, 'commit', '-q', '-m', 'banner')
    git(o, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:consent-banner')
    const r = await runFonts(dir, { dryRun: true, fetch: network(), now: DATE, openPrs: noPrs })
    expect(r.output).not.toMatch(/consent-banner branch/)
  })

  test('origin unreachable: an error that says whether a consent-banner branch exists is unknown, nothing written', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    git(dir, 'remote', 'set-url', 'origin', join(tmpdir(), 'no-such-origin-for-fonts-test'))
    await expect(runFonts(dir, { dryRun: false, fetch: network(), now: DATE, openPrs: noPrs })).rejects.toThrow(
      /whether origin has a consent-banner branch is unknown; nothing written/,
    )
    expect(status(dir)).toBe('')
  })
})

describe('review of #75: CSP, subsets per family, comments', () => {
  const linkSite = (): SiteFiles => CASES['site-1228881255']!()
  const withMeta = (content: string): SiteFiles => {
    const base = linkSite()
    return withFiles(base, {
      'src/layouts/Base.astro': base.read('src/layouts/Base.astro').replace('    <link rel="icon"', `    <meta http-equiv="Content-Security-Policy" content="${content}" />\n    <link rel="icon"`),
    })
  }

  test('a directive whose only source sits on the line below is still seen as emptied', async () => {
    const files = withMeta("default-src 'self';\n      connect-src\n        https://fonts.gstatic.com")
    expect(reportOf(files).fonts.status).toBe('wire')
    await refused(files, network(), /connect-src would be left with no source/)
  })

  test('a multi-line directive that keeps another source is fine', async () => {
    const files = withMeta("default-src 'self';\n      font-src\n        'self'\n        https://fonts.gstatic.com")
    const plan = ok(await planFonts(files, reportOf(files), { fetch: network(), now: DATE }))
    const out = applyEdits(files.read('src/layouts/Base.astro'), plan.edits.filter((e) => e.file === 'src/layouts/Base.astro'))
    expect(out).toContain("font-src\n        'self'")
    expect(out).not.toContain('gstatic')
  })

  test('a Google host alone on the line after the other sources is cut with its line break: font-src \'self\';', async () => {
    const files = withMeta("default-src 'self'; font-src 'self'\n        https://fonts.gstatic.com; img-src 'self'")
    const plan = ok(await planFonts(files, reportOf(files), { fetch: network(), now: DATE }))
    const out = applyEdits(files.read('src/layouts/Base.astro'), plan.edits.filter((e) => e.file === 'src/layouts/Base.astro'))
    expect(out).toContain(`content="default-src 'self'; font-src 'self'; img-src 'self'"`)
  })

  test('subsets per family: ₫ is in A\'s latin-ext but B has only latin and vietnamese, so B keeps vietnamese', () => {
    const face = (family: string, subset: string, range: string) =>
      `/* ${subset} */\n@font-face {\n  font-family: '${family}';\n  font-style: normal;\n  font-weight: 400;\n  src: url(https://fonts.gstatic.com/s/x/v1/${family}-${subset}.woff2) format('woff2');\n  unicode-range: ${range};\n}\n`
    const LATIN = 'U+0000-00FF, U+2000-206F'
    const css = face('A', 'latin-ext', 'U+0100-02AF, U+20A0-20AB') + face('A', 'latin', LATIN) + face('B', 'vietnamese', 'U+0102-0103, U+20AB') + face('B', 'latin', LATIN)
    const { kept, extra } = selectFaces(parseCss2(css), codePointsOf('Pris: 100 ₫'))
    expect(kept.map((f) => `${f.family} ${f.subset}`)).toEqual(['A latin-ext', 'A latin', 'B vietnamese', 'B latin'])
    expect(extra).toEqual([{ subset: 'vietnamese', codePoints: [0x20ab] }])
  })

  const layoutWith = (above: string): { files: SiteFiles; out: () => Promise<string> } => {
    const base = linkSite()
    const text = base.read('src/layouts/Base.astro').replace('    <link rel="preconnect" href="https://fonts.googleapis.com" />', `${above}\n    <link rel="preconnect" href="https://fonts.googleapis.com" />`)
    const files = withFiles(base, { 'src/layouts/Base.astro': text })
    return {
      files,
      out: async () => {
        const plan = ok(await planFonts(files, reportOf(files), { fetch: network(), now: DATE }))
        return applyEdits(text, plan.edits.filter((e) => e.file === 'src/layouts/Base.astro'))
      },
    }
  }

  test.each([
    ['    <!-- Google Fonts -->', true],
    ['    <!-- Fonts -->', true],
    ['    <!-- Typsnitt -->', true],
    ['    <!-- Typography: Oswald (headings) + Barlow (body) -->', true],
    ['    <!-- DO NOT remove the meta viewport: the fonts scale with it -->', false],
    ['    <!-- Google Fonts:\n         Oswald + Barlow -->', false],
    ['    <!-- Font Awesome icons -->', false],
    ['    <!-- Fonts: Font Awesome + Oswald -->', false],
  ])('comment right above the links: %j removed %s', async (comment, removed) => {
    const out = await layoutWith(comment).out()
    expect(out.includes(comment)).toBe(!removed)
    expect(out).not.toContain('fonts.googleapis.com')
  })

  test('a // fonts comment right above the const goes with it, and so does a trailing comment on its line; another comment stays', async () => {
    const base = CASES['site-1272266556']!()
    const text = base
      .read('src/layouts/Base.astro')
      .replace("import '../styles/global.css'\n", "import '../styles/global.css'\n// site helpers\n")
      .replace('const fontHref =\n', '// Google Fonts stylesheet\nconst fontHref =\n')
      .replace("display=swap'\n", "display=swap' // display=swap keeps text visible\n")
    expect(text).toContain('// Google Fonts stylesheet\nconst fontHref')
    const files = withFiles(base, { 'src/layouts/Base.astro': text })
    const plan = ok(await planFonts(files, reportOf(files), { fetch: network(), now: DATE }))
    const out = applyEdits(text, plan.edits.filter((e) => e.file === 'src/layouts/Base.astro'))
    const want = treeOf(join(WIRE, 'expected', 'site-1272266556')).get('src/layouts/Base.astro')!.replace("import '../styles/global.css'\n", "import '../styles/global.css'\n// site helpers\n")
    expect(out).toBe(want)
  })

  test.each([
    ['// Google Fonts\n// Fonts: Kanit + Open Sans\n', true],
    ['// Google Fonts\n// keep this url in sync with the brand guide\n', false],
  ])('a contiguous // block above the const goes only when every line is a fonts comment: %j', async (block, cut) => {
    const base = CASES['site-1272266556']!()
    const text = base.read('src/layouts/Base.astro').replace('const fontHref =\n', `${block}const fontHref =\n`)
    const files = withFiles(base, { 'src/layouts/Base.astro': text })
    const plan = ok(await planFonts(files, reportOf(files), { fetch: network(), now: DATE }))
    const out = applyEdits(text, plan.edits.filter((e) => e.file === 'src/layouts/Base.astro'))
    expect(out.includes(block)).toBe(!cut)
    expect(out.includes('// Google Fonts')).toBe(!cut)
    expect(out).not.toContain('fontHref')
  })
})

describe('PR 3: wire refused while fonts-selfhost is open (the other direction of #75)', { timeout: 20_000 }, () => {
  const pilotDir = (): string => checkout(treeOf(join(FIXTURES, 'site-1218869363', 'before')))

  test('refused (exit 3) while origin has a fonts-selfhost branch main does not have, or an open fonts-selfhost PR; nothing written', async () => {
    const dir = pilotDir()
    runDetect(dir, ['site-1218869363.se'])
    git(dir, 'switch', '-q', '-c', 'fonts-selfhost')
    writeFileSync(join(dir, 'x.txt'), 'x')
    git(dir, 'add', 'x.txt')
    git(dir, 'commit', '-q', '-m', 'fonts')
    git(dir, 'push', '-q', 'origin', 'fonts-selfhost')
    git(dir, 'switch', '-q', 'main')
    git(dir, 'branch', '-q', '-D', 'fonts-selfhost')
    git(dir, 'update-ref', '-d', 'refs/remotes/origin/fonts-selfhost')
    const asked: string[] = []
    const branch = await runWire(dir, { sentry: false, dryRun: false, fonts: false, install: () => {}, openPrs: async (_r, b) => (asked.push(b), []) })
    expect(branch.code).toBe(3)
    expect(branch.output).toMatch(/origin has a fonts-selfhost branch \([0-9a-f]{7}\) that is not in origin\/main: .*merge or close the fonts first\. Then detect and wire again/)
    expect(asked).toEqual(['fonts-selfhost', 'astro-consent-update', 'sentry-selfhost', 'site-language'])
    expect(git(dir, 'branch', '--show-current')).toBe('main')

    git(dir, 'push', '-q', 'origin', '--delete', 'fonts-selfhost')
    const pr = await runWire(dir, { sentry: false, dryRun: false, fonts: false, install: () => {}, openPrs: async () => ['https://github.com/visionmediahq/site/pull/12'] })
    expect(pr.code).toBe(3)
    expect(pr.output).toContain('open fonts-selfhost PR https://github.com/visionmediahq/site/pull/12: merge or close it first, then detect and wire again')
    expect(status(dir)).toBe('')
    expect(git(dir, 'branch', '--list', 'consent-banner')).toBe('')
  })

  test('a fonts-selfhost branch main already has is no obstacle; a dry run does not ask GitHub at all', async () => {
    const dir = pilotDir()
    runDetect(dir, ['site-1218869363.se'])
    git(dir, 'push', '-q', 'origin', 'main:fonts-selfhost')
    let asked = 0
    const openPrs = async () => (asked++, ['https://github.com/visionmediahq/site/pull/12'])
    expect((await runWire(dir, { sentry: false, dryRun: true, fonts: false, openPrs })).code).toBe(0)
    expect(asked).toBe(0)
    expect((await runWire(dir, { sentry: false, dryRun: false, fonts: false, install: () => {}, openPrs: noPrs })).code).toBe(0)
  })

  test('runFonts asks GitHub about the other four flows: consent-banner, astro-consent-update, sentry-selfhost, then site-language', async () => {
    const dir = checkout(linkTree())
    runDetect(dir, ['site-1228881255.se'])
    const asked: string[] = []
    await runFonts(dir, { dryRun: true, fetch: network(), now: DATE, openPrs: async (_r, b) => (asked.push(b), []) })
    expect(asked).toEqual(['consent-banner', 'astro-consent-update', 'sentry-selfhost', 'site-language'])
  })
})
