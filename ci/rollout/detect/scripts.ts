// Detects what a site loads or gates by script: trackers (registry services loaded by script or
// import), embeds a script builds (an embed URL in a `<script>` or an element attribute, #57; a
// YouTube player, thumbnail or IFrame API, #173),
// existing consent banners, reCAPTCHA, and astro-consent wiring that is already there.
//
// Misreading goes one way only. A false hit sends a site to a human; a miss could wire a site that
// loads a tracker before consent. So the text sweeps read whole files, comments included, and only
// leave out what is clearly not a load: JSON-LD data and links to a Facebook page.
import { type ServiceSlug, SERVICE_SLUGS, SERVICES, matchesRegistry } from '../../../src/services'
import type { Report } from '../types'
import { type AstroNode, attr, elements, parseAstro } from '../lib/astro-ast'
import { importsOf, parseModule } from '../lib/ts-ast'
import type { SiteFiles } from '../lib/site-files'
import { resolveRelative } from '../lib/site-imports'
import { isSelfHostableBundle } from '../lib/sentry'

/**
 * An iframe embed URL (a map, a calendar) outside an `<iframe>`: a click-to-load the site built
 * itself, which ignores the banner's consent and which wire cannot convert. `where` is the attribute
 * that holds it (`data-map-src`) or `script`.
 */
export interface ScriptBuiltEmbed {
  service: ServiceSlug
  file: string
  where: string
}

/** A `<script src>` or remote `import` from a host the registry does not know (#36). */
export interface ScriptHost {
  host: string
  file: string
}

export type DetectedScripts = Pick<Report, 'trackers' | 'banners' | 'recaptcha' | 'alreadyWired'> & {
  scriptBuilt: ScriptBuiltEmbed[]
  scriptHosts: ScriptHost[]
  /** `.astro` files under src/ that did not parse; their text is still swept. */
  parseErrors: { file: string; message: string }[]
}

const PACKAGE = '@visionmediahq/astro-consent'

// #38: office documents, archives and other media too: once a NUL byte no longer skips a file, these
// are what would be read as text (Word/Excel files under public/dokument on client sites).
export const BINARY = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|tiff?|heic|psd|svg|woff2?|ttf|otf|eot|pdf|docx?|xlsx?|pptx?|od[tsp]|mp[34]|m4a|aac|flac|webm|ogg|wav|mov|avi|mkv|zip|gz|rar|7z|tar|wasm|exe|dmg|bin)$/i

/**
 * Maps patterns that ordinary links match too: a "Hitta hit" link, JSON-LD `hasMap`, an embed
 * iframe. They are left out of the text sweep; map iframes are detectIframes' job.
 */
const LINK_LIKE = new Set(['google.com/maps', 'maps.google.'])

/**
 * Services that only load as an embed and have no tracker script: a mention of their host is not a
 * load. Google Calendar and the Facebook Page Plugin are detectIframes' to report. YouTube is detectIframes' too, plus the embed
 * check (`embedServiceOfUrl`) for a player, thumbnail or IFrame API outside an `<iframe>` (#173):
 * a link to a channel or a video in the footer is not a hit.
 */
const IFRAME_ONLY = new Set<ServiceSlug>(['google-calendar', 'youtube', 'facebook-page'])

/**
 * The Facebook JavaScript SDK (`sdk.js`, the old `all.js`): how Meta's "Get code" most often gives
 * the Page Plugin, a `.fb-page` div the SDK fills in. Its host, connect.facebook.net, is meta-pixel's,
 * but the SDK is no pixel: detect reports it as a script-built facebook-page embed, for a technician
 * to move to ConsentEmbed, and never as a tracker or an unknown script host.
 */
const FACEBOOK_SDK = /connect\.facebook\.net\/\w+\/(?:sdk|all)(?:\/[\w.-]+)?\.js/i
const FACEBOOK_SDK_ALL = new RegExp(FACEBOOK_SDK.source, 'gi')

/** Elfsight loads through its platform script: detectWidgets is its only reporter (a widget, or a reason). */
const WIDGET_ONLY = new Set<ServiceSlug>(['elfsight'])

/**
 * Registry patterns that are a bare host (no path): safe to find anywhere in text. Path patterns
 * (`facebook.com/tr`) are only matched on parsed URLs, where a page link such as
 * `facebook.com/<page>` can be told apart. The Maps API hosts (`maps.googleapis.com`,
 * `maps.gstatic.com`, `places.googleapis.com`) are kept: outside an iframe they are loads the batch
 * does not wire (a Static Maps image, the JavaScript API, its fonts and tiles).
 */
const HOST_PATTERNS: [string, ServiceSlug][] = SERVICE_SLUGS.filter((slug) => !IFRAME_ONLY.has(slug) && !WIDGET_ONLY.has(slug)).flatMap((slug) =>
  SERVICES[slug].match.filter((p) => !p.includes('/') && !LINK_LIKE.has(p)).map((p): [string, ServiceSlug] => [p, slug]),
)

/** Opening <iframe> tags, where a map embed's src lives: not a tracker, detectIframes reports it. */
const IFRAME_TAG = /^<iframe(?=[\s>/]|$)/i

/**
 * `text` without its opening `<iframe …>` tags, where a map embed's src lives: not a tracker,
 * detectIframes reports it. One pass, so 1 MB of unclosed `<iframe` stays linear; an unclosed tag
 * runs to the end, as a browser reads it.
 */
function withoutIframeTags(text: string): string {
  const lower = text.toLowerCase()
  let out = ''
  let i = 0
  let gt = -2
  for (;;) {
    const lt = lower.indexOf('<iframe', i)
    if (lt === -1) return out + text.slice(i)
    if (!IFRAME_TAG.test(lower.slice(lt, lt + 8))) {
      out += text.slice(i, lt + 1)
      i = lt + 1
      continue
    }
    if (gt !== -1 && gt < lt) gt = lower.indexOf('>', lt)
    if (gt === -1) return out + text.slice(i, lt)
    out += text.slice(i, lt)
    i = gt + 1
  }
}

/** Calls that only a tracker snippet makes. */
const CALLS: [RegExp, ServiceSlug][] = [
  [/\bgtag\s*\(/, 'google-analytics'],
  [/\bfbq\s*\(/, 'meta-pixel'],
]

/** Package or component names that load a tracker. */
const IMPORTS: [RegExp, ServiceSlug][] = [
  [/google[-_]?analytics|gtag|(?:^|[^a-z])gtm(?:[^a-z]|$)|tag[-_]?manager/i, 'google-analytics'],
  [/google[-_]?ads|adsense/i, 'google-ads'],
  [/(?:facebook|meta)[-_]?pixel/i, 'meta-pixel'],
]

/** Package names that load Google Maps. Not matched on relative imports: `./GoogleMaps.astro` may hold an iframe. */
const MAPS_PACKAGE = /^@googlemaps\/|google[-_]?maps/i

const BANNERS: [RegExp, string][] = [
  [/cookiebot/i, 'cookiebot'],
  [/cookieyes/i, 'cookieyes'],
  [/cookieconsent/i, 'cookieconsent'],
  [/onetrust|cookielaw\.org/i, 'onetrust'],
  [/usercentrics/i, 'usercentrics'],
  [/iubenda/i, 'iubenda'],
]

/** `localStorage.getItem('maps-consent')`, `sessionStorage['cookies']`: a gate's storage key. */
const STORAGE_KEY = /\b(localStorage|sessionStorage)\s*(?:\.\s*(?:getItem|setItem|removeItem)\s*\(\s*|\[\s*)(['"`])([^'"`]+)\2/g
const CONSENT_KEY = /consent|cookie|gdpr|samtyck|accept|godk/i
const COOKIE_GATE = /document\.cookie\s*=[^;\n]*(?:consent|samtyck|accept|godk)/i
/** Where a gate keeps its state, for a key held in a variable. */
const STORAGE_USE = /\b(localStorage|sessionStorage|document\.cookie)\b/
/** A quoted literal shaped like a storage key or cookie name. */
const KEY_LITERAL = /(['"`])([\w.:-]{1,64})\1/g

const RECAPTCHA = /recaptcha\/(?:api|enterprise)\.js|RECAPTCHA_SITE_KEY/

const urlsIn = (text: string): string[] => text.match(/(?:https?:)?\/\/[^\s"'<>`\\]+/gi) ?? []

/** The registry service a URL loads, with a Facebook page link (`facebook.com/<page>`) not counted. */
function serviceOfUrl(url: string): ServiceSlug | null {
  if (FACEBOOK_SDK.test(url)) return null
  let parsed: URL
  try {
    parsed = new URL(url.startsWith('//') ? `https:${url}` : url)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  const path = parsed.pathname
  const slug = matchesRegistry(`${host}${path}`)
  if (slug === 'meta-pixel' && /(?:^|\.)facebook\.com$/.test(host) && !/^\/tr(?:\/|$)/.test(path)) return null
  return slug
}

/** Trackers anywhere in a text: bare registry hosts (Maps outside iframe tags), tracker calls, pixel URLs. */
function trackersInText(text: string): ServiceSlug[] {
  const lower = text.toLowerCase().replace(FACEBOOK_SDK_ALL, '')
  const withoutIframes = withoutIframeTags(lower)
  const out: ServiceSlug[] = []
  for (const [pattern, slug] of HOST_PATTERNS) if ((slug === 'google-maps' ? withoutIframes : lower).includes(pattern)) out.push(slug)
  for (const [re, slug] of CALLS) if (re.test(text)) out.push(slug)
  for (const url of urlsIn(text)) {
    const slug = serviceOfUrl(url)
    if (slug !== null && slug !== 'google-maps' && !IFRAME_ONLY.has(slug) && !WIDGET_ONLY.has(slug)) out.push(slug)
  }
  return out
}

/**
 * The service whose embed `url` is: a Google Maps embed (`/maps/embed…`, `output=embed`), a Google
 * Calendar embed (`/calendar/embed`), or a YouTube load (`youtubeLoad`). Links, the Maps
 * JavaScript API and the rest are not.
 */
function embedServiceOfUrl(written: string): ServiceSlug | null {
  // An attribute value is kept as written, so `&amp;` is still encoded.
  const url = written.replace(/&amp;/gi, '&')
  const slug = serviceOfUrl(url)
  if (slug !== 'google-maps' && slug !== 'google-calendar' && slug !== 'youtube') return null
  const parsed = new URL(url.startsWith('//') ? `https:${url}` : url)
  if (slug === 'youtube') return youtubeLoad(parsed) ? slug : null
  if (slug === 'google-calendar') return CALENDAR_EMBED_PATH.test(parsed.pathname) ? slug : null
  return MAPS_EMBED_PATH.test(parsed.pathname) || parsed.searchParams.get('output') === 'embed' ? slug : null
}

/**
 * Whether a YouTube URL is one the page requests rather than one a visitor follows. Everything on a
 * YouTube host is a load (the player, its scripts, oEmbed, thumbnails on ytimg.com or
 * img.youtube.com, video on googlevideo.com) except the link forms a site puts in a footer or a
 * data file: any youtu.be URL, and on www., m. or bare youtube.com the pages in `YOUTUBE_LINK_PATH`.
 * An unknown path counts as a load: a false hit sends a site to a human, a miss could wire one
 * that requests YouTube before consent.
 */
function youtubeLoad(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (host === 'youtu.be') return false
  if (/^(?:www\.|m\.)?youtube\.com$/.test(host)) return !YOUTUBE_LINK_PATH.test(url.pathname)
  return true
}

/** youtube.com pages a visitor opens: the home page, a video, Shorts, live, a playlist, search, a channel. */
const YOUTUBE_LINK_PATH = /^\/(?:$|(?:watch|playlist|results)\/?$|(?:shorts|live)(?:\/|$)|@|(?:channel|c|user|feed|hashtag|post)\/)/

/** `/calendar/embed`, `/calendar/u/0/embed`. */
const CALENDAR_EMBED_PATH = /^\/calendar\/(?:u\/\d+\/)?embed(?:\/|$)/
/** `/maps/embed…` and My Maps' `/maps/d/embed`, `/maps/d/u/0/embed`. */
const MAPS_EMBED_PATH = /^\/maps\/(?:d\/(?:u\/\d+\/)?)?embed(?:\/|$)/

/** `document.createElement('iframe')` in a script. */
const CREATE_IFRAME = /\bcreateElement\s*\(\s*(['"`])iframe\1\s*\)/i

/**
 * Embed services whose pieces appear somewhere in `text`, not necessarily as one URL: a registry
 * host and an embed marker (site 1348189257 writes `'https://maps.google.com/maps?q=' + … +
 * '&t=&z=15&ie=UTF8&iwloc=&output=embed'`). Literal `<iframe>` tags are left out: detectIframes
 * reports those.
 */
function embedServicesInText(text: string): ServiceSlug[] {
  const t = withoutIframeTags(text.toLowerCase()).replace(/&amp;/g, '&')
  const out: ServiceSlug[] = []
  const mapsHost = SERVICES['google-maps'].match.some((p) => t.includes(p))
  if (mapsHost && /output=embed|\/maps\/(?:d\/(?:u\/\d+\/)?)?embed\b/.test(t)) out.push('google-maps')
  if (SERVICES['google-calendar'].match.some((p) => t.includes(p)) && /\/calendar\/(?:u\/\d+\/)?embed\b/.test(t)) out.push('google-calendar')
  if (/(?:youtube|youtube-nocookie)\.com\/embed\b/.test(t)) out.push('youtube')
  return out
}

/**
 * Files outside `.astro` whose text can make the page request something: script modules, framework
 * components, plain HTML, and Markdown/MDX (which may hold raw HTML or JSX). JSON and YAML are data.
 */
const SCRIPT_TEXT = /\.(?:[cm]?[jt]sx?|vue|svelte|html?|mdx?)$/i

/**
 * What in such a file is not a load: HTML comments, `<a>`/`<area>` opening tags (a link, `href` and
 * all), JSON data scripts, literal `<iframe>` tags (detectIframes' to report) and, in Markdown,
 * links `[…](…)` (not images `![…](…)`, which load). `<link rel="preload" href>` stays: that one is
 * a load. One pass, linear on a 1 MB file of unclosed tags: an unclosed comment, link or iframe tag
 * runs to the end, as a browser reads it.
 */
function withoutNonLoads(text: string, markdown: boolean): string {
  const lower = text.toLowerCase()
  // The next `>` at or after a position, found once and reused while it is still ahead: -1 for none.
  let gt = -2
  const nextGt = (from: number): number => {
    if (gt === -1 || gt >= from) return gt
    gt = lower.indexOf('>', from)
    return gt
  }
  let out = ''
  let i = 0
  for (;;) {
    const lt = lower.indexOf('<', i)
    if (lt === -1) break
    const tag = /^<(!--|a|area|iframe|script)(?=[\s>/]|$)/.exec(lower.slice(lt, lt + 8))?.[1]
    if (tag === '!--') {
      const close = lower.indexOf('-->', lt + 4)
      if (close === -1) return out + text.slice(i, lt)
      out += text.slice(i, lt)
      i = close + 3
    } else if (tag === 'a' || tag === 'area' || tag === 'iframe') {
      const end = nextGt(lt)
      if (end === -1) return out + text.slice(i, lt)
      out += text.slice(i, lt)
      i = end + 1
    } else if (tag === 'script') {
      const end = nextGt(lt)
      const attrs = end === -1 || end - lt > MAX_SPAN ? '' : lower.slice(lt, end)
      if (!/\stype\s*=\s*["']?[^"'\s>]*json/.test(attrs)) {
        out += text.slice(i, lt + 1)
        i = lt + 1
        continue
      }
      const close = lower.indexOf('</script', end)
      if (close === -1) return out + text.slice(i, lt)
      out += text.slice(i, lt)
      i = close
    } else {
      out += text.slice(i, lt + 1)
      i = lt + 1
    }
  }
  out += text.slice(i)
  if (!markdown) return out
  return out
    .split('\n')
    .map((line) => (line.length > MAX_SPAN ? line : line.replace(MARKDOWN_LINK, '')))
    .join('\n')
}
/** `[text](url)`, not an image `![alt](url)`. Applied per line, to lines up to `MAX_SPAN`. */
const MARKDOWN_LINK = /(?<!!)\[[^\]]*\]\([^)\s]*\)/g

/**
 * Packages that render a YouTube player or its poster themselves (`<YouTube id>`,
 * `<lite-youtube>`), loading a thumbnail from YouTube before consent. `astro-embed` bundles one.
 */
const YOUTUBE_PACKAGE = /youtube|^astro-embed$/i

/**
 * A package specifier, not one of the site's own files: a relative or root path, or a path alias
 * (`@/`, `~/`, `#`). A site component called `YouTubeLink.astro` is the site's own markup, which
 * the rest of detect reads; only a package's name says what it renders.
 */
const isPackage = (from: string): boolean => !/^(?:\.|\/|@\/|~\/|#)/.test(from)

/** Relative specifiers a `<script>` body imports. */
const SCRIPT_IMPORT = /\b(?:from|import)\s*(['"])(\.\.?\/[^'"]+)\1/g

/**
 * A `<script>` that creates an iframe whose URL comes through a variable (`data-src={mapSrc}`,
 * site 1369770831; an imported `mapsEmbedUrl`, site 1348189257): the services whose embed pieces appear in
 * the file itself or in a relative non-`.astro` module it imports. An `.astro` import is left out:
 * a component's own iframe is detectIframes' to report.
 */
function iframeBuiltFromVariable(files: SiteFiles, file: string, text: string, scripts: AstroNode[], frontmatter: string): ServiceSlug[] {
  const bodies = scripts.map((s) => text.slice(s.start, s.end))
  if (!bodies.some((b) => CREATE_IFRAME.test(b))) return []
  const specifiers = [
    ...(frontmatter ? importsOf(parseModule(frontmatter)).map((i) => i.from) : []),
    ...bodies.flatMap((b) => [...b.matchAll(SCRIPT_IMPORT)].map((m) => m[2]!)),
  ]
  const modules = [...new Set(specifiers.flatMap((s) => resolveRelative(files, file, s) ?? []))].filter((m) => !m.endsWith('.astro'))
  return [...new Set([text, ...modules.map((m) => files.read(m))].flatMap(embedServicesInText))]
}

/** Registry services a `<script>` element loads by its `src` or its inline body, and the embeds it builds. JSON data is skipped. */
function servicesInScript(node: AstroNode, text: string): { trackers: ServiceSlug[]; embeds: ServiceSlug[] } {
  const type = attr(node, 'type')
  if (type?.kind === 'quoted' && /json/i.test(type.value)) return { trackers: [], embeds: [] }
  const loads = scriptLoadUrls(node, text)
  const urls = [...loads, ...urlsIn(text.slice(node.start, node.end))]
  const trackers: ServiceSlug[] = []
  const embeds: ServiceSlug[] = []
  for (const u of urls) {
    const embed = embedServiceOfUrl(u)
    if (embed !== null) embeds.push(embed)
    else {
      const slug = serviceOfUrl(u)
      // A link to a Calendar or YouTube page in a script body is not a load; the script's own
      // `src` or a remote import from their hosts is.
      if (slug !== null && !WIDGET_ONLY.has(slug) && (!IFRAME_ONLY.has(slug) || loads.includes(u))) trackers.push(slug)
    }
  }
  return { trackers, embeds }
}

/**
 * Script hosts that need no consent, agreed one by one; each with its reason. A path prefix narrows
 * a shared CDN to the one package. Everything else outside the registry goes to a human.
 *
 * Sentry's CDNs (browser.sentry-cdn.com, jsDelivr's /npm/@sentry/) were here while the GlitchTip
 * decision was parked. They are not any more (#93): wire self-hosts the bundle (wire/sentry.ts).
 * The plain major-8 bundle wire can rewrite is detectSentry's to report (isSelfHostableBundle);
 * any other script from those hosts (another bundle, another major, the Loader) is listed here.
 */
const AGREED_SCRIPT_HOSTS: { host: string; path?: string; reason: string }[] = []

/** CMS admin shells load their editor from a CDN and are never part of what a visitor sees. */
const ADMIN_SHELL = /^(?:public|src\/pages)\/admin(?:\/|\.)/

/**
 * Remote modules a script body imports, one statement start per line: `import 'https://…'`,
 * `import a from "//…"`, `} from '…'` closing a multi-line list, `export * from '…'`,
 * `await import('https://…')`. Block comments are cut first; a line comment or a string that only
 * mentions an import does not start a statement.
 */
const REMOTE_IMPORTS = [
  /^[ \t]*(?:(?:(?:const|let|var)\s+)?[\w$.]+\s*=\s*)?(?:await\s+)?import\s*\(?\s*(['"])((?:https?:)?\/\/[^'"]+)\1/,
  /^[ \t]*(?:(?:import|export)\b[^'"\n]*|\}[^'"\n]*)\bfrom\s*(['"])((?:https?:)?\/\/[^'"]+)\1/,
]

/**
 * Longest line or tag read. These regexes backtrack, and a minified or broken file is one huge
 * line: past this it is skipped, so a 1 MB file costs linear time, not minutes. A real import on a
 * line this long (minified source) is missed; src/ is not minified, and a miss is the safe direction.
 */
const MAX_SPAN = 4000

/** `text` without the stretches from `open` to `close`; an unterminated one runs to the end, as a browser reads it. Linear. */
function withoutSpans(text: string, open: string, close: string): string {
  let out = ''
  let i = 0
  for (;;) {
    const start = text.indexOf(open, i)
    if (start === -1) return out + text.slice(i)
    out += text.slice(i, start)
    const end = text.indexOf(close, start + open.length)
    if (end === -1) return out
    i = end + close.length
  }
}

const remoteImports = (body: string): string[] =>
  withoutSpans(body, '/*', '*/')
    .split('\n')
    .flatMap((line) => (line.length > MAX_SPAN ? [] : REMOTE_IMPORTS.flatMap((re) => re.exec(line)?.[2] ?? [])))

/** `src` of the `<script>` tags in a plain HTML file, HTML comments cut and JSON data scripts left out. */
function htmlScriptSrcs(html: string): string[] {
  const text = withoutSpans(html, '<!--', '-->')
  const lower = text.toLowerCase()
  const out: string[] = []
  let i = 0
  for (;;) {
    const start = lower.indexOf('<script', i)
    if (start === -1) return out
    const end = lower.indexOf('>', start)
    if (end === -1) return out
    i = end
    const attrs = text.slice(start + '<script'.length, end)
    if (attrs.length > MAX_SPAN || /^[\w-]/.test(attrs)) continue
    if (/(?:^|\s)type\s*=\s*["']?[^"'\s>]*json/i.test(attrs)) continue
    const src = /(?:^|\s)src\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)/i.exec(attrs)
    if (src) out.push(src[1]!)
  }
}

/** The hosts, outside the registry and the agreed list, that these absolute URLs load scripts from. */
function unregisteredHosts(urls: string[]): string[] {
  const out: string[] = []
  for (const u of urls) {
    // reCAPTCHA has its own report (`recaptcha`) and wire replaces it with spam-guard. Sentry's
    // bundle is detectSentry's to report, and wire's to self-host (#93).
    if (serviceOfUrl(u) !== null || RECAPTCHA.test(u) || isSelfHostableBundle(u) || FACEBOOK_SDK.test(u)) continue
    let parsed: URL
    try {
      parsed = new URL(u.startsWith('//') ? `https:${u}` : u)
    } catch {
      continue
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
    if (AGREED_SCRIPT_HOSTS.some((a) => a.host === host && (a.path === undefined || parsed.pathname.startsWith(a.path)))) continue
    if (!out.includes(host)) out.push(host)
  }
  return out
}

/** Absolute URLs a `<script>` element loads by `src` or imports in its body; JSON data is skipped. */
function scriptLoadUrls(node: AstroNode, text: string): string[] {
  const type = attr(node, 'type')
  if (type?.kind === 'quoted' && /json/i.test(type.value)) return []
  const src = attr(node, 'src')
  const fromSrc = src && src.kind !== 'empty' ? urlsIn(src.value) : []
  const source = text.slice(node.start, node.end)
  // The opening tag is cut, or a one-line body would not start its line with `import`.
  const fromBody = remoteImports(source.slice(source.indexOf('>') + 1))
  return [...fromSrc, ...fromBody]
}

/** Attributes whose URL a visitor follows rather than the page loads. */
const LINK_ATTRS = new Set(['href'])

/**
 * Embed URLs in the attributes of HTML elements other than `<iframe>` (detectIframes' job, lazy
 * `data-src` included) and `<script>` (servicesInScript), template literals in expressions
 * included: `data-map-src={`https://maps.google.com/maps?q=${q}&output=embed`}`. Component props
 * are left out: `<Map src=…>` is followed to its iframe by detectIframes.
 */
function embedsInAttributes(root: AstroNode, packageComponents: Set<string>): { service: ServiceSlug; where: string }[] {
  const out: { service: ServiceSlug; where: string }[] = []
  const visit = (n: AstroNode): void => {
    const element = n.type === 'element' && n.name !== 'iframe' && n.name !== 'script'
    // #173: a YouTube load passed to a site component (`<Lazy src="…/embed/…">`) is a hit here,
    // since the component may build the player in a way nothing else reads. Map props are still
    // followed to their iframe by detectIframes; the package's own components are left out.
    const component = n.type === 'component' && !packageComponents.has((n.name ?? '').split('.')[0]!)
    if (element || component) {
      for (const a of n.attributes) {
        if (a.kind === 'empty' || a.kind === 'spread') continue
        // `<link rel="preload" href>` is a load; an `href` anywhere else is a link.
        if (LINK_ATTRS.has(a.name.toLowerCase()) && n.name !== 'link') continue
        for (const u of [a.value, ...urlsIn(a.value)]) {
          const service = embedServiceOfUrl(u)
          if (service !== null && (element || service === 'youtube')) out.push({ service, where: a.name })
        }
      }
    }
    n.children.forEach(visit)
  }
  visit(root)
  return out
}

function importedTrackers(specifiers: string[]): ServiceSlug[] {
  return specifiers.flatMap((from) => [
    ...IMPORTS.flatMap(([re, slug]) => (re.test(from) ? [slug] : [])),
    ...(!from.startsWith('.') && !from.startsWith('/') && MAPS_PACKAGE.test(from) ? (['google-maps'] as const) : []),
  ])
}

export function packageDeps(files: SiteFiles): string[] {
  if (!files.exists('package.json')) return []
  try {
    const pkg = JSON.parse(files.read('package.json')) as Record<string, unknown>
    return ['dependencies', 'devDependencies', 'optionalDependencies'].flatMap((k) => {
      const deps = pkg[k]
      return typeof deps === 'object' && deps !== null ? Object.keys(deps) : []
    })
  } catch {
    return []
  }
}

export function detectScripts(files: SiteFiles): DetectedScripts {
  const parseErrors: DetectedScripts['parseErrors'] = []
  const trackers = new Set<ServiceSlug>()
  const scriptBuilt: ScriptBuiltEmbed[] = []
  const scriptHosts: ScriptHost[] = []
  const addHosts = (file: string, urls: string[]): void => {
    if (ADMIN_SHELL.test(file)) return
    for (const host of unregisteredHosts(urls)) if (!scriptHosts.some((h) => h.host === host && h.file === file)) scriptHosts.push({ host, file })
  }
  const addBuilt = (e: ScriptBuiltEmbed): void => {
    if (!scriptBuilt.some((x) => x.service === e.service && x.file === e.file && x.where === e.where)) scriptBuilt.push(e)
  }
  const banners: string[] = []
  const addBanner = (b: string): void => {
    if (!banners.includes(b)) banners.push(b)
  }
  let recaptcha = false
  let componentsWired = false

  const deps = packageDeps(files)
  for (const slug of importedTrackers(deps)) trackers.add(slug)
  for (const d of deps) if (YOUTUBE_PACKAGE.test(d)) addBuilt({ service: 'youtube', file: 'package.json', where: `dependency ${d}` })
  for (const [re, name] of BANNERS) if (deps.some((d) => re.test(d))) addBanner(name)

  const config = files.list('astro.config.*')[0]
  const configImports = config ? importsOf(parseModule(files.read(config))).map((i) => i.from) : []
  for (const slug of importedTrackers(configImports)) trackers.add(slug)
  if (config) for (const slug of trackersInText(files.read(config))) trackers.add(slug)

  const textFiles = [...new Set([...files.list('src/**'), ...files.list('public/**')])].filter((f) => !BINARY.test(f)).sort()
  for (const file of textFiles) {
    // #38: no NUL-byte skip. BINARY already leaves out binary files, and the regexes work on text
    // with a NUL in it (a UTF-16 .html, a stray byte): skipping it could hide a tracker.
    const text = files.read(file)

    for (const slug of trackersInText(text)) trackers.add(slug)
    for (const [re, name] of BANNERS) if (re.test(text)) addBanner(name)
    const before = banners.length
    for (const m of text.matchAll(STORAGE_KEY)) {
      if (CONSENT_KEY.test(m[3]!)) addBanner(`home-made gate: ${m[1]} '${m[3]}' in ${file}`)
    }
    if (COOKIE_GATE.test(text)) addBanner(`home-made gate: document.cookie in ${file}`)
    // A key held in a variable (`const KEY = 'cookie-consent'; localStorage.getItem(KEY)`): any
    // consent-like literal in a file that uses storage counts.
    const storage = STORAGE_USE.exec(text)?.[1]
    if (storage && banners.length === before) {
      const literal = [...text.matchAll(KEY_LITERAL)].map((m) => m[2]!).find((k) => CONSENT_KEY.test(k))
      if (literal) addBanner(`home-made gate: ${storage} with '${literal}' in ${file}`)
    }
    if (RECAPTCHA.test(text)) recaptcha = true
    if (FACEBOOK_SDK.test(text)) addBuilt({ service: 'facebook-page', file, where: 'Facebook SDK' })

    if (file.endsWith('.html')) addHosts(file, htmlScriptSrcs(text))
    // A file outside `.astro` that requests YouTube (#173): a script module that builds the
    // player, plain HTML or MDX markup with a player URL. Links and data are left out.
    if (SCRIPT_TEXT.test(file) && urlsIn(withoutNonLoads(text, /\.mdx?$/i.test(file))).some((u) => embedServiceOfUrl(u) === 'youtube')) {
      addBuilt({ service: 'youtube', file, where: 'script' })
    }
    if (!file.endsWith('.astro')) continue
    let tree
    try {
      tree = parseAstro(text)
    } catch (e) {
      parseErrors.push({ file, message: e instanceof Error ? e.message : String(e) })
      continue
    }
    const scripts = elements(tree.root, 'script')
    for (const script of scripts) {
      const found = servicesInScript(script, text)
      for (const slug of found.trackers) trackers.add(slug)
      for (const service of found.embeds) addBuilt({ service, file, where: 'script' })
      addHosts(file, scriptLoadUrls(script, text))
    }
    const imported = tree.frontmatter ? importsOf(parseModule(tree.frontmatter.text)) : []
    const packageComponents = new Set(
      imported
        .filter((i) => i.from === PACKAGE || i.from.startsWith(`${PACKAGE}/`))
        .flatMap((i) => [i.defaultName, i.namespace, ...i.named.map((n) => n.local)])
        .filter((n): n is string => n !== null),
    )
    for (const e of embedsInAttributes(tree.root, packageComponents)) addBuilt({ ...e, file })
    for (const i of imported) if (isPackage(i.from) && YOUTUBE_PACKAGE.test(i.from)) addBuilt({ service: 'youtube', file, where: `import ${i.from}` })
    // Only when the URL itself was not found above: one reason per map is enough.
    for (const service of iframeBuiltFromVariable(files, file, text, scripts, tree.frontmatter?.text ?? '')) {
      if (!scriptBuilt.some((x) => x.file === file && x.service === service)) addBuilt({ service, file, where: 'createElement' })
    }
    const imports = imported.map((i) => i.from)
    for (const slug of importedTrackers(imports)) trackers.add(slug)
    if (imports.some((from) => from === PACKAGE || from.startsWith(`${PACKAGE}/`))) componentsWired = true
  }

  const alreadyWired: string[] = []
  if (deps.includes(PACKAGE)) alreadyWired.push('dependency')
  if (configImports.includes(PACKAGE)) alreadyWired.push('config')
  if (files.list('**/*.css').some((f) => /@source\s+["'][^"']*@visionmediahq\/astro-consent/.test(files.read(f)))) alreadyWired.push('css')
  if (componentsWired) alreadyWired.push('components')
  if (files.exists('src/data/privacy.json')) alreadyWired.push('privacy.json')

  return { trackers: [...trackers].sort(), scriptBuilt, scriptHosts, banners, recaptcha, alreadyWired, parseErrors }
}
