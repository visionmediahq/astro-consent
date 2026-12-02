// verify step 1 on the site-language flow (#156). Every dependency is faked: no git, npm, Docker, browser or network.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { RequestResult } from '../../../ci/rollout/checks/requests'
import type { Report } from '../../../ci/rollout/types'
import { type Checks, type Exec, type VerifyDeps, verify } from '../../../ci/rollout/verify'

const PKG = '@visionmediahq/astro-consent'
const DEMO_REPORT = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/demo-report.json'), 'utf8')) as Report
const report = (): Report => {
  const { fonts: _none, ...rest } = DEMO_REPORT
  return { ...rest, astro: { major: 6, output: 'static' } }
}
const spec = (range: string) => `github:visionmediahq/astro-consent#semver:${range}`
const pkgJson = (range: string, more: Record<string, unknown> = {}) => JSON.stringify({ name: 'site', dependencies: { [PKG]: spec(range), astro: '^6.1.6' }, ...more })
const lockJson = (range: string, version: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: { '': { name: 'site', dependencies: { [PKG]: spec(range), astro: '^6.1.6' } }, [`node_modules/${PKG}`]: { version, resolved: `git+ssh://git@github.com/visionmediahq/astro-consent.git#${version.replaceAll('.', '').padEnd(40, 'a')}` }, ...extra },
  })
const SHA = 'a'.repeat(40)
const BRANCH = 'site-language'
const NPM_LS = JSON.stringify({ name: 'site', dependencies: { astro: { version: '6.1.6' } } })

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
beforeEach(() => {
  vi.stubEnv('ROLLOUT_MIN_FREE_GB', '')
  vi.stubEnv('ROLLOUT_PORT_BASE', '')
})
afterEach(() => void vi.unstubAllEnvs())

/** `<tmp>/site` on the branch: the package at 1.1.4. */
function siteDir(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'verify-lang-'))
  dirs.push(root)
  const dir = join(root, 'site')
  for (const [p, text] of Object.entries({ 'package.json': pkgJson('^1.1.4'), 'package-lock.json': lockJson('^1.1.4', '1.1.4'), ...files })) {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), text)
  }
  return dir
}

function fake(o: { mainPkg?: string; mainLock?: string; diff?: string; pages?: string[]; embedPages?: string[]; swedish?: Record<string, string[]>; empty?: string[] } = {}) {
  const calls: string[] = []
  const called: string[] = []
  const exec: Exec = async (cmd, args) => {
    const line = [cmd, ...args].join(' ')
    calls.push(line)
    if (line.startsWith('git worktree add')) {
      const target = args[args.indexOf('--detach') + 1]!
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'package-lock.json'), o.mainLock ?? lockJson('^1.1.2', '1.1.2'))
    }
    if (line === 'git rev-parse --abbrev-ref HEAD') return { code: 0, out: `${BRANCH}\n` }
    if (line === 'git rev-parse HEAD') return { code: 0, out: `${SHA}\n` }
    if (line.startsWith('git ls-remote')) return { code: 0, out: `${SHA}\trefs/heads/${BRANCH}\n` }
    if (line === 'git remote get-url origin') return { code: 0, out: 'git@github.com:visionmediahq/site.git\n' }
    if (line === 'git show origin/main:package.json') return { code: 0, out: o.mainPkg ?? pkgJson('^1.1.2') }
    if (line === 'git diff --name-only origin/main...HEAD') return { code: 0, out: o.diff ?? 'package-lock.json\npackage.json\n' }
    if (line.startsWith('npm ls')) return { code: 0, out: NPM_LS }
    return { code: 0, out: '' }
  }
  const ok = (path: string): RequestResult => ({ path, banner: true, banners: 1, blocked: [], errors: [], known: [], ok: true })
  const checks: Checks = {
    pages: async () => o.pages ?? ['/', '/karta', '/karta-efter-widget', '/finns-inte-x'],
    language: async (_base, pages) => (
      called.push(`language ${pages.map((p) => `${p.path}:${p.lang}`).join(' ')}`),
      pages.map(({ path, lang }) => ({ path, lang, found: o.swedish?.[path] ?? [], read: o.empty?.includes(path) ? { banner: false, placeholders: 0, links: false } : { banner: true, placeholders: 0, links: true } }))
    ),
    daisyuiParts: () => [],
    // The demo report's embeds (detect found them there).
    embedPages: async () => o.embedPages ?? ['/karta', '/karta-efter-widget'],
    requests: async (_base, paths, opts) => paths.map((p) => ({ ...ok(p), banner: opts.expectBanner ? opts.expectBanner(p) : true })),
    consentPaths: async (_b, paths) => (
      called.push('consentPaths'),
      paths.map((path) => ({ path, visaLoadsOnlyClicked: true, rememberAutoShows: true, nekaLoadsNothing: true, filterKept: null, filter: 'none', openHref: null, notes: [] }))
    ),
    clip: async (_b, paths) => (called.push(`clip ${paths.join(' ')}`), paths.map((path) => ({ path, width: 360, kind: 'button' as const, button: 'Neka', w: 80, boxW: 300, over: false, out: false, covered: false, cut: false, clipped: false }))),
    rootStyles: async () => ({}),
    embedBoxes: async () => [],
    contrast: async (_b, paths) => (
      called.push('contrast'),
      paths.flatMap((path) => (['banner', 'links'] as const).map((kind) => ({ path, kind, button: 'Neka', ratio: 7, ok: true, fg: { r: 0, g: 0, b: 0 }, bg: { r: 255, g: 255, b: 255 } })))
    ),
    shots: async () => (called.push('shots'), ['/tmp/x.png']),
    fonts: async () => (called.push('fonts'), []),
    close: async () => undefined,
  }
  const deps: Partial<VerifyDeps> = {
    exec,
    preview: async (_dir, port) => ({ url: `http://127.0.0.1:${port}`, stop: async () => undefined }),
    checks: async () => checks,
    freeBytes: () => 100e9,
    isUp: async () => false,
    // Its own lock dir (#87): the other verify tests run in parallel on the same default ports.
    lockDir: (() => {
      const d = mkdtempSync(join(tmpdir(), 'verify-lang-lock-'))
      dirs.push(d)
      return d
    })(),
    docker: async (_url, b, run) => (called.push(`docker ${b}`), { pass: await run('http://127.0.0.1:4397'), log: 'docker ok' }),
    toolVersion: () => ({ sha: '0123456789abcdef0123456789abcdef01234567', dirty: false }),
  }
  return { deps, calls, called }
}

const steps = (r: Awaited<ReturnType<typeof verify>>) => r.steps.map((s) => [s.step, s.name, s.skipped ? 'skipped' : s.pass ? 'pass' : 'FAIL'])
const evidence = (dir: string, file: string) => readFileSync(join(dir, `.rollout/evidence-${BRANCH}`, file), 'utf8')

describe('verify step 1 on site-language (#156)', () => {
  const LANG_DIFF = 'package-lock.json\npackage.json\nsrc/components/Footer.astro\nsrc/data/privacy.json\nsrc/layouts/Layout.astro\nsrc/pages/en/kontakt.astro\n'

  test('passes with the package files, privacy.json and .astro files changed and the package moved up; every banner step runs', async () => {
    const dir = siteDir()
    const r = await verify(dir, report(), { deps: fake({ diff: LANG_DIFF }).deps })
    expect(steps(r).slice(0, 7).every(([, , v]) => v === 'pass')).toBe(true)
    expect(steps(r).find(([, n]) => n === 'docker')).toEqual([9, 'docker', 'pass'])
    expect(evidence(dir, '1-lockfile.txt')).toMatch(
      new RegExp(
        [
          `package\\.json, main → branch: only the ${PKG} spec changed`,
          'changed files \\(6\\): only package\\.json, package-lock\\.json, src/data/privacy\\.json and \\.astro files',
          `${PKG} on main → branch: 1\\.1\\.2 → 1\\.1\\.4`,
        ].join('[\\s\\S]*'),
      ),
    )
  })

  test('passes without an install: main already on the release, the package files unchanged', async () => {
    const dir = siteDir({ 'package.json': pkgJson('^1.1.4'), 'package-lock.json': lockJson('^1.1.4', '1.1.4') })
    const r = await verify(dir, report(), { deps: fake({ diff: 'src/data/privacy.json\nsrc/layouts/Layout.astro\n', mainLock: lockJson('^1.1.4', '1.1.4'), mainPkg: pkgJson('^1.1.4') }).deps })
    expect(steps(r)[0]).toEqual([1, 'lockfile', 'pass'])
    expect(evidence(dir, '1-lockfile.txt')).toContain(`${PKG} on main → branch: 1.1.4 → 1.1.4 (not installed)`)
  })

  test('fails with another file changed, or the package moved down', async () => {
    const dir = siteDir()
    const r = await verify(dir, report(), { deps: fake({ diff: `${LANG_DIFF}src/styles/global.css\n` }).deps })
    expect(steps(r)).toEqual([[1, 'lockfile', 'FAIL']])
    expect(evidence(dir, '1-lockfile.txt')).toMatch(/NOT ONLY[\s\S]*UNKNOWN src\/styles\/global\.css/)
    const down = siteDir()
    const d = await verify(down, report(), { deps: fake({ diff: LANG_DIFF, mainLock: lockJson('^1.1.5', '1.1.5'), mainPkg: pkgJson('^1.1.5') }).deps })
    expect(steps(d)).toEqual([[1, 'lockfile', 'FAIL']])
    expect(evidence(down, '1-lockfile.txt')).toMatch(new RegExp(`${PKG} on main → branch: 1\\.1\\.5 → 1\\.1\\.4: DOWN`))
  })
})

describe('verify step 10 language (#156)', () => {
  const withLangs = (codes: string[]): Report => ({ ...report(), languages: { codes, astroI18n: false, policyPages: {} } })
  const LANG_DIFF = 'package-lock.json\npackage.json\nsrc/layouts/Layout.astro\n'
  const PAGES = ['/', '/karta', '/karta-efter-widget', '/en/', '/en/map', '/de/', '/finns-inte-x']

  test('a site without English or German pages: step 10 skipped, nothing read', async () => {
    const dir = siteDir()
    const f = fake({ diff: LANG_DIFF })
    const r = await verify(dir, report(), { deps: f.deps })
    expect(steps(r).at(-1)).toEqual([10, 'language', 'skipped'])
    expect(evidence(dir, '10-language.txt')).toContain('skipped: no English or German pages')
    expect(f.called.some((c) => c.startsWith('language'))).toBe(false)
  })

  test('the pages of each language are read; clip measures the first of each, consent-paths names the first with an embed', async () => {
    const dir = siteDir()
    const f = fake({ diff: LANG_DIFF, pages: PAGES, embedPages: ['/karta', '/karta-efter-widget', '/en/map'] })
    const r = await verify(dir, withLangs(['de', 'en']), { deps: f.deps })
    expect(steps(r).at(-1)).toEqual([10, 'language', 'pass'])
    expect(f.called).toContain('language /de/:de /en/:en /en/map:en')
    expect(f.called).toContain('clip / /karta /karta-efter-widget /en/map /de/ /en/')
    expect(evidence(dir, '4-consent-paths.txt')).toContain('first page with an embed per language: /en/map')
    expect(evidence(dir, '10-language.txt')).toContain('/en/map (en): ok')
  })

  test('Swedish text on an English page fails the step, naming it', async () => {
    const dir = siteDir()
    const f = fake({ diff: LANG_DIFF, pages: PAGES, embedPages: ['/karta', '/karta-efter-widget', '/en/map'], swedish: { '/en/map': ['Visa alltid innehåll från'] } })
    const r = await verify(dir, withLangs(['en']), { deps: f.deps })
    expect(steps(r).at(-1)).toEqual([10, 'language', 'FAIL'])
    expect(r.pass).toBe(false)
    expect(evidence(dir, '10-language.txt')).toContain('/en/map (en): SWEDISH: "Visa alltid innehåll från"')
  })

  // Review of #192: a page where none of the package's components was read proves nothing.
  test('a language page where no banner, placeholder or links were read fails: nothing was checked', async () => {
    const dir = siteDir()
    const f = fake({ diff: LANG_DIFF, pages: PAGES, embedPages: ['/karta', '/karta-efter-widget', '/en/map'], empty: ['/en/'] })
    const r = await verify(dir, withLangs(['en']), { deps: f.deps })
    expect(steps(r).at(-1)).toEqual([10, 'language', 'FAIL'])
    expect(evidence(dir, '10-language.txt')).toContain('/en/ (en): NOTHING READ: no banner, placeholder or privacy links on the page')
    expect(evidence(dir, '10-language.txt')).toContain('/en/map (en): ok')
  })

  test('languages detect found but no built page of them: FAIL, not a silent pass', async () => {
    const dir = siteDir()
    const r = await verify(dir, withLangs(['en']), { deps: fake({ diff: LANG_DIFF }).deps })
    expect(steps(r).at(-1)).toEqual([10, 'language', 'FAIL'])
    expect(evidence(dir, '10-language.txt')).toContain('detect found en pages, but none is among the built pages')
  })
})
