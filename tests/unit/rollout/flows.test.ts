import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import {
  currentFlow,
  FLOWS,
  flowOf,
  FONTS_MARKER,
  fontsCssAt,
  isFlowBranch,
  isToolFontsCss,
  openPrsFrom,
  stateName,
  statePath,
  STEPS,
} from '../../../ci/rollout/flows'
import type { Exec } from '../../../ci/rollout/lib/exec'
import { FONTS_BRANCH } from '../../../ci/rollout/wire/fonts'
import { BRANCH } from '../../../ci/rollout/wire/index'
import { SENTRY_BRANCH } from '../../../ci/rollout/wire/sentry'
import { UPDATE_BRANCH } from '../../../ci/rollout/wire/update'
import { LANG_BRANCH } from '../../../ci/rollout/wire/lang'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const rolloutDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'flows-'))
  dirs.push(d)
  mkdirSync(join(d, '.rollout'))
  return join(d, '.rollout')
}
const answer = (map: Record<string, { code: number; out: string }>): Exec => async (cmd, args) => map[[cmd, ...args].join(' ')] ?? { code: 1, out: 'unexpected' }

describe('FLOWS', () => {
  test('one flow per branch: consent-banner, fonts-selfhost, astro-consent-update, sentry-selfhost and site-language, each refusing the others', () => {
    expect(Object.keys(FLOWS)).toEqual([BRANCH, FONTS_BRANCH, UPDATE_BRANCH, SENTRY_BRANCH, LANG_BRANCH])
    expect(FLOWS['consent-banner']).toMatchObject({ branch: 'consent-banner', others: ['fonts-selfhost', 'astro-consent-update', 'sentry-selfhost', 'site-language'], title: 'Samtyckesbanner (astro-consent)' })
    expect(FLOWS['fonts-selfhost']).toMatchObject({ branch: 'fonts-selfhost', others: ['consent-banner', 'astro-consent-update', 'sentry-selfhost', 'site-language'], title: 'Google Fonts från sajten själv' })
    expect(FLOWS['astro-consent-update']).toMatchObject({ branch: 'astro-consent-update', others: ['consent-banner', 'fonts-selfhost', 'sentry-selfhost', 'site-language'], title: 'Uppdatera astro-consent' })
    expect(FLOWS['sentry-selfhost']).toMatchObject({ branch: 'sentry-selfhost', others: ['consent-banner', 'fonts-selfhost', 'astro-consent-update', 'site-language'], title: 'Felrapporteringens skript från sajten själv' })
    // #156: the language of a live banner, edited in place; it installs the release like update.
    expect(FLOWS['site-language']).toMatchObject({
      branch: 'site-language',
      others: ['consent-banner', 'fonts-selfhost', 'astro-consent-update', 'sentry-selfhost'],
      title: 'Samtyckesbannern på sajtens språk',
      selfHosting: false,
    })
    expect(FLOWS['site-language'].template).toMatch(/pr-body\.lang\.sv\.md$/)
    expect(FLOWS['sentry-selfhost'].template).toMatch(/pr-body\.sentry\.sv\.md$/)
    // The self-hosting flows install nothing and may run before the banner is live.
    expect(Object.values(FLOWS).filter((f) => f.selfHosting).map((f) => f.branch)).toEqual(['fonts-selfhost', 'sentry-selfhost'])
    for (const flow of Object.values(FLOWS)) expect(new Set([flow.branch, ...flow.others])).toEqual(new Set(Object.keys(FLOWS)))
    expect(FLOWS['consent-banner'].ownTitles).toContain('Samtyckesbanner (astro-consent 1.0)')
    expect(FLOWS['consent-banner'].template).toMatch(/pr-body\.sv\.md$/)
    expect(FLOWS['fonts-selfhost'].template).toMatch(/pr-body\.fonts\.sv\.md$/)
    expect(FLOWS['astro-consent-update'].template).toMatch(/pr-body\.update\.sv\.md$/)
  })

  test('steps: the numbering is shared; consent-banner and astro-consent-update run all but fonts (fonts when self-hosted), fonts-selfhost skips the banner-only 4 and 6', () => {
    // #156: language is step 10, after docker, so no other step's number moved.
    expect(STEPS).toEqual(['lockfile', 'build', 'requests', 'consent-paths', 'clip', 'contrast', 'screenshots', 'fonts', 'docker', 'language'])
    expect(STEPS.filter((s) => !FLOWS['consent-banner'].steps.includes(s))).toEqual(['fonts'])
    expect(STEPS.filter((s) => !FLOWS['fonts-selfhost'].steps.includes(s))).toEqual(['consent-paths', 'contrast', 'language'])
    // Sentry's bundle changes nothing visible: the banner-only steps and the fonts are skipped (fonts run when main self-hosts them).
    expect(STEPS.filter((s) => !FLOWS['sentry-selfhost'].steps.includes(s))).toEqual(['consent-paths', 'contrast', 'fonts', 'language'])
    // The banner changes with the package: every banner step, fonts when the branch self-hosts them.
    expect(FLOWS['astro-consent-update'].steps).toEqual(FLOWS['consent-banner'].steps)
    expect(FLOWS['site-language'].steps).toEqual(FLOWS['consent-banner'].steps)
    for (const flow of Object.values(FLOWS)) expect(flow.steps).toEqual(STEPS.filter((s) => flow.steps.includes(s)))
  })
})

describe('branch detection', () => {
  test('flowOf: a FLOWS branch, else an error naming the stage, both branches and the checkout', () => {
    expect(flowOf('fonts-selfhost', 'verify', '/x').branch).toBe('fonts-selfhost')
    expect(isFlowBranch('consent-banner')).toBe(true)
    expect(isFlowBranch('feature/consent-banner')).toBe(false)
    expect(flowOf('astro-consent-update', 'pr', '/x').branch).toBe('astro-consent-update')
    expect(() => flowOf('main', 'pr', '/x')).toThrow('pr runs on branch consent-banner or fonts-selfhost or astro-consent-update or sentry-selfhost or site-language; /x is on main')
    expect(flowOf('site-language', 'verify', '/x').branch).toBe('site-language')
    expect(flowOf('sentry-selfhost', 'verify', '/x').branch).toBe('sentry-selfhost')
    expect(() => flowOf('', 'merge', '/x')).toThrow(/is on \(unknown\)/)
  })

  test('currentFlow reads git rev-parse --abbrev-ref HEAD; a failing git is an unknown branch', async () => {
    expect((await currentFlow(answer({ 'git rev-parse --abbrev-ref HEAD': { code: 0, out: 'fonts-selfhost\n' } }), '/x', 'live')).branch).toBe('fonts-selfhost')
    await expect(currentFlow(answer({}), '/x', 'live')).rejects.toThrow(/live runs on branch .*is on \(unknown\)/)
  })
})

describe('state files', () => {
  test("consent-banner keeps the names the operator's scripts read (publish-evidence.sh, site-pr.sh): unchanged", () => {
    const names = ['verify.json', 'pushed.txt', 'evidence', 'shots', 'pr-body.md', 'live-baseline.txt', 'live-baseline-hosts.json', 'apps.json', 'live-baseline.json', 'live-post-merge.json']
    for (const name of names) expect(stateName(name, 'consent-banner'), name).toBe(name)
    expect(statePath('/s/.rollout', 'verify.json', 'consent-banner')).toBe('/s/.rollout/verify.json')
    expect(statePath('/s/.rollout', 'pr-body.md', 'consent-banner')).toBe('/s/.rollout/pr-body.md')
  })

  test('astro-consent-update and site-language: their own names too', () => {
    expect(stateName('verify.json', 'site-language')).toBe('verify-site-language.json')
    expect(stateName('verify.json', 'astro-consent-update')).toBe('verify-astro-consent-update.json')
    expect(stateName('shots', 'astro-consent-update')).toBe('shots-astro-consent-update')
  })

  test('fonts-selfhost: its own names, so a fonts run never overwrites or reads the banner state', () => {
    expect(stateName('verify.json', 'fonts-selfhost')).toBe('verify-fonts-selfhost.json')
    expect(stateName('pushed.txt', 'fonts-selfhost')).toBe('pushed-fonts-selfhost.txt')
    expect(stateName('live-baseline-hosts.json', 'fonts-selfhost')).toBe('live-baseline-hosts-fonts-selfhost.json')
    expect(stateName('evidence', 'fonts-selfhost')).toBe('evidence-fonts-selfhost')
    expect(statePath('/s/.rollout', 'apps.json', 'fonts-selfhost')).toBe('/s/.rollout/apps-fonts-selfhost.json')
    expect(stateName('verify.json', 'sentry-selfhost')).toBe('verify-sentry-selfhost.json')
    expect(stateName('evidence', 'sentry-selfhost')).toBe('evidence-sentry-selfhost')
  })
})


describe('the fonts commit', () => {
  test('isToolFontsCss: only a fonts.css with the header this tool writes', () => {
    expect(isToolFontsCss(`/*\n * Generated from https://fonts.googleapis.com/css2?family=X\n * on 2026-10-19 ${FONTS_MARKER}: …\n */`)).toBe(true)
    expect(isToolFontsCss('@font-face { font-family: X; src: url(/x.woff2) }')).toBe(false)
    expect(isToolFontsCss(null)).toBe(false)
  })

  test('fontsCssAt: git show <ref>:src/styles/fonts.css, null when missing or not ours', async () => {
    const ours = `/* ${FONTS_MARKER} */`
    expect(await fontsCssAt(answer({ 'git show origin/main:src/styles/fonts.css': { code: 0, out: ours } }), '/x', 'origin/main')).toBe(ours)
    expect(await fontsCssAt(answer({ 'git show HEAD:src/styles/fonts.css': { code: 0, out: '/* hand-written */' } }), '/x', 'HEAD')).toBeNull()
    expect(await fontsCssAt(answer({}), '/x', 'HEAD')).toBeNull()
  })

  test('openPrsFrom: gh pr list for the branch; a failing gh throws instead of answering none', async () => {
    const exec = answer({ 'gh pr list -R visionmediahq/k --head fonts-selfhost --state open --json url,title': { code: 0, out: '[{"url":"u","title":"t"}]' } })
    expect(await openPrsFrom(exec, '/x', 'visionmediahq/k', 'fonts-selfhost')).toEqual([{ url: 'u', title: 't' }])
    await expect(openPrsFrom(answer({}), '/x', 'visionmediahq/k', 'consent-banner')).rejects.toThrow(/whether a consent-banner PR is open is unknown/)
  })
})
