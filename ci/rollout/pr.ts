// The pr stage (spec C4): opens the PR of the checkout's flow (flows.ts) on a client site repo with
// a Swedish body. consent-banner: built from the branch's src/data/privacy.json (which template
// block: Ruling 40), plus a fonts paragraph when the branch self-hosts the Google Fonts, and one
// for Sentry's bundle when it self-hosts that (#93).
// fonts-selfhost: from the families in the branch's src/styles/fonts.css. sentry-selfhost: from the
// CDNs report.sentry found (#93). astro-consent-update: the
// versions from main's and the branch's lockfiles, the CHANGELOG.md entries in between, and whether
// every visitor is asked again (CONSENT_VERSION). site-language (#156): the languages from the
// report, the policy_urls of the branch's privacy.json, the embeds whose title is site text, and the
// update when the branch moved the package. Each takes the Report,
// the flow's verify result (step names and results, never evidence text), the changed file names
// and issue links. Screenshots are not committed to the site repo: openPr returns the files to copy
// into site-factory (`screenshotsDir`), and the body links them under `screenshotsBase`. The copy,
// commit and push of site-factory is the controller's job.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseFontsCss } from './checks/fonts'
import { currentFlow, FLOWS, fontsCssAt, openPrsFrom, statePath, unmergedBranch } from './flows'
import { type Exec, exec as realExec, tail } from './lib/exec'
import { languagesOfReport, normaliseReport } from './lib/report'
import { diskSite } from './lib/site-files'
import { siteLangOf, siteLangsOf } from './detect/structure'
import { LANG_BRANCH, siteTextEmbeds } from './wire/lang'
import { SENTRY_FILE, SENTRY_SRC, SENTRY_VERSION, type SentryCdn } from './lib/sentry'
import { toolNote } from './lib/tool-version'
import { SERVICES, type ServiceSlug } from '../../src/services'
import sv from '../../src/text/sv.json'
import { TEXTS } from '../../src/text/index'
import type { Report, SiteLang, VerifyResult } from './types'
import { ORIGIN, VERIFY_FILE, verify as realVerify } from './verify'
import { FONTS_BRANCH, FONTS_CSS } from './wire/fonts'
import { SENTRY_BRANCH } from './wire/sentry'
import { CHANGELOG_PATH, changelogBetween, consentVersionAt, installedOf, reaskLine, UPDATE_BRANCH, updateSummary } from './wire/update'

/** The consent-banner PR's title. No version (#51): the range wire installs moves with each release. */
export const TITLE = FLOWS['consent-banner'].title
export const TEMPLATE_PATH = FLOWS['consent-banner'].template
export const FONTS_TEMPLATE_PATH = FLOWS['fonts-selfhost'].template

export interface BodyInput {
  /**
   * Which template block: `consent` or `notice` from the branch's privacy.json (`templateKind`),
   * not the classification; `fonts` for the fonts-selfhost template, `update` for astro-consent-update's,
   * `sentry` for sentry-selfhost's, `language` for site-language's.
   */
  kind: 'consent' | 'notice' | 'fonts' | 'update' | 'sentry' | 'language'
  /** The services of the consent block, in registry order; empty otherwise. */
  services: ServiceSlug[]
  /** privacy.json has a policy_url, so the banner renders "Läs mer": keeps the `{{#policy}}` blocks (#113). */
  policy?: boolean
  verify: VerifyResult
  /** Issue URLs. */
  issues: string[]
  domain: string
  files?: string[]
  screenshots?: { file: string; url: string }[]
  /** The self-hosted families (fonts.css): the `{{#fonts}}` blocks are kept, and fill `{{families}}`. */
  fonts?: { families: string[] }
  /**
   * The branch self-hosts Sentry's bundle (#93): the `{{#sentry}}` blocks are kept, plus
   * `{{#sentrycdn}}` / `{{#sentryjsdelivr}}` for the CDNs it replaced (report.sentry), and
   * `{{#sentryinitlate}}` when a layout runs `Sentry.init` before its async/defer bundle.
   */
  sentry?: { cdns: SentryCdn[]; initBeforeBundle: boolean }
  /** astro-consent-update: the versions, the changelog entries in between, and `{{#reask}}` or `{{#noreask}}`. */
  update?: { from: string; to: string; reasks: boolean; changelog: { version: string; text: string }[] }
  /**
   * site-language (#156): the languages wired, the policy URL of each that has one (`{{#policyurls}}`,
   * else `{{#nopolicy}}`), the embeds whose `title` is site text (`{{#sitetexts}}`), the package
   * update when the branch moved it (`{{#install}}`), and `{{#reask}}` or `{{#noreask}}`.
   */
  language?: {
    langs: SiteLang[]
    /** The route code each language lives under when it is not the language's own code (`nb` under `/no/`). */
    folders?: Partial<Record<SiteLang, string>>
    policyUrls: [SiteLang, string][]
    siteTexts: { file: string; line: number; title: string }[]
    install: { from: string; to: string } | null
    reasks: boolean
  }
}

/** The languages' names in Swedish, for the site-language body. */
const LANG_NAMES: Record<SiteLang, string> = { en: 'engelska', de: 'tyska', nb: 'norska' }

/** One test step per language, then the Swedish page as before. */
function langSteps(langs: SiteLang[], domain: string, folders: Partial<Record<SiteLang, string>> = {}): string {
  const steps = [
    ...langs.map(
      (l, i) =>
        `${i === 0 ? 'Öppna' : 'Stäng de privata fönstren och öppna'} https://${domain}/${folders[l] ?? l}/ i ett ${i === 0 ? '' : 'nytt '}privat fönster: bannern är på ${LANG_NAMES[l]}, och länken "${TEXTS[l].links.settings}" i sidfoten också. Gör ett val.`,
    ),
    `Öppna https://${domain}/ i samma fönster: bannern visas inte igen, och "${sv.links.settings}" i sidfoten öppnar den på svenska.`,
  ]
  return steps.map((t, i) => `${i + 1}. ${t}`).join('\n')
}

// Fills the placeholder texts exactly as src/components/EmbedPlaceholder.astro does.
const fill = (text: string, vars: Record<string, string>): string => text.replace(/\{(\w+)\}/g, (match, key: string) => vars[key] ?? match)

const list = (items: string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} och ${items[items.length - 1]}`)

/**
 * Numbered test steps 2.. of the consent block: Neka, one step per service, then "Cookie-inställningar".
 * A service's step clicks the one-off "Visa" first, then reloads and ticks "Visa alltid" before
 * clicking "Visa" again: the checkbox sits in the placeholder, which the content replaces (#143).
 */
function consentSteps(services: ServiceSlug[]): string {
  const steps = [
    'Klicka "Neka" och gå till en sida med externt innehåll: bara platshållare visas, inget innehåll laddas.',
    ...services.map((slug) => {
      const { name } = SERVICES[slug]
      const show = fill(sv.embed.show, { name })
      return `Klicka "${show}": innehållet laddas. Ladda om sidan: platshållaren visas igen. Kryssa "${fill(sv.embed.remember, { name })}" och klicka "${show}": efter nästa omladdning laddas innehållet direkt.`
    }),
    'Klicka "Cookie-inställningar" i sidfoten: bannern öppnas igen.',
  ]
  return steps.map((t, i) => `${i + 2}. ${t}`).join('\n')
}

/** The banner body's last test step, for the self-hosted fonts: numbered after the banner's own. */
function fontsStep(kind: BodyInput['kind'], services: ServiceSlug[]): string {
  const n = kind === 'consent' ? services.length + 4 : 4
  return `${n}. Öppna webbläsarens nätverksflik och ladda om sidan: inga anrop till \`fonts.googleapis.com\` eller \`fonts.gstatic.com\`, typsnitten hämtas från \`/fonts/\`.`
}

/** The banner body's test step for the self-hosted Sentry bundle: after the banner's, and the fonts' when there is one. */
function sentryStep(kind: BodyInput['kind'], services: ServiceSlug[], fonts: boolean): string {
  const n = (kind === 'consent' ? services.length + 4 : 4) + (fonts ? 1 : 0)
  return `${n}. I nätverksfliken: inga anrop till \`browser.sentry-cdn.com\` eller \`cdn.jsdelivr.net\`. Där felrapporteringen är påslagen hämtas \`${SENTRY_SRC}\` från sajten själv och svarar 200.`
}

/** Fills `{{name}}` values and `{{#consent}}`, `{{#notice}}`, `{{#policy}}`, `{{#fonts}}`, `{{#sentry}}` … `{{/…}}` blocks. */
export function renderBody(template: string, input: BodyInput): string {
  const { kind, services, verify, issues, domain } = input
  if (!verify.pass) throw new Error('verify did not pass: no PR body')
  const active = new Set<string>([
    kind,
    ...(input.policy ? ['policy'] : []),
    ...(input.fonts ? ['fonts'] : []),
    ...(input.update ? [input.update.reasks ? 'reask' : 'noreask'] : []),
    ...(input.language
      ? [
          input.language.reasks ? 'reask' : 'noreask',
          ...(input.language.policyUrls.length ? ['policyurls'] : []),
          ...(input.language.policyUrls.length < input.language.langs.length ? ['nopolicy'] : []),
          ...(input.language.siteTexts.length ? ['sitetexts'] : []),
          ...(input.language.install ? ['install'] : []),
        ]
      : []),
    ...(input.sentry ? ['sentry', ...input.sentry.cdns.map((c) => (c === 'jsdelivr' ? 'sentryjsdelivr' : 'sentrycdn')), ...(input.sentry.initBeforeBundle ? ['sentryinitlate'] : [])] : []),
  ])
  const values: Record<string, string> = {
    domain,
    serviceNames: list(services.map((slug) => SERVICES[slug].name)),
    serviceSlugs: services.map((slug) => `\`${slug}\``).join(', '),
    consentSteps: consentSteps(services),
    fontsStep: fontsStep(kind, services),
    sentryStep: sentryStep(kind, services, input.fonts !== undefined),
    sentrySrc: SENTRY_SRC,
    sentryFile: SENTRY_FILE,
    sentryVersion: SENTRY_VERSION,
    families: list(input.fonts?.families ?? []),
    files: (input.files?.length ? input.files : ['(se diffen)']).map((f) => `- \`${f}\``).join('\n'),
    tool: toolNote(verify.tool),
    steps: verify.steps.map((s) => `- ${s.skipped ? 'hoppades över' : s.pass ? 'ok' : 'FEL'}: ${s.step}. ${s.name}`).join('\n'),
    screenshots: input.screenshots?.length ? input.screenshots.map((s) => `- [${s.file}](${s.url})`).join('\n') : 'Inga.',
    issues: issues.length ? issues.map((i) => `- ${i}`).join('\n') : 'Inga',
    fromVersion: input.update?.from ?? input.language?.install?.from ?? '',
    toVersion: input.update?.to ?? input.language?.install?.to ?? '',
    langNames: list((input.language?.langs ?? []).map((l) => LANG_NAMES[l])),
    langFolders: list((input.language?.langs ?? []).map((l) => `\`/${input.language?.folders?.[l] ?? l}/\``)),
    policyUrls: list((input.language?.policyUrls ?? []).map(([l, u]) => `${LANG_NAMES[l]} ${u}`)),
    noPolicy: list((input.language?.langs ?? []).filter((l) => !input.language!.policyUrls.some(([p]) => p === l)).map((l) => LANG_NAMES[l])),
    siteTexts: (input.language?.siteTexts ?? []).map((t) => `- \`${t.file}:${t.line}\`: "${t.title}"`).join('\n'),
    langSteps: langSteps(input.language?.langs ?? [], domain, input.language?.folders),
    changelog: (input.update?.changelog ?? []).map((e) => `#### ${e.version}\n\n${e.text}`).join('\n\n'),
  }
  // Repeated until stable: a block may sit inside another ({{#policy}} inside {{#notice}}, #113).
  const BLOCK = /\{\{#(consent|notice|policy|fonts|reask|noreask|sentry|sentrycdn|sentryjsdelivr|sentryinitlate|policyurls|nopolicy|install|sitetexts)\}\}([\s\S]*?)\{\{\/\1\}\}/g
  let blocks = template
  for (let prev = ''; prev !== blocks; ) {
    prev = blocks
    blocks = blocks.replace(BLOCK, (_, name: string, text: string) => (active.has(name) ? text : ''))
  }
  const out = blocks.replace(/\{\{(\w+)\}\}/g, (m, name: string) => values[name] ?? m)
  const left = out.match(/\{\{[^}]*\}\}/)
  if (left) throw new Error(`unfilled placeholder ${left[0]} in the PR body template`)
  return out
}

export interface PrOptions {
  exec?: Exec
  issues?: string[]
  /** Folder in site-factory the screenshots are copied to, e.g. docs/rollout/2026-10-06-astro-consent/<site>. */
  screenshotsDir: string
  /** The GitHub URL of that folder (no trailing slash). */
  screenshotsBase: string
  /** Replaces the full verify run (which pushes the branch) after a rebase. */
  verify?: (dir: string, report: Report) => Promise<VerifyResult>
  domain?: string
  /** astro-consent-update: CONSENT_VERSION at an astro-consent commit (this checkout's git unless a test injects it). */
  consentVersionAt?: (sha: string) => number | null
  /** astro-consent-update: the CHANGELOG.md text (this checkout's unless a test gives one). */
  changelog?: string
}

export interface PrResult {
  url: string
  /** The PR was already open (the tool's own): its body was replaced with this run's (#143). */
  updated: boolean
  /** Screenshots to copy: absolute source, destination relative to site-factory. */
  files: { from: string; to: string }[]
}

/**
 * Ruling 40: the template block for the branch's src/data/privacy.json text: `consent` with its
 * services (registry order) when it lists any, else `notice`. A hand-wired needs-human site gets
 * its PR this way. A slug the registry does not know is refused.
 */
export function templateKind(privacyJson: string): { kind: 'consent' | 'notice'; services: ServiceSlug[]; policy: boolean } {
  let json: unknown
  try {
    json = JSON.parse(privacyJson)
  } catch (e) {
    throw new Error(`src/data/privacy.json on the branch is not JSON: ${(e as Error).message}`)
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) throw new Error('src/data/privacy.json on the branch is not an object')
  const listed = (json as { services?: unknown }).services
  const slugs = Array.isArray(listed) ? listed : []
  for (const slug of slugs) if (typeof slug !== 'string' || !Object.hasOwn(SERVICES, slug)) throw new Error(`unknown service ${String(slug)} in privacy.json`)
  const services = (Object.keys(SERVICES) as ServiceSlug[]).filter((slug) => slugs.includes(slug))
  // #113: the banner renders "Läs mer" only for a policy_url (ConsentBanner.astro).
  const policyUrl = (json as { policy_url?: unknown }).policy_url
  return { kind: services.length ? 'consent' : 'notice', services, policy: typeof policyUrl === 'string' && policyUrl !== '' }
}

/** 'visionmediahq/<repo>' from the origin URL; throws for any other remote. */
export function originRepo(url: string): string {
  const repo = ORIGIN.test(url) ? url.replace(/^.*github\.com[:/]/, '').replace(/\.git$/, '').replace(/\/+$/, '') : null
  if (!repo || !/^visionmediahq\/[\w.-]+$/.test(repo)) throw new Error(`origin is ${url || '(none)'}, not a github.com/visionmediahq repo`)
  return repo
}

const readJson = <T>(path: string, what: string): T => {
  if (!existsSync(path)) throw new Error(`${path} not found: ${what}`)
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

/** The distinct families of a fonts.css, in order. */
export const familiesOf = (css: string): string[] => [...new Set(parseFontsCss(css).map((f) => f.family))]

/**
 * Opens the PR for the site in `dir` (on a branch of FLOWS, verified). Refuses while the other
 * flow has an open PR (they would conflict). Rebases onto origin/main first if it moved and
 * verifies again in full. An open PR from the branch with one of the flow's titles gets this run's
 * body (`gh pr edit --body-file`, #143) and is returned; one with another title is someone else's
 * and is refused.
 */
export async function openPr(dir: string, opts: PrOptions): Promise<PrResult> {
  const exec = opts.exec ?? realExec
  const root = resolve(dir)
  const rollout = join(root, '.rollout')
  const git = (...args: string[]) => exec('git', args, root)
  const report = normaliseReport(readJson<unknown>(join(rollout, 'report.json'), 'run detect first'))

  const flow = await currentFlow(exec, root, 'pr')
  const branch = flow.branch
  const repo = originRepo((await git('remote', 'get-url', 'origin')).out.trim())
  for (const other of flow.others) {
    const prs = await openPrsFrom(exec, root, repo, other)
    if (prs.length) throw new Error(`an open ${other} PR (${prs.map((p) => p.url).join(', ')}) would conflict with ${branch}: merge or close it first`)
  }
  for (const other of flow.others) {
    const unmerged = await unmergedBranch(exec, root, other)
    if (unmerged) throw new Error(`${unmerged}; it would conflict with ${branch}`)
  }

  const fetched = await git('fetch', 'origin', 'main')
  if (fetched.code !== 0) throw new Error(`git fetch origin main failed:\n${tail(fetched.out)}`)
  const ancestor = await git('merge-base', '--is-ancestor', 'origin/main', 'HEAD')
  if (ancestor.code === 1) {
    const rebase = await git('rebase', 'origin/main')
    if (rebase.code !== 0) {
      await git('rebase', '--abort')
      throw new Error(`rebase onto origin/main conflicts, aborted: resolve by hand\n${tail(rebase.out)}`)
    }
  } else if (ancestor.code !== 0) {
    throw new Error(`git merge-base --is-ancestor failed:\n${tail(ancestor.out)}`)
  }
  const rebased = ancestor.code === 1
  // Only a passing verify run of this exact commit counts; verify wipes the flow's shots when it
  // starts, so the screenshots below always belong to that run.
  const current = (await git('rev-parse', 'HEAD')).out.trim()
  const verifyPath = statePath(rollout, VERIFY_FILE, branch)
  const stored = existsSync(verifyPath) ? readJson<Partial<VerifyResult>>(verifyPath, '') : null
  let result: VerifyResult
  if (!rebased && stored?.pass === true && stored.sha && stored.sha === current) {
    result = stored as VerifyResult
  } else {
    result = await (opts.verify ?? ((d, r) => realVerify(d, r)))(root, report)
    if (!result.pass) throw new Error('verify did not pass: fix and run verify again before the PR')
    if (result.sha !== current) throw new Error(`verify ran for ${result.sha ?? '(no commit)'}, HEAD is ${current}`)
  }

  const shotsDir = statePath(rollout, 'shots', branch)
  const names = existsSync(shotsDir) ? readdirSync(shotsDir).filter((f) => f.endsWith('.png')).sort() : []
  const files = names.map((n) => ({ from: join(shotsDir, n), to: `${opts.screenshotsDir.replace(/\/+$/, '')}/${n}` }))

  const changed = (await git('diff', '--name-only', 'origin/main...HEAD')).out.split('\n').filter(Boolean)
  // The fonts paragraph (consent-banner) and the fonts body name the families the branch self-hosts.
  const fontsCss = branch === FONTS_BRANCH || changed.includes(FONTS_CSS) ? await fontsCssAt(exec, root, 'HEAD') : null
  if (branch === FONTS_BRANCH && fontsCss === null) throw new Error(`${FONTS_CSS} from this tool is not on the branch: run.ts fonts first`)
  let kind: BodyInput['kind'] = 'fonts'
  let services: ServiceSlug[] = []
  let policy = false
  let update: BodyInput['update']
  let language: BodyInput['language']
  if (branch === LANG_BRANCH) {
    kind = 'language'
    const langs = siteLangsOf(languagesOfReport(report).codes)
    if (langs.length === 0) throw new Error('the report has no English or German pages: run detect again on main (run.ts lang refuses such a site)')
    const privacy = await git('show', 'HEAD:src/data/privacy.json')
    if (privacy.code !== 0) throw new Error(`src/data/privacy.json is not on the branch: the banner is not wired\n${tail(privacy.out)}`)
    const urls = ((JSON.parse(privacy.out) as { policy_urls?: Record<string, unknown> }).policy_urls ?? {}) as Record<string, unknown>
    const show = async (ref: string) => {
      const r = await git('show', `${ref}:package-lock.json`)
      if (r.code !== 0) throw new Error(`git show ${ref}:package-lock.json failed:\n${tail(r.out)}`)
      return r.out
    }
    const [mainLock, branchLock] = [await show('origin/main'), await show('HEAD')]
    // The package moved only when run.ts lang installed the release: then, as on update, whether
    // every visitor is asked again is read, never guessed.
    let install: { from: string; to: string } | null = null
    let reasks = false
    if (installedOf(mainLock)?.version !== installedOf(branchLock)?.version) {
      const versionAt = opts.consentVersionAt ?? consentVersionAt
      const s = updateSummary(mainLock, branchLock, versionAt)
      if (s.reasks === null) throw new Error(reaskLine(mainLock, branchLock, versionAt))
      install = { from: s.from, to: s.to }
      reasks = s.reasks
    }
    const codes = languagesOfReport(report).codes
    const folders: Partial<Record<SiteLang, string>> = {}
    for (const l of langs) {
      const code = codes.find((c) => siteLangOf(c) === l)
      if (code !== undefined) folders[l] = code
    }
    language = {
      langs,
      folders,
      policyUrls: langs.flatMap((l): [SiteLang, string][] => (typeof urls[l] === 'string' ? [[l, urls[l]]] : [])),
      siteTexts: siteTextEmbeds(diskSite(root)),
      install,
      reasks,
    }
  } else if (branch === UPDATE_BRANCH) {
    kind = 'update'
    const show = async (ref: string) => {
      const r = await git('show', `${ref}:package-lock.json`)
      if (r.code !== 0) throw new Error(`git show ${ref}:package-lock.json failed:\n${tail(r.out)}`)
      return r.out
    }
    const [mainLock, branchLock] = [await show('origin/main'), await show('HEAD')]
    const versionAt = opts.consentVersionAt ?? consentVersionAt
    const { from, to, reasks } = updateSummary(mainLock, branchLock, versionAt)
    // The body says whether every visitor is asked again: never a guess.
    if (reasks === null) throw new Error(reaskLine(mainLock, branchLock, versionAt))
    update = { from, to, reasks, changelog: changelogBetween(opts.changelog ?? readFileSync(CHANGELOG_PATH, 'utf8'), from, to) }
  } else if (branch === SENTRY_BRANCH) {
    kind = 'sentry'
    if (!changed.includes(SENTRY_FILE)) throw new Error(`${SENTRY_FILE} is not on the branch: run.ts sentry first`)
  } else if (branch !== FONTS_BRANCH) {
    const privacy = await git('show', 'HEAD:src/data/privacy.json')
    if (privacy.code !== 0) throw new Error(`src/data/privacy.json is not on the branch: wire the site first\n${tail(privacy.out)}`)
    ;({ kind, services, policy } = templateKind(privacy.out))
  }

  const open = (await openPrsFrom(exec, root, repo, branch))[0]
  if (open && !flow.ownTitles.includes(open.title)) {
    throw new Error(`an open PR from ${branch} is not this tool's: ${open.url} "${open.title}" (expected "${flow.title}"); resolve it by hand`)
  }

  const body = renderBody(readFileSync(flow.template, 'utf8'), {
    kind,
    services,
    policy,
    verify: result,
    issues: opts.issues ?? [],
    domain: opts.domain ?? report.domains[0] ?? report.site,
    files: changed,
    screenshots: names.map((n) => ({ file: n, url: `${opts.screenshotsBase.replace(/\/+$/, '')}/${n}` })),
    ...(fontsCss !== null ? { fonts: { families: familiesOf(fontsCss) } } : {}),
    // #93: the CDNs the commit replaced, as detect found them on main.
    ...(changed.includes(SENTRY_FILE)
      ? { sentry: { cdns: [...new Set((report.sentry?.loaders ?? []).map((l) => l.cdn))].sort(), initBeforeBundle: (report.sentry?.loaders ?? []).some((l) => l.initBeforeBundle) } }
      : {}),
    ...(update ? { update } : {}),
    ...(language ? { language } : {}),
  })
  const bodyFile = statePath(rollout, 'pr-body.md', branch)
  writeFileSync(bodyFile, body)
  if (open) {
    // #143: after a hand fix and a new verify, the screenshots, files and step results changed.
    const edited = await exec('gh', ['pr', 'edit', open.url, '-R', repo, '--body-file', bodyFile], root)
    if (edited.code !== 0) throw new Error(`gh pr edit failed, the body of ${open.url} is unchanged:\n${tail(edited.out)}`)
    return { url: open.url, updated: true, files }
  }
  const created = await exec('gh', ['pr', 'create', '-R', repo, '-H', branch, '-B', 'main', '-t', flow.title, '-F', bodyFile], root)
  const link = created.out.trim().split('\n').pop() ?? ''
  if (created.code !== 0 || !/^https:\/\/github\.com\//.test(link)) throw new Error(`gh pr create failed:\n${tail(created.out)}`)
  return { url: link, updated: false, files }
}
