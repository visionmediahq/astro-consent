// The rollout CLI. Each stage writes its JSON to <site dir>/.rollout/, which is excluded from git
// through .git/info/exclude, so stages can be rerun one at a time.
//
//   tsx ci/rollout/run.ts detect <site dir> --domain <d> [--domain <d2>]
//   tsx ci/rollout/run.ts wire   <site dir> [--dry-run] [--no-fonts] [--no-sentry]
//   tsx ci/rollout/run.ts fonts  <site dir> [--dry-run]       Google Fonts alone, branch fonts-selfhost
//   tsx ci/rollout/run.ts fonts-files <site dir> --url <css2 url> [--entry <css>] [--dry-run]   files only, no git
//   tsx ci/rollout/run.ts update <site dir>              the lockfile on the latest release, branch astro-consent-update
//   tsx ci/rollout/run.ts sentry <site dir> [--dry-run]       Sentry's bundle alone, branch sentry-selfhost
//   tsx ci/rollout/run.ts lang   <site dir> [--dry-run]       the banner in the site's other languages, branch site-language
//   tsx ci/rollout/run.ts verify <site dir>
//   tsx ci/rollout/run.ts verify --demo <dist dir>   CI/self-test: a built demo, no git/npm/Docker
//   tsx ci/rollout/run.ts pr     <site dir> --shots-dir <path> --shots-base <url> [--issue <url>]...
//   tsx ci/rollout/run.ts live   <site dir> baseline | post-merge [--sha <merge commit>]
//   tsx ci/rollout/run.ts merge  <site dir> <pr number>
//
// Exit codes: 0 ok, 1 error/failed check/STOP, 2 usage, 3 wire plan refused (see USAGE).
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { isEntryScript } from './lib/is-entry'
import { createTwoFilesPatch, FILE_HEADERS_ONLY } from 'diff'
import { detect } from './detect/index'
import { detectSentry } from './detect/sentry'
import { diskSite } from './lib/site-files'
import { exec } from './lib/exec'
import { DockerDown } from './docker'
import { PortsBusy } from './lib/ports'
import { toolLine, type ToolVersion, toolVersion } from './lib/tool-version'
import { FLOWS, type FlowBranch, isFlowBranch, openPrsFrom, statePath } from './flows'
import { diffLock, diffPackageJson } from './lib/lockfile'
import { classificationLine, languagesOfReport, normaliseReport } from './lib/report'
import { SITE_LANGS, siteLangsOf } from './detect/structure'
import type { Edit, Report } from './types'
import { formatLive, live } from './live'
import { merge } from './merge'
import { openPr, originRepo } from './pr'
import { main as mainFontsFiles } from './fonts-files'
import { commitFonts, FONTS_BRANCH, type FontFetch, type FontsFile, fontsFiles, fontsTargetsTaken, planFonts } from './wire/fonts'
import { commitSentry, planSentry, SENTRY_BRANCH, type SentryFile, sentryFiles } from './wire/sentry'
import { applyWire, BRANCH, changedPaths, commitAllowed, keepOrphans, planFiles, planWire, refusalLines, startBranch, writeFiles } from './wire/index'
import { applyEdits } from './wire/engine'
import { compareVersions, consentVersionAt, installedOf, npmUpdate, reaskLine, RELEASE, UPDATE_BRANCH, updateCommitMessage, updateSpec } from './wire/update'
import { LANG_BRANCH, LANG_COMMIT_MESSAGE, overlaySite, planLang, withLang } from './wire/lang'
import { hasPackage, PKG, verify, verifyOutput } from './verify'

const DETECT_USAGE = 'usage: tsx ci/rollout/run.ts detect <site dir> --domain <domain> [--domain <domain>]'
const WIRE_USAGE = 'usage: tsx ci/rollout/run.ts wire <site dir> [--dry-run] [--no-fonts] [--no-sentry]'
const FONTS_USAGE = 'usage: tsx ci/rollout/run.ts fonts <site dir> [--dry-run]'
const FONTS_FILES_USAGE = 'usage: tsx ci/rollout/run.ts fonts-files <site dir> --url <css2 url> [--entry <css file>] [--dry-run]'
const UPDATE_USAGE = 'usage: tsx ci/rollout/run.ts update <site dir>'
const SENTRY_USAGE = 'usage: tsx ci/rollout/run.ts sentry <site dir> [--dry-run]'
const LANG_USAGE = 'usage: tsx ci/rollout/run.ts lang <site dir> [--dry-run]'
const VERIFY_USAGE = 'usage: tsx ci/rollout/run.ts verify <site dir> | verify --demo <dist dir>'
const PR_USAGE =
  'usage: tsx ci/rollout/run.ts pr <site dir> --shots-dir <path in site-factory> --shots-base <github url of that folder> [--issue <url>]... [--domain <d>]'
const LIVE_USAGE = 'usage: tsx ci/rollout/run.ts live <site dir> baseline | post-merge [--sha <merge commit>]'
const MERGE_USAGE = 'usage: tsx ci/rollout/run.ts merge <site dir> <pr number>'
export const USAGE = [
  DETECT_USAGE,
  WIRE_USAGE,
  FONTS_USAGE,
  FONTS_FILES_USAGE,
  UPDATE_USAGE,
  SENTRY_USAGE,
  LANG_USAGE,
  VERIFY_USAGE,
  PR_USAGE,
  LIVE_USAGE,
  MERGE_USAGE,
  '',
  'Every stage reads and writes <site dir>/.rollout/ (kept out of git through .git/info/exclude);',
  'verify --demo writes to a temp folder instead.',
  '',
  'exit codes:',
  '  0  ok (live baseline: also the expected RED)',
  '  1  error, a failed verify step, or a live/merge STOP',
  '  2  usage: bad command or arguments',
  '  3  wire, fonts, fonts-files, update, sentry, lang: the plan was refused (dry run or not); nothing was written',
  '  4  verify: its ports are taken (another verify, or a server a killed run left) or Docker is not running; nothing was run, rerun later',
].join('\n')
/** Exit code of a refused wire plan (Ruling 32). */
export const EXIT_REFUSED = 3
/** Exit code of a verify that found its ports taken (#87): the machine, not the site. */
export const EXIT_PORTS_BUSY = 4
const DEMO_REPORT = join(import.meta.dirname, '../../tests/unit/rollout/fixtures/demo-report.json')

export function parseDetectArgs(args: string[]): { dir: string; domains: string[] } {
  let dir: string | null = null
  const domains: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    let value: string | undefined
    if (arg === '--domain') value = args[++i]
    else if (arg.startsWith('--domain=')) value = arg.slice('--domain='.length)
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}\n${DETECT_USAGE}`)
    else if (dir === null) {
      dir = arg
      continue
    } else throw new Error(`one site dir only\n${DETECT_USAGE}`)
    if (!value) throw new Error(`--domain needs a value\n${DETECT_USAGE}`)
    if (!/^[a-z0-9.-]+$/i.test(value)) throw new Error(`--domain takes a bare host, not ${value}`)
    domains.push(value.toLowerCase())
  }
  if (dir === null) throw new Error(DETECT_USAGE)
  if (domains.length === 0) throw new Error(`at least one --domain is required\n${DETECT_USAGE}`)
  return { dir, domains }
}

/** The checkout's own info/exclude. Refuses a dir that is not the top of a git checkout. */
function excludeFile(dir: string): string {
  let top: string
  let path: string
  try {
    top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    path = execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    throw new Error(`${dir} is not a git checkout`)
  }
  if (realpathSync(top) !== realpathSync(dir)) throw new Error(`${dir} is not the top of its git checkout (${top})`)
  return isAbsolute(path) ? path : join(dir, path)
}

function excludeRollout(dir: string): void {
  const file = excludeFile(dir)
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  if (text.split(/\r?\n/).includes('.rollout/')) return
  mkdirSync(join(file, '..'), { recursive: true })
  appendFileSync(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}.rollout/\n`)
}

/** Detects the site in `dir`, writes `.rollout/report.json` (with the tool commit) and keeps `.rollout/` out of git. */
export function runDetect(dir: string, domains: string[], opts: { toolVersion?: () => ToolVersion } = {}): Report {
  const root = resolve(dir)
  excludeRollout(root)
  const report: Report = { ...detect(diskSite(root), basename(root), domains), tool: (opts.toolVersion ?? toolVersion)() }
  mkdirSync(join(root, '.rollout'), { recursive: true })
  writeFileSync(join(root, '.rollout/report.json'), `${JSON.stringify(report, null, 2)}\n`)
  return report
}

export function summary(report: Report): string {
  const lines = [
    `${report.site} (${report.domains.join(', ')}): ${classificationLine(report)}`,
    `  astro ${report.astro.major} ${report.astro.output}, config ${report.config.path}`,
    `  iframes ${report.iframes.length}, footers ${report.footers.length}, policy page ${report.policyPage ?? 'none'}`,
  ]
  const langs = languagesOfReport(report)
  if (langs.codes.length) {
    const own = siteLangsOf(langs.codes).map((l) => `${l} ${langs.policyPages[l] ?? 'none'}`)
    lines.push(`  languages: ${langs.codes.join(', ')}${langs.astroI18n ? ' (Astro i18n)' : ''}${own.length ? `; policy page ${own.join(', ')}` : ''}`)
  }
  if (report.trackers.length) lines.push(`  trackers: ${report.trackers.join(', ')}`)
  if (report.banners.length) lines.push(`  banners: ${report.banners.join(', ')}`)
  for (const reason of report.reasons) lines.push(`  - ${reason}`)
  if (report.fonts) {
    lines.push(`  google fonts: ${report.fonts.status}${report.fonts.url ? ` ${report.fonts.url}` : ''}`)
    for (const reason of report.fonts.reasons) lines.push(`    - ${reason}`)
  }
  if (report.sentry) {
    const s = report.sentry
    const where = s.loaders.map((l) => `${l.url} (${l.file}:${l.line})`)
    lines.push(`  sentry bundle: ${s.status}${where.length ? ` ${where.join(', ')}` : ''}${s.selfHosted.length ? ` local ${s.selfHosted.join(', ')}` : ''}`)
  }
  return lines.join('\n')
}

/**
 * Fonts (site-factory#220) and Sentry's bundle (#93) are self-hosted by default; `--no-fonts` and
 * `--no-sentry` leave them out.
 */
export function parseWireArgs(args: string[]): { dir: string; dryRun: boolean; fonts: boolean; sentry: boolean } {
  let dir: string | null = null
  let dryRun = false
  let fonts = true
  let sentry = true
  for (const arg of args) {
    if (arg === '--dry-run') dryRun = true
    else if (arg === '--no-fonts') fonts = false
    else if (arg === '--no-sentry') sentry = false
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}${arg === '--fonts' ? ' (fonts are self-hosted by default now; --no-fonts skips them)' : ''}\n${WIRE_USAGE}`)
    else if (dir === null) dir = arg
    else throw new Error(`one site dir only\n${WIRE_USAGE}`)
  }
  if (dir === null) throw new Error(WIRE_USAGE)
  return { dir, dryRun, fonts, sentry }
}

export function parseFontsArgs(args: string[]): { dir: string; dryRun: boolean } {
  let dir: string | null = null
  let dryRun = false
  for (const arg of args) {
    if (arg === '--dry-run') dryRun = true
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}\n${FONTS_USAGE}`)
    else if (dir === null) dir = arg
    else throw new Error(`one site dir only\n${FONTS_USAGE}`)
  }
  if (dir === null) throw new Error(FONTS_USAGE)
  return { dir, dryRun }
}

/** Unified diffs of text files; a line for each other file (woff2, licences). */
function diffOf(files: { path: string; before: string | null; after: string | Uint8Array }[], showNew: (path: string) => boolean = () => true): string {
  return files
    .filter((f) => typeof f.after === 'string' && (f.before !== null || showNew(f.path)))
    .map((f) =>
      createTwoFilesPatch(f.before === null ? '/dev/null' : `a/${f.path}`, `b/${f.path}`, f.before ?? '', f.after as string, undefined, undefined, {
        context: 3,
        headerOptions: FILE_HEADERS_ONLY,
      }),
    )
    .join('')
}

const fileLines = (files: FontsFile[]): string[] =>
  files.map((f) => (f.before === null ? `  new  ${f.path}${typeof f.after === 'string' && f.path.endsWith('.css') ? '' : ` (${typeof f.after === 'string' ? Buffer.byteLength(f.after) : f.after.length} bytes)`}` : `  edit ${f.path}`))

export interface WireRunOptions {
  dryRun: boolean
  /** Self-host the Google Fonts too, as a second commit (default true; false: --no-fonts). */
  fonts?: boolean
  /** The network for the fonts; real fetch unless a test injects recordings. */
  fetch?: FontFetch
  now?: Date
  /** Self-host Sentry's bundle too, as the last commit (default true; false: --no-sentry). */
  sentry?: boolean
  /** The pinned bundle, hash-checked; fetched from Sentry's CDN unless a test injects its own. */
  sentryBundle?: () => Promise<Uint8Array>
  /** The npm install of the package; real unless a test injects its own. */
  install?: (dir: string) => void
  /** Open PRs from a branch on the site's GitHub repo; gh unless a test injects its own. */
  openPrs?: OpenPrs
}

/** Open PRs (their URLs) from `branch` on the site's GitHub repo. */
export type OpenPrs = (root: string, branch: FlowBranch) => Promise<string[]>

function readReport(root: string): Report {
  const path = join(root, '.rollout/report.json')
  if (!existsSync(path)) throw new Error(`${path} not found: run detect first`)
  return normaliseReport(JSON.parse(readFileSync(path, 'utf8')))
}

/**
 * Plans the wiring of the site in `dir` from its `.rollout/report.json`. A dry run returns the
 * report summary, the plan summary, the unified diff and any refusals, and writes nothing at all
 * (spec C2). Otherwise the plan is applied and committed on branch consent-banner. Exit code 3
 * when the plan is refused, dry run or not (Ruling 32), and (not a dry run) while origin has a
 * fonts-selfhost branch main does not contain or an open fonts-selfhost PR: the two would conflict.
 *
 * When `report.fonts.status` is `wire` (and not `fonts: false`, --no-fonts), the site's Google
 * Fonts are self-hosted too, planned in full (network included) before anything is written, and
 * committed as a second commit on consent-banner. A refused fonts plan refuses the whole wire.
 *
 * Likewise Sentry's bundle (#93) when `report.sentry.status` is `wire` (and not `sentry: false`,
 * --no-sentry): fetched and hash-checked before anything is written, committed last. A report
 * stored before Sentry detection is refused unless --no-sentry.
 */
export async function runWire(dir: string, opts: WireRunOptions): Promise<{ code: number; output: string }> {
  const root = resolve(dir)
  const report = readReport(root)
  const site = diskSite(root)
  let plan = planWire(site, report)
  const lines = [summary(report)]
  const nothing = `nothing ${opts.dryRun ? 'would be' : 'was'} written`
  if (!plan.ok) {
    lines.push(`wire: refused, ${nothing}`, ...refusalLines(plan).map((l) => `  ${l}`))
    return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
  }
  if (!opts.dryRun) {
    const conflicts = await othersConflicts(root, BRANCH, 'wire', opts.openPrs ?? openPrsOn)
    if (conflicts.length) {
      lines.push(`wire: refused, ${nothing}`, ...conflicts.map((l) => `  ${l}`))
      return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
    }
  }
  const read = (path: string) => site.read(path)
  // #156: on a multilingual site the new tags get the page's language, and privacy.json the
  // policy pages per language. A site where that cannot be told is a human's (exit 3).
  const lang = planLang(overlaySite(site, new Map(planFiles(read, plan).map((f) => [f.path, f.after]))), report)
  if (!lang.ok) {
    lines.push(`wire: languages refused, ${nothing}`, ...lang.reasons.map((l) => `  ${l}`))
    return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
  }
  plan = withLang(read, plan, lang.edits)
  lines.push(...lang.notes.map((n) => `languages: ${n}`))
  const files = planFiles(read, plan)
  let fonts: FontsFile[] | null = null
  let fontNotes: string[] = []
  let fontEdits: Edit[] = []
  if (opts.fonts !== false && report.fonts?.status === 'wire') {
    const refusedFonts = (reasons: string[]) => {
      lines.push(`wire: google fonts refused, ${nothing} (wire --no-fonts wires the banner alone)`, ...reasons.map((l) => `  ${l}`))
      return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
    }
    const taken = fontsTargetsTaken(root)
    if (taken) return refusedFonts([taken])
    const fp = await planFonts(site, report, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.now ? { now: opts.now } : {}) })
    if (!fp.ok) return refusedFonts(refusalLines(fp))
    try {
      fonts = fontsFiles(read, fp, plan.edits)
    } catch (e) {
      return refusedFonts([(e as Error).message])
    }
    fontNotes = fp.notes
    fontEdits = fp.edits
  }
  let sentry: SentryFile[] | null = null
  let sentryNotes: string[] = []
  if (opts.sentry !== false && report.sentry?.status !== 'none' && report.sentry?.status !== 'self-hosted') {
    const refusedSentry = (reasons: string[]) => {
      lines.push(`wire: sentry bundle refused, ${nothing} (wire --no-sentry wires without it)`, ...reasons.map((l) => `  ${l}`))
      return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
    }
    const sp = await planSentry(site, report, opts.sentryBundle ? { bundle: opts.sentryBundle } : {})
    if (!sp.ok) return refusedSentry(refusalLines(sp))
    try {
      // Applied on top of the banner's and the fonts' edits in the same files.
      sentry = sentryFiles(read, sp, [...plan.edits, ...fontEdits])
    } catch (e) {
      return refusedSentry([(e as Error).message])
    }
    sentryNotes = sp.notes
  }
  lines.push(
    `wire: ${plan.edits.length} edits in ${new Set(plan.edits.map((e) => e.file)).size} files, ${plan.newFiles.length} new files, ${plan.skipped.length} skipped`,
    ...files.map((f) => `  ${f.before === null ? 'new ' : 'edit'} ${f.path}`),
    ...plan.skipped.map((t) => `  skip ${t}`),
  )
  if (fonts) lines.push(...fontNotes, ...fileLines(fonts))
  if (sentry) lines.push(...sentryNotes, ...fileLines(sentry))
  if (opts.dryRun) {
    const diff = diffOf(files)
    const fontsDiff = fonts ? diffOf(fonts, (p) => p.endsWith('.css')) : ''
    const sentryDiff = sentry ? diffOf(sentry) : ''
    return { code: 0, output: `${lines.join('\n')}\n\n${diff}${fontsDiff}${sentryDiff}` }
  }
  lines.push(...applyWire(root, plan, { commit: true, ...(opts.install ? { install: opts.install } : {}) }))
  if (fonts) commitFonts(root, fonts, { onto: BRANCH })
  if (sentry) commitSentry(root, sentry, { onto: BRANCH })
  const commits = 1 + (fonts ? 1 : 0) + (sentry ? 1 : 0)
  lines.push(`committed on ${BRANCH}${commits > 1 ? ` (${commits} commits)` : ''}`)
  return { code: 0, output: `${lines.join('\n')}\n` }
}

/** Open PRs from `branch` on the site's GitHub repo (gh); a non-GitHub origin is an error. */
export async function openPrsOn(root: string, branch: FlowBranch): Promise<string[]> {
  const repo = originRepo(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).trim())
  return (await openPrsFrom(exec, root, repo, branch)).map((p) => p.url)
}

/**
 * Why a flow would conflict with the other flow's `branch` (flows.ts): a `branch` on origin that
 * origin/main does not contain, or an open PR from it. A local branch left behind by a squash merge
 * is not one (merge deletes the branch on GitHub). `stage` names the command to rerun.
 */
async function flowConflicts(root: string, branch: FlowBranch, stage: string, openPrs: OpenPrs): Promise<string[]> {
  const out: string[] = []
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const unknown = (what: string, e: unknown) =>
    new Error(`${what} failed, so whether origin has a ${branch} branch is unknown; nothing written\n${(e as Error).message}`)
  let listed: string
  try {
    listed = git('ls-remote', '--heads', 'origin', `refs/heads/${branch}`)
  } catch (e) {
    throw unknown(`git ls-remote --heads origin refs/heads/${branch}`, e)
  }
  const sha = listed.split('\n').map((l) => l.trim().split(/\s+/)).find(([, ref]) => ref === `refs/heads/${branch}`)?.[0]
  const what =
    branch === BRANCH ? 'the banner' : branch === FONTS_BRANCH ? 'the fonts' : branch === SENTRY_BRANCH ? 'the Sentry bundle' : branch === LANG_BRANCH ? 'the languages' : 'the update'
  if (sha) {
    // Both tips as GitHub has them now: main may have moved since the clone's last fetch.
    try {
      git('fetch', '-q', 'origin', `+refs/heads/main:refs/remotes/origin/main`, `refs/heads/${branch}`)
    } catch (e) {
      throw unknown(`git fetch origin main ${branch}`, e)
    }
    let merged: boolean
    try {
      git('merge-base', '--is-ancestor', sha, 'origin/main')
      merged = true
    } catch {
      merged = false
    }
    if (!merged) {
      out.push(
        `origin has a ${branch} branch (${sha.slice(0, 7)}) that is not in origin/main: if it was already merged (squash), delete it on GitHub; otherwise merge or close ${what} first. Then detect and ${stage} again`,
      )
    }
  }
  for (const url of await openPrs(root, branch)) out.push(`open ${branch} PR ${url}: merge or close it first, then detect and ${stage} again`)
  return out
}

/** flowConflicts for every flow `branch` conflicts with (flows.ts `others`), in that order. */
async function othersConflicts(root: string, branch: FlowBranch, stage: string, openPrs: OpenPrs): Promise<string[]> {
  const out: string[] = []
  for (const other of FLOWS[branch].others) out.push(...(await flowConflicts(root, other, stage, openPrs)))
  return out
}

/**
 * Why a flow other than wire and sentry must wait (review of #127): main (the checkout, which those
 * flows branch from) still loads Sentry's bundle from a CDN. live post-merge counts that request
 * before consent and would stop the flow's merge, so run.ts sentry goes first. Empty when it does not.
 */
export function sentryStillOnCdn(root: string): string[] {
  const info = detectSentry(diskSite(root))
  if (info.status === 'wire') {
    const where = [...info.loaders.map((l) => `${l.url}, ${l.file}:${l.line}`), ...info.hints.map((h) => `${h.rel} ${h.host}, ${h.file}:${h.line}`)]
    return [`main still loads Sentry's bundle from a CDN (${where.join('; ')}): run.ts sentry first (live post-merge would stop on the request before consent)`]
  }
  if (info.status === 'needs-human') return [`main names a Sentry CDN in a way run.ts sentry cannot rewrite; fix it by hand first: ${info.reasons.join('; ')}`]
  return []
}

/**
 * fonts <site dir>: self-hosts the Google Fonts of a site whose banner is already live, on a new
 * branch fonts-selfhost from origin/main with one commit. A dry run prints the diff and writes
 * nothing. Exit code 3 when the plan is refused, or while origin has a consent-banner branch main
 * does not contain or an open consent-banner PR.
 */
export async function runFonts(
  dir: string,
  opts: { dryRun: boolean; fetch?: FontFetch; now?: Date; openPrs?: OpenPrs },
): Promise<{ code: number; output: string }> {
  const root = resolve(dir)
  const report = readReport(root)
  const site = diskSite(root)
  const lines = [summary(report)]
  const refused = (reasons: string[]) => {
    lines.push(`fonts: refused, nothing ${opts.dryRun ? 'would be' : 'was'} written`, ...reasons.map((l) => `  ${l}`))
    return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
  }
  const conflicts = await othersConflicts(root, FONTS_BRANCH, 'fonts', opts.openPrs ?? openPrsOn)
  if (conflicts.length) return refused(conflicts)
  const sentry = sentryStillOnCdn(root)
  if (sentry.length) return refused(sentry)
  const fp = await planFonts(site, report, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.now ? { now: opts.now } : {}) })
  if (!fp.ok) return refused(refusalLines(fp))
  const files = fontsFiles((path) => site.read(path), fp)
  lines.push(...fp.notes, ...fileLines(files))
  if (opts.dryRun) return { code: 0, output: `${lines.join('\n')}\n\n${diffOf(files, (p) => p.endsWith('.css'))}` }
  commitFonts(root, files, { branch: FONTS_BRANCH })
  lines.push(`committed on ${FONTS_BRANCH}`)
  return { code: 0, output: `${lines.join('\n')}\n` }
}

export function parseSentryArgs(args: string[]): { dir: string; dryRun: boolean } {
  let dir: string | null = null
  let dryRun = false
  for (const arg of args) {
    if (arg === '--dry-run') dryRun = true
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}\n${SENTRY_USAGE}`)
    else if (dir === null) dir = arg
    else throw new Error(`one site dir only\n${SENTRY_USAGE}`)
  }
  if (dir === null) throw new Error(SENTRY_USAGE)
  return { dir, dryRun }
}

/**
 * sentry <site dir>: self-hosts Sentry's bundle on a site whose banner is already live (#93), on a
 * new branch sentry-selfhost from origin/main with one commit (startBranch's checks). A dry run
 * prints the diff and writes nothing. Exit code 3 when the plan is refused, or while another flow
 * has an open PR or a branch on origin that main does not contain.
 */
export async function runSentry(
  dir: string,
  opts: { dryRun: boolean; bundle?: () => Promise<Uint8Array>; openPrs?: OpenPrs },
): Promise<{ code: number; output: string }> {
  const root = resolve(dir)
  const report = readReport(root)
  const site = diskSite(root)
  const lines = [summary(report)]
  const refused = (reasons: string[]) => {
    lines.push(`sentry: refused, nothing ${opts.dryRun ? 'would be' : 'was'} written`, ...reasons.map((l) => `  ${l}`))
    return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
  }
  const conflicts = await othersConflicts(root, SENTRY_BRANCH, 'sentry', opts.openPrs ?? openPrsOn)
  if (conflicts.length) return refused(conflicts)
  const sp = await planSentry(site, report, opts.bundle ? { bundle: opts.bundle } : {})
  if (!sp.ok) return refused(refusalLines(sp))
  const files = sentryFiles((path) => site.read(path), sp)
  lines.push(...sp.notes, ...fileLines(files))
  if (opts.dryRun) return { code: 0, output: `${lines.join('\n')}\n\n${diffOf(files)}` }
  commitSentry(root, files, { branch: SENTRY_BRANCH })
  lines.push(`committed on ${SENTRY_BRANCH}`)
  return { code: 0, output: `${lines.join('\n')}\n` }
}

export function parseUpdateArgs(args: string[]): { dir: string } {
  let dir: string | null = null
  for (const arg of args) {
    if (arg.startsWith('-')) throw new Error(`unknown option ${arg}\n${UPDATE_USAGE}`)
    else if (dir === null) dir = arg
    else throw new Error(`one site dir only\n${UPDATE_USAGE}`)
  }
  if (dir === null) throw new Error(UPDATE_USAGE)
  return { dir }
}

export interface UpdateRunOptions {
  /** npm install of the spec into the lockfile; npmUpdate unless a test injects its own. */
  install?: (dir: string, spec: string) => void
  openPrs?: OpenPrs
  /** The release to update to; this checkout's package.json version unless a test says. */
  release?: string
  /** CONSENT_VERSION at an astro-consent commit; this checkout's git unless a test injects it. */
  consentVersionAt?: (sha: string) => number | null
}

/**
 * update <site dir>: moves the lockfile of a site whose banner is live to the latest release, on a
 * new branch astro-consent-update from origin/main, one commit (package.json and package-lock.json).
 * Exit code 3, nothing written, while another flow has an open PR or an unmerged branch on origin,
 * when main has no astro-consent or already has the release, or when the install changed anything
 * beyond the package's own lockfile entry and the root's dependency on it (or did not move it up):
 * then the branch is deleted again and the checkout is back where it was. Any other failure after
 * branching is rolled back the same way and thrown.
 */
export async function runUpdate(dir: string, opts: UpdateRunOptions = {}): Promise<{ code: number; output: string }> {
  const root = resolve(dir)
  const release = opts.release ?? RELEASE
  const versionAt = opts.consentVersionAt ?? consentVersionAt
  const lines: string[] = []
  const refused = (reasons: string[]) => {
    lines.push('update: refused, nothing was written', ...reasons.map((l) => `  ${l}`))
    return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  const conflicts = await othersConflicts(root, UPDATE_BRANCH, 'update', opts.openPrs ?? openPrsOn)
  if (conflicts.length) return refused(conflicts)
  const sentry = sentryStillOnCdn(root)
  if (sentry.length) return refused(sentry)

  const mainPkg = git('show', 'origin/main:package.json')
  const mainLock = git('show', 'origin/main:package-lock.json')
  const from = installedOf(mainLock)
  if (!from || typeof (JSON.parse(mainPkg) as { dependencies?: Record<string, unknown> }).dependencies?.[PKG] !== 'string') {
    return refused([`${PKG} is not installed on origin/main: the banner is not live there (run.ts wire)`])
  }
  if (compareVersions(from.version, release) >= 0) return refused([`origin/main already has astro-consent ${from.version} (the release is ${release}): nothing to update`])

  const rollBack = branchWithRollback(root, UPDATE_BRANCH)
  const spec = updateSpec(release)
  try {
    ;(opts.install ?? npmUpdate)(root, spec)
    const notes = keepOrphans(root)
    const branchPkg = readFileSync(join(root, 'package.json'), 'utf8')
    const branchLock = readFileSync(join(root, 'package-lock.json'), 'utf8')
    const { allowed, unknown } = diffLock(mainLock, branchLock, PKG, JSON.parse(branchPkg) as Record<string, unknown>)
    const pkgChanges = diffPackageJson(mainPkg, branchPkg, PKG)
    const to = installedOf(branchLock)
    const found = [
      ...unknown.map((l) => `UNKNOWN ${l}`),
      ...pkgChanges.map((l) => `UNKNOWN package.json ${l}`),
      ...(to && compareVersions(to.version, from.version) > 0 ? [] : [`the install left astro-consent at ${to?.version ?? '(none)'} (main ${from.version}): not an update`]),
    ]
    if (found.length) {
      const how = rollBack()
      return refused([...found, ...allowed.map((l) => `allowed ${l}`), how])
    }
    commitAllowed(root, new Set(['package.json', 'package-lock.json']), updateCommitMessage(from.version, to!.version))
    lines.push(
      `update: astro-consent ${from.version} → ${to!.version} (${spec})`,
      ...notes,
      ...allowed.map((l) => `  allowed ${l}`),
      `  ${reaskLine(mainLock, branchLock, versionAt)}`,
      `committed on ${UPDATE_BRANCH}`,
    )
    return { code: 0, output: `${lines.join('\n')}\n` }
  } catch (e) {
    let how: string
    try {
      how = rollBack()
    } catch (again) {
      how = `the rollback failed too (${(again as Error).message}): git reset --hard && git clean -fd && git switch main && git branch -D ${UPDATE_BRANCH}, or re-clone`
    }
    throw new Error(`${(e as Error).message}\n${how}`)
  }
}

/**
 * Switches the checkout to a new `branch` from origin/main (startBranch's checks) and returns how to
 * get back: the branch's changes dropped, the branch deleted, the checkout where it was.
 */
function branchWithRollback(root: string, branch: string): () => string {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const back = git('branch', '--show-current').trim()
  const head = git('rev-parse', 'HEAD').trim()
  startBranch(root, branch)
  return () => {
    git('reset', '-q', '--hard')
    for (const p of changedPaths(root)) rmSync(join(root, p), { recursive: true, force: true })
    git('switch', '-q', ...(back ? [back] : ['--detach', head]))
    git('branch', '-q', '-D', branch)
    return `rolled back: ${branch} deleted, the checkout is on ${back || head.slice(0, 7)} again`
  }
}

export function parseLangArgs(args: string[]): { dir: string; dryRun: boolean } {
  let dir: string | null = null
  let dryRun = false
  for (const arg of args) {
    if (arg === '--dry-run') dryRun = true
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}\n${LANG_USAGE}`)
    else if (dir === null) dir = arg
    else throw new Error(`one site dir only\n${LANG_USAGE}`)
  }
  if (dir === null) throw new Error(LANG_USAGE)
  return { dir, dryRun }
}

export interface LangRunOptions {
  dryRun: boolean
  /** npm install of the spec into the lockfile; npmUpdate unless a test injects its own. */
  install?: (dir: string, spec: string) => void
  openPrs?: OpenPrs
  /** The release to install when main is behind; this checkout's package.json version unless a test says. */
  release?: string
}

/** "English, German or Norwegian (/en, /de, /no)": the languages the banner speaks besides Swedish. */
const SITE_LANG_NAMES: Record<string, string> = { en: 'English', de: 'German', nb: 'Norwegian' }
const SITE_LANG_FOLDERS: Record<string, string> = { nb: '/no' }
const otherLanguages = (): string => `${SITE_LANGS.map((l) => SITE_LANG_NAMES[l] ?? l).join(', ').replace(/, ([^,]*)$/, ' or $1')} (${SITE_LANGS.map((l) => SITE_LANG_FOLDERS[l] ?? `/${l}`).join(', ')})`

/**
 * lang <site dir> (#156): the banner, placeholders and links of a site whose banner is live, in its
 * other languages: `lang` on the tags it already renders and policy_urls in privacy.json (planLang),
 * plus the latest release when main is behind it (installed as `update` does), on a new branch
 * site-language from origin/main, one commit. Refused (exit 3, nothing written) for a site without
 * English or German pages, without the package on main, while another flow has an open PR or an
 * unmerged branch, while main loads Sentry from a CDN, when planLang refuses, when there is nothing
 * to do, or when the install changed the lockfile beyond the package (rolled back). A dry run
 * prints the plan and the diff.
 */
export async function runLang(dir: string, opts: LangRunOptions): Promise<{ code: number; output: string }> {
  const root = resolve(dir)
  const report = readReport(root)
  const site = diskSite(root)
  const release = opts.release ?? RELEASE
  const lines = [summary(report)]
  const nothing = `nothing ${opts.dryRun ? 'would be' : 'was'} written`
  const refused = (reasons: string[]) => {
    lines.push(`lang: refused, ${nothing}`, ...reasons.map((l) => `  ${l}`))
    return { code: EXIT_REFUSED, output: `${lines.join('\n')}\n` }
  }
  const langs = siteLangsOf(languagesOfReport(report).codes)
  if (langs.length === 0) return refused([`no pages in ${otherLanguages()}: the banner stays Swedish everywhere, nothing to wire`])
  const pkg = site.exists('package.json') ? site.read('package.json') : ''
  if (!hasPackage(pkg)) return refused([`${PKG} is not installed: the banner is not live (run.ts wire wires the languages with the banner)`])
  const plan = planLang(site, report)
  if (!plan.ok) return refused(plan.reasons)
  const from = site.exists('package-lock.json') ? installedOf(site.read('package-lock.json')) : null
  if (!from) return refused([`${PKG} is missing from package-lock.json`])
  const install = compareVersions(from.version, release) < 0
  if (plan.edits.length === 0 && !install) return refused([`nothing to do: every tag has its language and astro-consent is on ${from.version}`])

  const read = (path: string) => site.read(path)
  const files = [...new Set(plan.edits.map((e) => e.file))].map((path) => ({ path, before: read(path), after: applyEdits(read(path), plan.edits.filter((e) => e.file === path)) }))
  lines.push(
    `lang: ${langs.join(', ')}`,
    ...plan.notes.map((n) => `  ${n}`),
    install ? `install: ${PKG} ${from.version} → ^${release}` : `install: none (${PKG} ${from.version} on main)`,
    ...files.map((f) => `  edit ${f.path}`),
  )
  if (opts.dryRun) return { code: 0, output: `${lines.join('\n')}\n\n${diffOf(files)}` }

  const conflicts = await othersConflicts(root, LANG_BRANCH, 'lang', opts.openPrs ?? openPrsOn)
  if (conflicts.length) return refused(conflicts)
  const sentry = sentryStillOnCdn(root)
  if (sentry.length) return refused(sentry)

  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 })
  const mainPkg = git('show', 'origin/main:package.json')
  const mainLock = git('show', 'origin/main:package-lock.json')
  const rollBack = branchWithRollback(root, LANG_BRANCH)
  try {
    for (const f of files) if (readFileSync(join(root, f.path), 'utf8') !== f.before) throw new Error(`${f.path} changed since it was planned: run detect and lang again`)
    writeFiles(root, files.map((f) => ({ path: f.path, data: f.after })))
    if (install) {
      const spec = updateSpec(release)
      ;(opts.install ?? npmUpdate)(root, spec)
      lines.push(...keepOrphans(root))
      const branchPkg = readFileSync(join(root, 'package.json'), 'utf8')
      const branchLock = readFileSync(join(root, 'package-lock.json'), 'utf8')
      const { allowed, unknown } = diffLock(mainLock, branchLock, PKG, JSON.parse(branchPkg) as Record<string, unknown>)
      const to = installedOf(branchLock)
      const found = [
        ...unknown.map((l) => `UNKNOWN ${l}`),
        ...diffPackageJson(mainPkg, branchPkg, PKG).map((l) => `UNKNOWN package.json ${l}`),
        ...(to && compareVersions(to.version, from.version) > 0 ? [] : [`the install left astro-consent at ${to?.version ?? '(none)'} (main ${from.version}): not an update`]),
      ]
      if (found.length) return refused([...found, ...allowed.map((l) => `allowed ${l}`), rollBack()])
      lines.push(`  ${PKG} ${from.version} → ${to!.version} (${spec})`, ...allowed.map((l) => `  allowed ${l}`))
    }
    commitAllowed(root, new Set([...files.map((f) => f.path), 'package.json', 'package-lock.json']), LANG_COMMIT_MESSAGE)
    lines.push(`committed on ${LANG_BRANCH}`)
    return { code: 0, output: `${lines.join('\n')}\n` }
  } catch (e) {
    let how: string
    try {
      how = rollBack()
    } catch (again) {
      how = `the rollback failed too (${(again as Error).message}): git reset --hard && git clean -fd && git switch main && git branch -D ${LANG_BRANCH}, or re-clone`
    }
    throw new Error(`${(e as Error).message}\n${how}`)
  }
}

export function parseVerifyArgs(args: string[]): { dir: string; demo: boolean } {
  let dir: string | null = null
  let demo = false
  for (const arg of args) {
    if (arg === '--demo') demo = true
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}\n${VERIFY_USAGE}`)
    else if (dir === null) dir = arg
    else throw new Error(`one dir only\n${VERIFY_USAGE}`)
  }
  if (dir === null) throw new Error(VERIFY_USAGE)
  return { dir, demo }
}

/**
 * verify <site dir>: spec C3 on the checkout's branch (a flow of flows.ts) with its .rollout/report.json.
 * verify --demo <dist dir>: the CI/self-test mode on a built demo (demo/dist-consent) with the
 * hand-written demo report; evidence goes to a temp folder. Exit code 1 when a step fails.
 */
async function mainVerify(rest: string[]): Promise<number> {
  let args: { dir: string; demo: boolean }
  try {
    args = parseVerifyArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const dir = resolve(args.dir)
    const report = args.demo ? normaliseReport(JSON.parse(readFileSync(DEMO_REPORT, 'utf8'))) : readReport(dir)
    const out = args.demo ? mkdtempSync(join(tmpdir(), 'rollout-verify-demo-')) : join(dir, '.rollout')
    const result = await verify(dir, report, { demo: args.demo, out })
    for (const line of verifyOutput(result)) console.log(line)
    const head = args.demo ? 'consent-banner' : execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    const branch: FlowBranch = isFlowBranch(head) ? head : 'consent-banner'
    console.log(`  → ${statePath(out, 'verify.json', branch)}`)
    return result.pass ? 0 : 1
  } catch (e) {
    console.error((e as Error).message)
    return verifyExitCode(e)
  }
}

/** A machine problem (ports taken, #87; Docker down, #124) is EXIT_PORTS_BUSY: rerun later. Anything else is 1. */
export const verifyExitCode = (e: unknown): number => (e instanceof PortsBusy || e instanceof DockerDown ? EXIT_PORTS_BUSY : 1)

export function parsePrArgs(args: string[]): {
  dir: string
  issues: string[]
  shotsDir: string
  shotsBase: string
  domain?: string
} {
  let dir: string | null = null
  const issues: string[] = []
  const vals: Record<string, string> = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--issue' || arg === '--shots-dir' || arg === '--shots-base' || arg === '--domain') {
      const value = args[++i]
      if (!value) throw new Error(`${arg} needs a value\n${PR_USAGE}`)
      if (arg === '--issue') issues.push(value)
      else vals[arg] = value
    } else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}\n${PR_USAGE}`)
    else if (dir === null) dir = arg
    else throw new Error(`one site dir only\n${PR_USAGE}`)
  }
  if (dir === null) throw new Error(PR_USAGE)
  if (!vals['--shots-dir'] || !vals['--shots-base']) throw new Error(`--shots-dir and --shots-base are required\n${PR_USAGE}`)
  return { dir, issues, shotsDir: vals['--shots-dir'], shotsBase: vals['--shots-base'], ...(vals['--domain'] ? { domain: vals['--domain'] } : {}) }
}

/** pr <site dir>: opens the PR and prints its URL and the screenshots to copy into site-factory. */
async function mainPr(rest: string[]): Promise<number> {
  let args: ReturnType<typeof parsePrArgs>
  try {
    args = parsePrArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const r = await openPr(args.dir, {
      issues: args.issues,
      screenshotsDir: args.shotsDir,
      screenshotsBase: args.shotsBase,
      ...(args.domain ? { domain: args.domain } : {}),
    })
    console.log(r.url)
    // #143: a rerun on the tool's own open PR replaces its body.
    if (r.updated) console.log("already open: replaced the PR's body with this run's (screenshots, files, step results)")
    for (const f of r.files) console.log(`copy ${f.from} -> ${f.to}`)
    return 0
  } catch (e) {
    console.error((e as Error).message)
    return 1
  }
}

export function parseLiveArgs(args: string[]): { dir: string; mode: 'baseline' | 'post-merge'; sha?: string } {
  const positional: string[] = []
  let sha: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--sha') {
      sha = args[++i]
      if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`--sha takes a full 40-character commit sha\n${LIVE_USAGE}`)
    } else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}\n${LIVE_USAGE}`)
    else positional.push(arg)
  }
  const [dir, mode] = positional
  if (positional.length !== 2 || !dir || (mode !== 'baseline' && mode !== 'post-merge')) throw new Error(LIVE_USAGE)
  if (sha && mode !== 'post-merge') throw new Error(`--sha is for post-merge only\n${LIVE_USAGE}`)
  return { dir, mode, ...(sha ? { sha } : {}) }
}

export function parseMergeArgs(args: string[]): { dir: string; pr: number } {
  if (args.length !== 2 || args.some((a) => a.startsWith('-'))) throw new Error(MERGE_USAGE)
  if (!/^[1-9]\d*$/.test(args[1]!)) throw new Error(`${args[1]} is not a PR number\n${MERGE_USAGE}`)
  return { dir: args[0]!, pr: Number(args[1]) }
}

/** live <site dir> <mode>: exit 0 for pass (and for the expected RED of baseline), 1 for a STOP. */
async function mainLive(rest: string[]): Promise<number> {
  let args: ReturnType<typeof parseLiveArgs>
  try {
    args = parseLiveArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const r = await live(args.dir, args.mode, args.sha)
    for (const line of formatLive(args.mode, r)) console.log(line)
    return r.status === 'stop' ? 1 : 0
  } catch (e) {
    console.error((e as Error).message)
    return 1
  }
}

/** merge <site dir> <pr>: exit 0 when merged, deployed and live-checked, 1 for a STOP. */
async function mainMerge(rest: string[]): Promise<number> {
  let args: ReturnType<typeof parseMergeArgs>
  try {
    args = parseMergeArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  const r = await merge(args.dir, args.pr)
  if (r.tool !== undefined) console.log(`verified with ${toolLine(r.tool ?? undefined)}`)
  if (r.live) for (const line of formatLive('post-merge', r.live)) console.log(line)
  if (r.mergeCommit) console.log(`merge commit ${r.mergeCommit}`)
  console.log(r.status === 'done' ? 'merge: DONE' : `merge: STOP (${r.reason ?? 'unknown'})`)
  return r.status === 'done' ? 0 : 1
}

async function mainWire(rest: string[]): Promise<number> {
  let args: ReturnType<typeof parseWireArgs>
  try {
    args = parseWireArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const { code, output } = await runWire(args.dir, { dryRun: args.dryRun, fonts: args.fonts, sentry: args.sentry })
    process.stdout.write(output)
    return code
  } catch (e) {
    console.error((e as Error).message)
    return 1
  }
}

async function mainFonts(rest: string[]): Promise<number> {
  let args: ReturnType<typeof parseFontsArgs>
  try {
    args = parseFontsArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const { code, output } = await runFonts(args.dir, { dryRun: args.dryRun })
    process.stdout.write(output)
    return code
  } catch (e) {
    console.error((e as Error).message)
    return 1
  }
}

async function mainSentry(rest: string[]): Promise<number> {
  let args: ReturnType<typeof parseSentryArgs>
  try {
    args = parseSentryArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const { code, output } = await runSentry(args.dir, { dryRun: args.dryRun })
    process.stdout.write(output)
    return code
  } catch (e) {
    console.error((e as Error).message)
    return 1
  }
}

async function mainLang(rest: string[]): Promise<number> {
  let args: ReturnType<typeof parseLangArgs>
  try {
    args = parseLangArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const { code, output } = await runLang(args.dir, { dryRun: args.dryRun })
    process.stdout.write(output)
    return code
  } catch (e) {
    console.error((e as Error).message)
    return 1
  }
}

async function mainUpdate(rest: string[]): Promise<number> {
  let args: ReturnType<typeof parseUpdateArgs>
  try {
    args = parseUpdateArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const { code, output } = await runUpdate(args.dir)
    process.stdout.write(output)
    return code
  } catch (e) {
    console.error((e as Error).message)
    return 1
  }
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv
  if (command === 'help' || command === '--help' || command === '-h') {
    console.log(USAGE)
    return 0
  }
  if (command === 'wire') return mainWire(rest)
  if (command === 'fonts') return mainFonts(rest)
  if (command === 'fonts-files') return mainFontsFiles(rest)
  if (command === 'update') return mainUpdate(rest)
  if (command === 'sentry') return mainSentry(rest)
  if (command === 'lang') return mainLang(rest)
  if (command === 'verify') return mainVerify(rest)
  if (command === 'pr') return mainPr(rest)
  if (command === 'live') return mainLive(rest)
  if (command === 'merge') return mainMerge(rest)
  if (command !== 'detect') {
    console.error(USAGE)
    return 2
  }
  let args: { dir: string; domains: string[] }
  try {
    args = parseDetectArgs(rest)
  } catch (e) {
    console.error((e as Error).message)
    return 2
  }
  try {
    const report = runDetect(args.dir, args.domains)
    console.log(summary(report))
    console.log(`  → ${join(resolve(args.dir), '.rollout/report.json')}`)
    return 0
  } catch (e) {
    console.error((e as Error).message)
    return 1
  }
}

if (isEntryScript(import.meta.url, process.argv[1])) {
  process.exit(await main(process.argv.slice(2)))
}
