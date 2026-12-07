// planWire against the pilot fixtures (spec C8: expected/ is the oracle, written from C2's rules
// before the code), its idempotence, applyWire on a real git checkout (the npm install injected,
// never run), and the `wire` CLI's dry run.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { detect } from '../../../ci/rollout/detect'
import { fixtureSite, type SiteFiles } from '../../../ci/rollout/lib/site-files'
import { parseLangArgs, parseWireArgs, runDetect, runLang, runWire } from '../../../ci/rollout/run'
import type { Report, WirePlan } from '../../../ci/rollout/types'
import { diffLock } from '../../../ci/rollout/lib/lockfile'
import { applyEdits } from '../../../ci/rollout/wire/engine'
import { applyWire, BRANCH, COMMIT_MESSAGE, INSTALL_SPEC, planWire } from '../../../ci/rollout/wire/index'

const FIXTURES = join(import.meta.dirname, 'fixtures')
// Each site fixture has a before/ tree; other folders (fonts/: detect-only fixtures) are not wire fixtures.
const SITES = readdirSync(FIXTURES).filter((s) => existsSync(join(FIXTURES, s, 'before'))).sort()
const REFUSED = (site: string) => join(FIXTURES, site, 'expected', 'REFUSED.md')
const WIRED = SITES.filter((s) => !existsSync(REFUSED(s)))
const NEEDS_HUMAN = SITES.filter((s) => existsSync(REFUSED(s)))

/** Every file under `dir`, site-relative, with the fixture `.txt` suffix removed. */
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

/** `files` with some paths replaced. */
function overlay(files: SiteFiles, over: Record<string, string>): SiteFiles {
  return {
    root: files.root,
    list: (glob) => files.list(glob),
    read: (path) => over[path] ?? files.read(path),
    exists: (path) => path in over || files.exists(path),
  }
}

function planFor(site: string, tree: 'before' | 'expected', files: SiteFiles = fixtureSite(join(FIXTURES, site, tree))): { files: SiteFiles; report: Report; plan: WirePlan } {
  const report = detect(files, site, [`${site}.se`])
  return { files, report, plan: planWire(files, report) }
}

function okPlan(plan: WirePlan): Extract<WirePlan, { ok: true }> {
  if (!plan.ok) throw new Error(`refused: ${JSON.stringify(plan.refusals, null, 2)}`)
  return plan
}

/** The reasons listed in REFUSED.md, one `- ` bullet each. */
function refusedReasons(site: string): string[] {
  return readFileSync(REFUSED(site), 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2).trim())
}

/** Targets that exist only while there is an iframe or a widget to convert; the expected/ tree has none. */
const embedTarget = (t: string): boolean =>
  t.startsWith('embed') || t.startsWith('ConsentEmbed import') || t.startsWith('widget') || t.startsWith('ConsentWidget import')

describe('planWire on the pilot fixtures', () => {
  test('the fixture set: 10 wired, 3 refused', () => {
    expect(WIRED).toHaveLength(10)
    expect(NEEDS_HUMAN).toEqual(['elfsight-v4', 'site-1271984151', 'site-1277834673'])
  })

  test.each(NEEDS_HUMAN)('%s: needs-human, refused whole with exactly the REFUSED.md reasons', (site) => {
    const { plan } = planFor(site, 'before')
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.refusals.map((r) => r.reason)).toEqual(refusedReasons(site))
    expect(plan.refusals.every((r) => r.target === 'classification')).toBe(true)
  })

  test.each(WIRED)('%s: every file comes out as expected/, byte for byte, and privacy.json is the one new file', (site) => {
    const { files, plan } = planFor(site, 'before')
    const ok = okPlan(plan)
    const before = treeOf(join(FIXTURES, site, 'before'))
    const expected = treeOf(join(FIXTURES, site, 'expected'))
    for (const e of ok.edits) expect(before.has(e.file), `edit in a file that does not exist: ${e.file}`).toBe(true)
    for (const [path, text] of before) {
      const after = applyEdits(text, ok.edits.filter((e) => e.file === path))
      expect(after, path).toBe(expected.get(path))
    }
    const created = [...expected.keys()].filter((p) => !before.has(p))
    expect(ok.newFiles.map((f) => f.path)).toEqual(created)
    for (const f of ok.newFiles) expect(f.text, f.path).toBe(expected.get(f.path))
    expect(files.exists('src/data/privacy.json')).toBe(false)
  })

  test.each(WIRED)('%s idempotent: planWire on the expected/ tree has zero edits, every target skipped', (site) => {
    const first = okPlan(planFor(site, 'before').plan)
    const again = okPlan(planFor(site, 'expected').plan)
    expect(again.edits).toEqual([])
    expect(again.newFiles).toEqual([])
    const targets = [...new Set([...first.edits.map((e) => e.target), 'privacy.json'])].filter((t) => !embedTarget(t))
    expect(again.skipped).toEqual(expect.arrayContaining(targets))
  })

  test('idempotent after a hand edit (Review Focus 5): <ConsentBanner /> moved to another line of the layout', () => {
    const site = 'site-1218869363'
    const files = fixtureSite(join(FIXTURES, site, 'expected'))
    const layout = 'src/layouts/Base.astro'
    const text = files.read(layout)
    const line = /^[ \t]*<ConsentBanner \/>\r?\n/m.exec(text)
    expect(line).not.toBeNull()
    const without = text.slice(0, line!.index) + text.slice(line!.index + line![0].length)
    const body = /<body[^>]*>\r?\n/.exec(without)!
    const at = body.index + body[0].length
    const moved = `${without.slice(0, at)}    <ConsentBanner />\n${without.slice(at)}`
    expect(moved).not.toBe(text)
    const { plan } = planFor(site, 'expected', overlay(files, { [layout]: moved }))
    const ok = okPlan(plan)
    expect(ok.edits).toEqual([])
    expect(ok.newFiles).toEqual([])
    expect(ok.skipped).toEqual(expect.arrayContaining([`banner (${layout})`, `ConsentBanner import (${layout})`]))
  })

  test('a needs-human report is refused before any part is planned: only its reasons, no other refusal', () => {
    const files = fixtureSite(join(FIXTURES, 'site-1218869363', 'before'))
    const report = detect(files, 'site-1218869363', ['site-1218869363.se'])
    // A config that is not there would be a refusal of its own if wireConfig ran.
    const plan = planWire(files, { ...report, config: { ...report.config, path: 'missing.config.ts' }, classification: 'needs-human', reasons: ['tracker gtm'] })
    expect(plan).toEqual({ ok: false, refusals: [{ file: '', target: 'classification', reason: 'tracker gtm' }] })
  })

  test('the policy_url host is report.domains[0] (Ruling 3)', () => {
    const files = fixtureSite(join(FIXTURES, 'site-1245311266', 'before'))
    const report = detect(files, 'site-1245311266', ['www.example.se', 'example.se'])
    const ok = okPlan(planWire(files, report))
    expect(JSON.parse(ok.newFiles.find((f) => f.path === 'src/data/privacy.json')!.text).policy_url).toBe('https://www.example.se/gdpr')
  })
})

// ── applyWire on disk ────────────────────────────────────────────────────────────────────────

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
  for (const [path, text] of tree) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

/** Every file in a checkout (no .git, no .rollout), site-relative. */
function diskTree(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const visit = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === '.rollout') continue
      const full = join(d, e.name)
      if (e.isDirectory()) visit(full)
      else out.set(relative(dir, full).split(sep).join('/'), readFileSync(full, 'utf8'))
    }
  }
  visit(dir)
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)))
}

/** A clone of a bare origin whose main holds the fixture's before/ tree, as the rollout clones a site. */
function checkout(site: string, over: Record<string, string> = {}): string {
  const origin = temp('wire-origin-')
  git(origin, 'init', '-q', '--bare', '-b', 'main')
  const seed = temp('wire-seed-')
  git(seed, 'init', '-q', '-b', 'main')
  writeTree(seed, treeOf(join(FIXTURES, site, 'before')))
  writeTree(seed, new Map(Object.entries(over)))
  git(seed, 'add', '-A')
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@example.se', 'commit', '-q', '-m', 'site')
  git(seed, 'push', '-q', origin, 'main')
  const parent = temp('wire-clone-')
  git(parent, 'clone', '-q', origin, 'site')
  const dir = join(parent, 'site')
  git(dir, 'config', 'user.name', 't')
  git(dir, 'config', 'user.email', 't@example.se')
  return dir
}

const expectedTree = (site: string): Map<string, string> => treeOf(join(FIXTURES, site, 'expected'))

describe('applyWire', () => {
  test('constants: the branch, the install spec and the commit message (spec C2, global constraints)', () => {
    expect(BRANCH).toBe('consent-banner')
    expect(INSTALL_SPEC).toBe('github:visionmediahq/astro-consent#semver:^1.1.2')
    expect(COMMIT_MESSAGE).toBe('feat: samtyckesbanner (astro-consent)')
  })

  test('commit: false writes the edits and new files only: the checkout becomes expected/', () => {
    const dir = temp('wire-plain-')
    writeTree(dir, treeOf(join(FIXTURES, 'site-1218869363', 'before')))
    const report = detect(fixtureSite(join(FIXTURES, 'site-1218869363', 'before')), 'site-1218869363', ['site-1218869363.se'])
    let installs = 0
    applyWire(dir, planWire(fixtureSite(join(FIXTURES, 'site-1218869363', 'before')), report), { commit: false, install: () => void installs++ })
    expect(diskTree(dir)).toEqual(expectedTree('site-1218869363'))
    expect(installs).toBe(0)
  })

  test('commit: true: branch consent-banner from origin/main, edits, the install, one commit with everything', () => {
    const dir = checkout('site-1243511314')
    const main = git(dir, 'rev-parse', 'origin/main')
    const report = runDetect(dir, ['site-1243511314.se'])
    const calls: { dir: string; layout: string }[] = []
    applyWire(dir, planWire(fixtureSite(join(FIXTURES, 'site-1243511314', 'before')), report), {
      commit: true,
      install: (d) => {
        // The install runs on the edited tree, before the commit.
        calls.push({ dir: d, layout: readFileSync(join(d, 'src/layouts/Base.astro'), 'utf8') })
        writeFileSync(join(d, 'package.json'), '{"installed":true}\n')
      },
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.dir).toBe(dir)
    expect(calls[0]!.layout).toContain('<ConsentBanner />')
    expect(git(dir, 'branch', '--show-current')).toBe('consent-banner')
    expect(git(dir, 'rev-parse', 'HEAD~1')).toBe(main)
    expect(git(dir, 'log', '-1', '--format=%s%n%b')).toBe('feat: samtyckesbanner (astro-consent)')
    expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe('')
    const want = expectedTree('site-1243511314')
    want.set('package.json', '{"installed":true}\n')
    expect(diskTree(dir)).toEqual(new Map([...want].sort(([a], [b]) => a.localeCompare(b))))
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toContain('src/data/privacy.json')
  })

  test('a refused plan writes nothing and says why', () => {
    const dir = checkout('site-1277834673')
    const report = runDetect(dir, ['site-1277834673.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1277834673', 'before')), report)
    expect(() => applyWire(dir, plan, { commit: true, install: () => {} })).toThrow(/unresolved iframe src/)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
    expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe('')
  })

  test('a dirty working tree: refused before anything is switched or written', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    writeFileSync(join(dir, 'stray.txt'), 'x\n')
    expect(() => applyWire(dir, plan, { commit: true, install: () => {} })).toThrow(/not clean/)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
    expect(git(dir, 'status', '--porcelain')).toBe('?? stray.txt')
    expect(existsSync(join(dir, 'src/data/privacy.json'))).toBe(false)
  })

  test('a consent-banner branch that already exists: refused, never clobbered', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    git(dir, 'branch', 'consent-banner')
    const tip = git(dir, 'rev-parse', 'consent-banner')
    expect(() => applyWire(dir, plan, { commit: true, install: () => {} })).toThrow(/consent-banner already exists/)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
    expect(git(dir, 'rev-parse', 'consent-banner')).toBe(tip)
    expect(existsSync(join(dir, 'src/data/privacy.json'))).toBe(false)
  })

  test('finding 2: a consent-banner on origin (fetched with the clone) is refused, never pushed over', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    git(dir, 'push', '-q', 'origin', 'main:refs/heads/consent-banner')
    git(dir, 'fetch', '-q', 'origin')
    expect(git(dir, 'rev-parse', 'refs/remotes/origin/consent-banner')).toBeTruthy()
    expect(() => applyWire(dir, plan, { commit: true, install: () => {} })).toThrow(/origin already has a consent-banner branch/)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
    expect(existsSync(join(dir, 'src/data/privacy.json'))).toBe(false)
  })

  test('finding 2: a consent-banner pushed to origin after the clone (only ls-remote sees it) is refused too', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    git(dir, 'push', '-q', 'origin', 'main:refs/heads/consent-banner')
    git(dir, 'update-ref', '-d', 'refs/remotes/origin/consent-banner')
    expect(() => applyWire(dir, plan, { commit: true, install: () => {} })).toThrow(/origin already has a consent-banner branch/)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
  })

  test('pre-run: another branch ending in /consent-banner on origin does not block wiring', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    git(dir, 'push', '-q', 'origin', 'main:refs/heads/feature/consent-banner')
    applyWire(dir, plan, { commit: true, install: () => {} })
    expect(git(dir, 'branch', '--show-current')).toBe('consent-banner')
  })

  test('a checkout whose HEAD is not origin/main: refused (the plan was made on another tree)', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    writeFileSync(join(dir, 'README.md'), 'local\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', 'local')
    expect(() => applyWire(dir, plan, { commit: true, install: () => {} })).toThrow(/origin\/main/)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
  })

  test('Ruling 32: a failure after the branch switch names the recovery steps', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    const err = (() => {
      try {
        applyWire(dir, plan, {
          commit: true,
          install: () => {
            throw new Error('npm install failed: E404')
          },
        })
      } catch (e) {
        return (e as Error).message
      }
      return ''
    })()
    expect(err).toContain('npm install failed: E404')
    expect(err).toContain('git reset --hard && git clean -fd && git switch main && git branch -D consent-banner')
    expect(err).toContain('re-clone')
    // Stopped uncommitted, on the branch, as the hint says.
    expect(git(dir, 'branch', '--show-current')).toBe('consent-banner')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(dir, 'rev-parse', 'origin/main'))
  })

  test('Ruling 32: a path the plan did not name (besides package.json and the lockfile) stops the commit and is listed', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    expect(() =>
      applyWire(dir, plan, {
        commit: true,
        install: (d) => {
          writeFileSync(join(d, 'package.json'), '{"installed":true}\n')
          writeFileSync(join(d, 'package-lock.json'), '{}\n')
          mkdirSync(join(d, 'node_modules/x'), { recursive: true })
          writeFileSync(join(d, 'node_modules/x/index.js'), '\n')
          writeFileSync(join(d, 'src/pages/index.astro'), 'changed\n')
        },
      }),
    ).toThrow(/not in the plan[\s\S]*node_modules\/x\/index\.js[\s\S]*src\/pages\/index\.astro[\s\S]*git reset --hard/)
    expect(git(dir, 'branch', '--show-current')).toBe('consent-banner')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(dir, 'rev-parse', 'origin/main'))
  })

  test('Ruling 32: package.json and package-lock.json changed by the install are allowed', () => {
    const dir = checkout('site-1286040212')
    const report = runDetect(dir, ['site-1286040212.se'])
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), report)
    applyWire(dir, plan, {
      commit: true,
      install: (d) => {
        writeFileSync(join(d, 'package.json'), '{"installed":true}\n')
        writeFileSync(join(d, 'package-lock.json'), '{}\n')
      },
    })
    expect(git(dir, 'log', '-1', '--format=%s')).toBe(COMMIT_MESSAGE)
    expect(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(expect.arrayContaining(['package.json', 'package-lock.json']))
  })

  // site 1240501458 and site 1219936814 (2026-10-16): main's lockfile still had esbuild and its @esbuild/*
  // builds, marked optional, that nothing depends on since vite 8 (esbuild is only an optional peer
  // of vite). npm install prunes them, and verify step 1 rightly refuses 27 unexplained removals.
  describe('orphan lockfile entries npm prunes', () => {
    const PKG = '@visionmediahq/astro-consent'
    const pkgEntry = (version: string, extra: Record<string, unknown> = {}) => ({
      version,
      resolved: `https://registry.npmjs.org/x/-/x-${version}.tgz`,
      integrity: `sha512-${version}`,
      ...extra,
    })
    type Packages = Record<string, Record<string, unknown>>
    const npmOrder = (packages: Packages): Packages => Object.fromEntries(Object.entries(packages).sort(([a], [b]) => a.localeCompare(b, 'en')))
    // The fixture is Astro 6, whose astro entry depends on esbuild; Astro 7 does not.
    const fixturePackages = Object.fromEntries(
      Object.entries(
        (JSON.parse(readFileSync(join(FIXTURES, 'site-1286040212', 'before', 'package-lock.json.txt'), 'utf8')) as { packages: Packages }).packages,
      ).map(([k, v]) => {
        const deps = { ...((v['dependencies'] as Record<string, string> | undefined) ?? {}) }
        delete deps['esbuild']
        return [k, v['dependencies'] ? { ...v, dependencies: deps } : v]
      }),
    ) as Packages
    /** The fixture's lockfile with a root entry, esbuild and one platform build, and vite 8. */
    const mainPackages = (vite: Record<string, unknown> = {}, esbuild: Record<string, unknown> = { optional: true }): Packages => npmOrder({
      ...fixturePackages,
      '': { name: 'site', version: '0.0.1', dependencies: { astro: '^6.4.8' } },
      'node_modules/@esbuild/darwin-arm64': pkgEntry('0.28.2', { cpu: ['arm64'], license: 'MIT', optional: true, os: ['darwin'], engines: { node: '>=18' } }),
      'node_modules/esbuild': pkgEntry('0.28.2', {
        hasInstallScript: true,
        license: 'MIT',
        ...esbuild,
        bin: { esbuild: 'bin/esbuild' },
        optionalDependencies: { '@esbuild/darwin-arm64': '0.28.2' },
      }),
      'node_modules/vite': pkgEntry('8.0.3', {
        peerDependencies: { esbuild: '^0.27.0 || ^0.28.0' },
        peerDependenciesMeta: { esbuild: { optional: true } },
        ...vite,
      }),
    })
    const lockText = (packages: Packages): string =>
      `${JSON.stringify({ name: 'site', version: '0.0.1', lockfileVersion: 3, requires: true, packages }, null, 2)}\n`
    const ORPHANS = ['node_modules/@esbuild/darwin-arm64', 'node_modules/esbuild']
    const OWN = pkgEntry('1.1.2', { license: 'MIT' })

    /** `packages` after npm installs astro-consent and drops `drop`. */
    function installed(packages: Packages, drop: string[]): Packages {
      const out: Packages = {}
      for (const [k, v] of Object.entries(packages)) if (!drop.includes(k)) out[k] = v
      out[''] = { ...out['']!, dependencies: { [PKG]: INSTALL_SPEC, ...(out['']!['dependencies'] as Record<string, string>) } }
      out[`node_modules/${PKG}`] = OWN
      return npmOrder(out)
    }
    const fakeInstall = (drop: string[]) => (d: string) => {
      const lock = JSON.parse(readFileSync(join(d, 'package-lock.json'), 'utf8')) as { packages: Packages }
      writeFileSync(join(d, 'package-lock.json'), lockText(installed(lock.packages, drop)))
    }

    function wire(main: Packages, install: (d: string) => void): { notes: string[]; branch: string } {
      const dir = checkout('site-1286040212', { 'package-lock.json': lockText(main) })
      const plan = planWire(fixtureSite(join(FIXTURES, 'site-1286040212', 'before')), runDetect(dir, ['site-1286040212.se']))
      const notes = applyWire(dir, plan, { commit: true, install })
      return { notes, branch: execFileSync('git', ['show', 'HEAD:package-lock.json'], { cwd: dir, encoding: 'utf8' }) }
    }

    test('optional entries nothing in main requires are put back byte for byte, in npm order', () => {
      const main = mainPackages()
      const { notes, branch } = wire(main, fakeInstall(ORPHANS))
      expect(branch).toBe(lockText(installed(main, [])))
      const packages = (JSON.parse(branch) as { packages: Packages }).packages
      for (const k of ORPHANS) expect(JSON.stringify(packages[k])).toBe(JSON.stringify(main[k]))
      expect(diffLock(lockText(main), branch, PKG).unknown).toEqual([])
      expect(notes).toEqual(['lockfile: kept 2 entries npm pruned that main had and nothing requires (@esbuild/darwin-arm64 0.28.2, esbuild 0.28.2)'])
    })

    test('a removed entry something still depends on is not put back, nor what only it requires: verify step 1 sees both', () => {
      const main = mainPackages({ dependencies: { esbuild: '^0.28.0' } })
      const { notes, branch } = wire(main, fakeInstall(ORPHANS))
      const packages = (JSON.parse(branch) as { packages: Packages }).packages
      for (const k of ORPHANS) expect(packages[k]).toBeUndefined()
      expect(notes).toEqual([])
      expect(diffLock(lockText(main), branch, PKG).unknown).toEqual(['node_modules/@esbuild/darwin-arm64: removed 0.28.2', 'node_modules/esbuild: removed 0.28.2'])
    })

    test('a removed entry that is not optional is not put back, nor what only it requires', () => {
      const main = mainPackages({}, {})
      const { notes, branch } = wire(main, fakeInstall(ORPHANS))
      const packages = (JSON.parse(branch) as { packages: Packages }).packages
      for (const k of ORPHANS) expect(packages[k]).toBeUndefined()
      expect(notes).toEqual([])
      expect(diffLock(lockText(main), branch, PKG).unknown).toEqual(['node_modules/@esbuild/darwin-arm64: removed 0.28.2', 'node_modules/esbuild: removed 0.28.2'])
    })

    test('nothing removed: the lockfile is exactly what npm wrote', () => {
      let written = ''
      const { notes, branch } = wire(mainPackages(), (d) => {
        fakeInstall([])(d)
        // Formatting wire would change if it rewrote the file.
        written = readFileSync(join(d, 'package-lock.json'), 'utf8').replaceAll('  ', '\t')
        writeFileSync(join(d, 'package-lock.json'), written)
      })
      expect(branch).toBe(written)
      expect(notes).toEqual([])
    })
  })

  test('a new file that already exists on disk: refused before anything is written', () => {
    const dir = temp('wire-exists-')
    writeTree(dir, treeOf(join(FIXTURES, 'site-1218869363', 'before')))
    const plan = planWire(fixtureSite(join(FIXTURES, 'site-1218869363', 'before')), detect(fixtureSite(join(FIXTURES, 'site-1218869363', 'before')), 'site-1218869363', ['site-1218869363.se']))
    mkdirSync(join(dir, 'src/data'), { recursive: true })
    writeFileSync(join(dir, 'src/data/privacy.json'), '{}\n')
    const base = readFileSync(join(dir, 'src/layouts/Base.astro'), 'utf8')
    expect(() => applyWire(dir, plan, { commit: false })).toThrow(/privacy\.json already exists/)
    expect(readFileSync(join(dir, 'src/layouts/Base.astro'), 'utf8')).toBe(base)
  })
})

// ── the CLI ──────────────────────────────────────────────────────────────────────────────────

describe('run.ts wire', () => {
  test('parseWireArgs: a dir and an optional --dry-run', () => {
    expect(parseWireArgs(['site'])).toEqual({ dir: 'site', dryRun: false, fonts: true, sentry: true })
    expect(parseWireArgs(['--dry-run', 'site'])).toEqual({ dir: 'site', dryRun: true, fonts: true, sentry: true })
    expect(() => parseWireArgs([])).toThrow(/usage/)
    expect(() => parseWireArgs(['site', '--dry'])).toThrow(/--dry/)
    expect(() => parseWireArgs(['a', 'b'])).toThrow(/one site dir/)
  })

  test('--dry-run prints the summary and a unified diff, and writes nothing (spec C2)', async () => {
    const dir = checkout('site-1218869363')
    runDetect(dir, ['site-1218869363.se'])
    const rollout = readdirSync(join(dir, '.rollout'))
    const tree = diskTree(dir)
    const { code, output } = await runWire(dir, { sentry: false, dryRun: true, fonts: false })
    expect(code).toBe(0)
    expect(output).toContain('site (site-1218869363.se): consent')
    expect(output).toMatch(/edits in \d+ files/)
    expect(output).toContain('--- a/src/layouts/Base.astro')
    expect(output).toContain('+++ b/src/layouts/Base.astro')
    expect(output).toContain("+import ConsentBanner from '@visionmediahq/astro-consent/components/ConsentBanner.astro'")
    expect(output).toContain('--- /dev/null')
    expect(output).toContain('+++ b/src/data/privacy.json')
    expect(diskTree(dir)).toEqual(tree)
    expect(readdirSync(join(dir, '.rollout'))).toEqual(rollout)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
    expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe('')
  })

  test('--dry-run of a needs-human site prints the refusals and exits 3 (Ruling 32)', async () => {
    const dir = checkout('site-1271984151')
    runDetect(dir, ['site-1271984151.se'])
    const { code, output } = await runWire(dir, { sentry: false, dryRun: true, fonts: false })
    expect(code).toBe(3)
    for (const reason of refusedReasons('site-1271984151')) expect(output).toContain(reason)
    expect(output).not.toContain('+++')
  })

  test('a refused plan without --dry-run also exits 3 and leaves the checkout alone (Ruling 32)', async () => {
    const dir = checkout('site-1271984151')
    runDetect(dir, ['site-1271984151.se'])
    const { code, output } = await runWire(dir, { sentry: false, dryRun: false, fonts: false })
    expect(code).toBe(3)
    expect(output).toContain('nothing was written')
    expect(git(dir, 'branch', '--show-current')).toBe('main')
    expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe('')
  })

  test('without .rollout/report.json: an error that says to run detect first', async () => {
    const dir = checkout('site-1218869363')
    await expect(runWire(dir, { sentry: false, dryRun: true })).rejects.toThrow(/run detect first/)
  })
})

// #101: a daisyUI list without the banner's parts is no longer needs-human; planWire adds them.
describe('daisyUI include list without the banner parts (#101)', () => {
  const site = 'site-1218869363'
  const css = 'src/styles/global.css'
  const before = fixtureSite(join(FIXTURES, site, 'before'))
  const withPlugin = (plugin: string): SiteFiles => overlay(before, { [css]: before.read(css).replace('@plugin "daisyui";', plugin) })

  test('detect gives no reason, and the plan adds the parts next to the rest of the wiring', () => {
    const files = withPlugin('@plugin "daisyui" {\n  include: button, properties;\n}')
    const { report, plan } = planFor(site, 'before', files)
    expect(report.reasons).toEqual([])
    const ok = okPlan(plan)
    const out = applyEdits(files.read(css), ok.edits.filter((e) => e.file === css))
    const parts = report.services.length > 0 ? 'card, toggle, badge, link, checkbox' : 'card, toggle, badge, link'
    expect(out).toContain(`@plugin "daisyui" {\n  include: button, properties, ${parts};\n}`)
    expect(out).toContain('@source "')
  })

  test('a page of its own with .btn while button is excluded: needs-human, naming .btn', () => {
    const { report, plan } = planFor(site, 'before', withPlugin('@plugin "daisyui" { exclude: button; }'))
    expect(report.reasons).toEqual([
      'daisyui include/exclude leaves out button, which the banner uses: add them to the @plugin "daisyui" list (the site uses .btn itself, which daisyUI would restyle: scope it to the banner instead)',
    ])
    expect(plan.ok).toBe(false)
  })
})

// ── #156: a multilingual site ───────────────────────────────────────────────────────────────

const ML = 'site-1218869363'
const mlBefore = treeOf(join(FIXTURES, ML, 'before'))
const mlExpected = expectedTree(ML)
/** The pilot with English pages: the layout takes a lang prop and passes it to the footer; the footer declares it too (or not). */
function multilingual(tree: Map<string, string>, footerLang = true): Record<string, string> {
  const base = tree
    .get('src/layouts/Base.astro')!
    .replace('const { title, description, canonical, ogImage, ogType, schema } = Astro.props', "const { title, description, canonical, ogImage, ogType, schema, lang = 'sv' } = Astro.props")
    .replace('<html lang="sv">', '<html lang={lang}>')
    .replace('<Footer />', '<Footer lang={lang} />')
  const footer = tree.get('src/components/Footer.astro')!
  return {
    'src/layouts/Base.astro': base,
    'src/components/Footer.astro': footerLang ? footer.replace('const hours = getHoursState();', "const { lang = 'sv' } = Astro.props;\nconst hours = getHoursState();") : footer,
    'src/pages/en/index.astro': "---\nimport Base from '../../layouts/Base.astro';\n---\n<Base title=\"Home\" description=\"x\" canonical=\"https://site-1218869363.se/en/\" lang=\"en\">\n  <h1>Welcome</h1>\n</Base>\n",
    'src/pages/en/privacy.astro': "---\nimport Base from '../../layouts/Base.astro';\n---\n<Base title=\"Privacy\" description=\"x\" canonical=\"https://site-1218869363.se/en/privacy/\" lang=\"en\">\n  <h1>Privacy</h1>\n</Base>\n",
  }
}

describe('run.ts wire on a multilingual site (#156)', () => {
  test('the banner and PrivacyLinks get lang={lang}, privacy.json policy_urls.en, the Swedish-only map nothing', async () => {
    const dir = checkout(ML, multilingual(mlBefore))
    const report = runDetect(dir, [`${ML}.se`])
    expect(report.languages).toEqual({ codes: ['en'], astroI18n: false, policyPages: { en: '/en/privacy' } })
    const tree = diskTree(dir)
    const { code, output } = await runWire(dir, { sentry: false, dryRun: true, fonts: false })
    expect(code).toBe(0)
    expect(output).toContain('+    <ConsentBanner lang={lang} />')
    expect(output).toMatch(/\+\s*<PrivacyLinks class="text-neutral-content mt-2" lang=\{lang\} \/>/)
    expect(output).toContain('+  "policy_urls": { "en": "https://site-1218869363.se/en/privacy" }')
    expect(output).not.toMatch(/ConsentEmbed[^\n]*lang=/)
    expect(diskTree(dir)).toEqual(tree)
  })

  test('applied: the same text on disk, in the banner commit', async () => {
    const dir = checkout(ML, multilingual(mlBefore))
    runDetect(dir, [`${ML}.se`])
    const { code } = await runWire(dir, { sentry: false, dryRun: false, fonts: false, install: () => {}, openPrs: async () => [] })
    expect(code).toBe(0)
    expect(readFileSync(join(dir, 'src/layouts/Base.astro'), 'utf8')).toContain('<ConsentBanner lang={lang} />')
    expect(JSON.parse(readFileSync(join(dir, 'src/data/privacy.json'), 'utf8')).policy_urls).toEqual({ en: 'https://site-1218869363.se/en/privacy' })
    expect(git(dir, 'rev-list', '--count', 'origin/main..HEAD')).toBe('1')
  })

  test('a footer rendered on both trees without lang: wire is refused (exit 3), nothing written', async () => {
    const dir = checkout(ML, multilingual(mlBefore, false))
    runDetect(dir, [`${ML}.se`])
    const { code, output } = await runWire(dir, { sentry: false, dryRun: true, fonts: false })
    expect(code).toBe(3)
    expect(output).toContain('src/components/Footer.astro: <PrivacyLinks> is rendered on Swedish and en pages and the file has no lang variable or prop to pass (needs a human)')
    expect(output).not.toContain('+++')
  })
})

// ── run.ts lang (#156): a site whose banner is live ─────────────────────────────────────────

const PKG = '@visionmediahq/astro-consent'
const langSpec = (v: string) => `github:visionmediahq/astro-consent#semver:^${v}`
/** The pilot's package files with astro-consent at `version` (the pilot's own lockfile otherwise). */
function withPackage(version: string): Record<string, string> {
  const pkg = JSON.parse(mlBefore.get('package.json')!) as { dependencies: Record<string, string> }
  pkg.dependencies[PKG] = langSpec(version)
  const lock = JSON.parse(mlBefore.get('package-lock.json')!) as { packages: Record<string, { dependencies?: Record<string, string> } & Record<string, unknown>> }
  lock.packages[''] = { ...lock.packages[''], dependencies: { ...lock.packages['']?.dependencies, [PKG]: langSpec(version) } }
  lock.packages[`node_modules/${PKG}`] = { version, resolved: `git+ssh://git@github.com/visionmediahq/astro-consent.git#${version.replaceAll('.', '').padEnd(40, 'a')}`, license: 'MIT' }
  return { 'package.json': `${JSON.stringify(pkg, null, 2)}\n`, 'package-lock.json': `${JSON.stringify(lock, null, 2)}\n` }
}
/** A live, wired site (the pilot's expected tree, Sentry self-hosted) with English pages, on astro-consent `version`. */
function liveMultilingual(version = '1.1.2', over: Record<string, string> = {}): string {
  const base = mlExpected.get('src/layouts/Base.astro')!.replace('https://cdn.jsdelivr.net/npm/@sentry/browser@8/build/bundle.min.js', '/js/sentry-8.55.2.min.js')
  const wired = new Map([...mlBefore, ...mlExpected, ['src/layouts/Base.astro', base]])
  return checkout(ML, { ...Object.fromEntries(mlExpected), ...multilingual(wired), ...withPackage(version), ...over })
}
const installTo = (version: string) => (dir: string, spec: string) => {
  expect(spec).toBe(langSpec(version))
  for (const [p, text] of Object.entries(withPackage(version))) writeFileSync(join(dir, p), text)
}

describe('run.ts lang (#156)', { timeout: 30_000 }, () => {
  test('parseLangArgs: a dir and an optional --dry-run', () => {
    expect(parseLangArgs(['site'])).toEqual({ dir: 'site', dryRun: false })
    expect(parseLangArgs(['--dry-run', 'site'])).toEqual({ dir: 'site', dryRun: true })
    expect(() => parseLangArgs([])).toThrow(/usage: tsx ci\/rollout\/run\.ts lang <site dir> \[--dry-run\]/)
    expect(() => parseLangArgs(['a', 'b'])).toThrow(/one site dir only/)
  })

  test('--dry-run on a site without another language: exit 3 with the refusal, nothing written', async () => {
    const dir = checkout(ML, { ...Object.fromEntries(mlExpected), ...withPackage('1.1.2') })
    runDetect(dir, [`${ML}.se`])
    const { code, output } = await runLang(dir, { dryRun: true, release: '1.1.4' })
    expect(code).toBe(3)
    expect(output).toContain('lang: refused, nothing would be written')
    expect(output).toContain('no pages in English, German or Norwegian (/en, /de, /no): the banner stays Swedish everywhere, nothing to wire')
  })

  test('--dry-run on a site with English: the planned diff and the install, nothing written', async () => {
    const dir = liveMultilingual()
    runDetect(dir, [`${ML}.se`])
    const tree = diskTree(dir)
    const { code, output } = await runLang(dir, { dryRun: true, release: '1.1.4' })
    expect(code).toBe(0)
    expect(output).toContain('lang: en')
    expect(output).toContain(`install: ${PKG} 1.1.2 → ^1.1.4`)
    expect(output).toContain('+    <ConsentBanner lang={lang} />')
    expect(output).toContain('+  "policy_urls": { "en": "https://site-1218869363.se/en/privacy" }')
    expect(diskTree(dir)).toEqual(tree)
    expect(git(dir, 'branch', '--show-current')).toBe('main')
  })

  test('one commit on site-language from origin/main: the tags, privacy.json and the package files', async () => {
    const dir = liveMultilingual()
    runDetect(dir, [`${ML}.se`])
    const { code, output } = await runLang(dir, { dryRun: false, release: '1.1.4', install: installTo('1.1.4'), openPrs: async () => [] })
    expect(output).toContain('committed on site-language')
    expect(code).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('site-language')
    expect(git(dir, 'log', '-1', '--format=%s')).toBe('feat: samtyckesbannern på sajtens språk (astro-consent)')
    expect(git(dir, 'diff', '--name-only', 'origin/main...HEAD').split('\n')).toEqual([
      'package-lock.json',
      'package.json',
      'src/components/Footer.astro',
      'src/data/privacy.json',
      'src/layouts/Base.astro',
    ])
    expect(git(dir, 'status', '--porcelain', '--untracked-files=all')).toBe('')
  })

  test('main already on the release: no install, the edits alone; nothing left to do: refused', async () => {
    const dir = liveMultilingual('1.1.4')
    runDetect(dir, [`${ML}.se`])
    const install = () => {
      throw new Error('no install expected')
    }
    const { code, output } = await runLang(dir, { dryRun: false, release: '1.1.4', install, openPrs: async () => [] })
    expect(code).toBe(0)
    expect(output).toContain(`install: none (${PKG} 1.1.4 on main)`)
    expect(git(dir, 'diff', '--name-only', 'origin/main...HEAD').split('\n')).not.toContain('package.json')
    git(dir, 'switch', '-q', 'main')
    git(dir, 'merge', '-q', '--ff-only', 'site-language')
    git(dir, 'push', '-q', 'origin', 'main')
    git(dir, 'branch', '-q', '-D', 'site-language')
    runDetect(dir, [`${ML}.se`])
    const again = await runLang(dir, { dryRun: true, release: '1.1.4' })
    expect(again.code).toBe(3)
    expect(again.output).toContain('nothing to do: every tag has its language and astro-consent is on 1.1.4')
  })

  test('refused (exit 3) without the package on main, and while another flow has an open PR', async () => {
    const bare = checkout(ML, multilingual(mlBefore))
    runDetect(bare, [`${ML}.se`])
    const r = await runLang(bare, { dryRun: true, release: '1.1.4' })
    expect(r.code).toBe(3)
    expect(r.output).toContain(`${PKG} is not installed: the banner is not live (run.ts wire wires the languages with the banner)`)
    const dir = liveMultilingual()
    runDetect(dir, [`${ML}.se`])
    const open = await runLang(dir, { dryRun: false, release: '1.1.4', install: installTo('1.1.4'), openPrs: async (_r, b) => (b === 'astro-consent-update' ? ['https://github.com/visionmediahq/x/pull/3'] : []) })
    expect(open.code).toBe(3)
    expect(open.output).toContain('open astro-consent-update PR https://github.com/visionmediahq/x/pull/3')
    expect(git(dir, 'branch', '--show-current')).toBe('main')
  })
})
