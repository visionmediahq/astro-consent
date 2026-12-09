import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { builtCss, partsMissingFromBuild } from '../../ci/rollout/lib/daisyui'
import { DEMO_DIR } from '../../scripts/demo-copy'
import { SERVICES } from '../../src/services'
import { TEXTS } from '../../src/text'
import { parse } from 'node-html-parser'
import { buildDemo, cleanupBuilds, type BuildResult } from './helpers'

const TIMEOUT = { timeout: 180_000 }

afterAll(cleanupBuilds)

function writePrivacy(dir: string, value: unknown): void {
  writeFileSync(join(dir, 'src/data/privacy.json'), JSON.stringify(value))
}

describe('integration', () => {
  test('demo builds in consent mode and logs the mode', TIMEOUT, () => {
    const build = buildDemo('consent')
    expect(build.output).toMatch(/mode=consent/)
    expect(build.code).toBe(0)
  })

  test('demo builds in notice mode without the embed pages', TIMEOUT, () => {
    const build = buildDemo('notice')
    expect(build.output).toMatch(/mode=notice/)
    expect(build.code).toBe(0)
    expect(build.has('index.html')).toBe(true)
    expect(build.has('karta/index.html')).toBe(false)
  })

  test('the virtual config reaches a server component', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) => {
      writeFileSync(
        join(dir, 'src/pages/cfg.astro'),
        [
          '---',
          "import config from 'virtual:astro-consent/config'",
          'export const prerender = true',
          '---',
          '<html><head><title>cfg</title></head><body>',
          '<script type="application/json" id="cfg" set:html={JSON.stringify(config)} />',
          '</body></html>',
        ].join('\n'),
      )
    })
    expect(build.code).toBe(0)
    const config = JSON.parse(build.html('cfg/index.html').querySelector('#cfg')!.text)
    expect(config.consentVersion).toMatch(/^2:[0-9a-f]{6}$/)
    expect(config.site).toBe('demo.test')
    expect(config.services).toEqual(['google-maps', 'google-analytics', 'google-calendar', 'elfsight', 'youtube'])
    expect(config.categories).toEqual(['necessary', 'external', 'statistics'])
  })

  test('the client script is injected on prerendered pages', TIMEOUT, () => {
    const build = buildDemo('consent')
    expect(build.code).toBe(0)
    const scripts = build.html('index.html').querySelectorAll('script[type="module"]')
    expect(scripts.length).toBeGreaterThan(0)
  })

  test('build fails on a missing privacy.json', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) => rmSync(join(dir, 'src/data/privacy.json')))
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/cannot read src\/data\/privacy\.json/)
  })

  test('build fails on invalid privacy.json and names the field', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) => writePrivacy(dir, { services: ['not-a-service'] }))
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/privacy\.json → services/)
  })

  test('build fails on an unknown key in privacy.json', TIMEOUT, () => {
    const build = buildDemo('notice', (dir) => writePrivacy(dir, { services: [], has_banner: true }))
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/has_banner/)
  })

  test('build fails when log_endpoint is set and site is example.com', TIMEOUT, () => {
    const build = buildDemo('consent', undefined, { CONSENT_DEMO_SITE: 'https://example.com' })
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/log_endpoint/)
  })

  test('build fails when log_endpoint is set and site is unset', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) => {
      const path = join(dir, 'astro.config.ts')
      const config = readFileSync(path, 'utf8')
      const withoutSite = config.replace(/^\s*site: .*\n/m, '')
      expect(withoutSite).not.toBe(config)
      writeFileSync(path, withoutSite)
    })
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/log_endpoint/)
  })
})

const EMBED_IMPORT = "import ConsentEmbed from '@visionmediahq/astro-consent/components/ConsentEmbed.astro'"

function page(frontmatter: string[], body: string): string {
  return ['---', EMBED_IMPORT, ...frontmatter, '---', '<html><head><title>t</title></head><body>', body, '</body></html>'].join('\n')
}

describe('build-time ConsentEmbed scan', () => {
  const BAD = '<ConsentEmbed service="meta-pixel" src="https://x.test" title="x" />'

  test('build fails on unknown ConsentEmbed service on an SSR page', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) => writeFileSync(join(dir, 'src/pages/bad.astro'), page([], BAD)))
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/bad\.astro/)
    expect(build.output).toMatch(/meta-pixel/)
    expect(build.output).toMatch(/privacy\.json/)
  })

  test('build fails on unknown ConsentEmbed service on a prerendered page', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) =>
      writeFileSync(join(dir, 'src/pages/bad.astro'), page(['export const prerender = true'], BAD)),
    )
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/bad\.astro/)
    expect(build.output).toMatch(/meta-pixel/)
  })

  test('build fails on unknown ConsentEmbed service inside a component', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) => {
      writeFileSync(join(dir, 'src/Map.astro'), ['---', EMBED_IMPORT, '---', BAD].join('\n'))
      writeFileSync(
        join(dir, 'src/pages/uses-map.astro'),
        ['---', "import Map from '../Map.astro'", '---', '<html><head><title>t</title></head><body><Map /></body></html>'].join('\n'),
      )
    })
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/Map\.astro/)
    expect(build.output).toMatch(/meta-pixel/)
  })

  test('build fails on unknown service in an embed imported under another name', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) =>
      writeFileSync(
        join(dir, 'src/pages/alias.astro'),
        [
          '---',
          "import Karta from '@visionmediahq/astro-consent/components/ConsentEmbed.astro'",
          '---',
          '<html><head><title>t</title></head><body>',
          '<Karta title="A > B" service="meta-pixel" src="https://x.test" />',
          '</body></html>',
        ].join('\n'),
      ),
    )
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/alias\.astro/)
    expect(build.output).toMatch(/meta-pixel/)
    expect(build.output).toMatch(/privacy\.json/)
  })

  test('a commented-out embed does not fail the build', TIMEOUT, () => {
    // A technician removes a map: comments the embed out and drops the service from privacy.json.
    const build = buildDemo('notice', (dir) =>
      writeFileSync(
        join(dir, 'src/pages/removed-map.astro'),
        [
          '---',
          EMBED_IMPORT,
          '// was: <ConsentEmbed service="google-maps" src="https://x.test" title="Karta" />',
          '---',
          '<html><head><title>t</title></head><body>',
          '<!-- <ConsentEmbed service="google-maps" src="https://x.test" title="Karta" /> -->',
          '{/* <ConsentEmbed service="google-maps" src="https://x.test" title="Karta" /> */}',
          '<p>Kartan är borttagen.</p>',
          '</body></html>',
        ].join('\n'),
      ),
    )
    expect(build.output).not.toMatch(/is not listed in/)
    expect(build.code).toBe(0)
  })

  test('an embed commented out inside a .map() does not fail the build', TIMEOUT, () => {
    const build = buildDemo('notice', (dir) =>
      writeFileSync(
        join(dir, 'src/pages/removed-in-map.astro'),
        [
          '---',
          EMBED_IMPORT,
          "const places = ['a', 'b']",
          '---',
          '<html><head><title>t</title></head><body>',
          '{places.map((place) => (',
          '  // <ConsentEmbed service="google-maps" src="https://x.test" title="Karta" />',
          '  <p>{place}</p>',
          '))}',
          '{places.length > 5 && (/* <ConsentEmbed service="google-maps" src="https://x.test" title="Karta" /> */ <p>många</p>)}',
          '<p>{"<ConsentEmbed service=\'google-maps\' />"}</p>',
          '</body></html>',
        ].join('\n'),
      ),
    )
    expect(build.output).not.toMatch(/is not listed in/)
    expect(build.code).toBe(0)
  })

  test('an embed in notice mode fails the build', TIMEOUT, () => {
    const build = buildDemo('notice', (dir) =>
      copyFileSync(join(DEMO_DIR, 'src/pages/karta.astro'), join(dir, 'src/pages/karta.astro')),
    )
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/karta\.astro/)
    expect(build.output).toMatch(/google-maps/)
  })

  test('a non-literal service prop passes the scan', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) =>
      writeFileSync(
        join(dir, 'src/pages/dynamic.astro'),
        page(['export const prerender = true'], `<ConsentEmbed service={'google-maps'} src="https://x.test" title="x" />`),
      ),
    )
    expect(build.code).toBe(0)
  })

  test('a non-literal unknown service fails a prerendered page at render', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) =>
      writeFileSync(
        join(dir, 'src/pages/dynamic.astro'),
        page(['export const prerender = true'], `<ConsentEmbed service={'meta-pixel'} src="https://x.test" title="x" />`),
      ),
    )
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/meta-pixel/)
  })

  test('an unused .astro file with a bad service does not fail the build', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) =>
      writeFileSync(join(dir, 'src/Unused.astro'), ['---', EMBED_IMPORT, '---', BAD].join('\n')),
    )
    expect(build.code).toBe(0)
  })
})

// #103: a strict CSP (Astro's experimental.csp) blocks style attributes, and "auto" is the default anyway.
test('ConsentEmbed renders no style attribute for aspect="auto", and the ratio otherwise', TIMEOUT, () => {
  const build = buildDemo('consent', (dir) =>
    writeFileSync(
      join(dir, 'src/pages/aspect.astro'),
      page(
        ['export const prerender = true'],
        [
          '<ConsentEmbed id="auto" service="google-maps" src="https://www.google.com/maps/embed?pb=a" title="a" aspect="auto" />',
          '<ConsentEmbed id="default" service="google-maps" src="https://www.google.com/maps/embed?pb=b" title="b" />',
        ].join('\n'),
      ),
    ),
  )
  expect(build.code).toBe(0)
  const html = build.html('aspect/index.html')
  expect(html.querySelector('#auto')!.hasAttribute('style')).toBe(false)
  expect(html.querySelector('#default')!.getAttribute('style')).toBe('aspect-ratio: 16 / 9')
})

// #107: a src that does not belong to the service (a CMS field holding another site's URL) loads
// nothing: no iframe, no Visa, no open link; a short message instead, and a warning in the build log.
test('ConsentEmbed with a src of another host renders a message, no payload, and warns; the build passes', TIMEOUT, () => {
  const build = buildDemo('consent', (dir) =>
    writeFileSync(
      join(dir, 'src/pages/fel-adress.astro'),
      page(
        ['export const prerender = true', "const fromCms = 'https://example.org/karta'"],
        [
          '<ConsentEmbed id="wrong" service="google-maps" src={fromCms} title="Hitta hit" />',
          '<ConsentEmbed id="right" service="google-maps" src="https://www.google.com/maps/embed?pb=r" title="r" />',
        ].join('\n'),
      ),
    ),
  )
  expect(build.code).toBe(0)
  const html = build.html('fel-adress/index.html')
  const wrong = html.querySelector('#wrong')!
  expect(wrong.hasAttribute('data-consent-embed')).toBe(false)
  expect(wrong.querySelector('template, iframe, [data-load], [data-open], [data-remember]')).toBeNull()
  expect(wrong.textContent).toContain('Hitta hit kan inte visas.')
  expect(html.toString()).not.toContain('example.org')
  expect(build.output).toMatch(/fel-adress.*google-maps.*example\.org|example\.org.*google-maps.*fel-adress/s)
  // The right one is untouched.
  expect(html.querySelector('#right')!.getAttribute('data-consent-embed')).toBe('google-maps')
  expect(html.querySelector('#right')!.hasAttribute('data-autoplay')).toBe(false)
  expect(html.querySelector('#right template[data-payload]')).not.toBeNull()
})

// #170: YouTube is gated like any other embed: the scan refuses it on a site that does not list it.
test('a youtube embed on a site whose privacy.json lacks youtube fails the build with the scan message', TIMEOUT, () => {
  const privacy = JSON.parse(readFileSync(join(DEMO_DIR, 'privacy.consent.json'), 'utf8')) as { services: string[] }
  const build = buildDemo('consent', (dir) =>
    writePrivacy(dir, { ...privacy, services: privacy.services.filter((slug) => slug !== 'youtube') }),
  )
  expect(build.code).not.toBe(0)
  expect(build.output).toMatch(/video\.astro/)
  expect(build.output).toMatch(/youtube/)
  expect(build.output).toMatch(/privacy\.json/)
})

// #170: whatever form the editor pasted, the payload loads the video from youtube-nocookie.com with
// the player's allow list; a URL with no video id is a message and a warning, never a failed build.
test('ConsentEmbed youtube: a nocookie player with its allow list, Shorts portrait, no id is a message', TIMEOUT, () => {
  const build = buildDemo('consent', (dir) =>
    writeFileSync(
      join(dir, 'src/pages/yt.astro'),
      page(
        ['export const prerender = true', "const fromCms = 'https://www.youtube.com/@visionmedia'"],
        [
          '<ConsentEmbed id="watch" service="youtube" src="https://youtu.be/dQw4w9WgXcQ?t=1m30s" title="w" />',
          '<ConsentEmbed id="shorts" service="youtube" src="https://www.youtube.com/shorts/dQw4w9WgXcQ" title="s" />',
          '<ConsentEmbed id="channel" service="youtube" src={fromCms} title="Vår kanal" />',
        ].join('\n'),
      ),
    ),
  )
  expect(build.code).toBe(0)
  const html = build.html('yt/index.html')
  const iframe = parse(html.querySelector('#watch template[data-payload]')!.innerHTML).querySelector('iframe')!
  expect(iframe.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90')
  expect(iframe.getAttribute('allow')).toBe('autoplay; encrypted-media; picture-in-picture; fullscreen')
  expect(html.querySelector('#watch a[data-open]')!.getAttribute('href')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90')
  expect(html.querySelector('#watch')!.getAttribute('style')).toBe('aspect-ratio: 16 / 9')
  expect(html.querySelector('#shorts')!.getAttribute('style')).toBe('aspect-ratio: 9 / 16')
  expect(html.querySelector('#watch')!.getAttribute('data-autoplay')).toBe('autoplay=1')
  const channel = html.querySelector('#channel')!
  expect(channel.hasAttribute('data-consent-embed')).toBe(false)
  expect(channel.querySelector('template, iframe, [data-load], [data-open], [data-remember]')).toBeNull()
  expect(channel.textContent).toContain('Vår kanal kan inte visas.')
  expect(build.output).toMatch(/yt.*youtube.*nothing to embed/s)
})

// #172: a poster is requested before consent, so one on a registry host fails the render, and with
// it the build of a prerendered page, naming the page and the host.
test('a poster on i.ytimg.com fails the build, naming the page and the host', TIMEOUT, () => {
  const build = buildDemo('consent', (dir) =>
    writeFileSync(
      join(dir, 'src/pages/tumnagel.astro'),
      page(
        ['export const prerender = true'],
        '<ConsentEmbed service="youtube" src="https://youtu.be/dQw4w9WgXcQ" title="t" poster="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" />',
      ),
    ),
  )
  expect(build.code).not.toBe(0)
  expect(build.output).toMatch(/\/tumnagel/)
  expect(build.output).toMatch(/poster "https:\/\/i\.ytimg\.com\/vi\/dQw4w9WgXcQ\/hqdefault\.jpg" is on i\.ytimg\.com, which is youtube's/)
})

test("a poster path to the site's own file renders behind any service's placeholder, decorative and darkened", TIMEOUT, () => {
  const build = buildDemo('consent', (dir) =>
    writeFileSync(
      join(dir, 'src/pages/affisch.astro'),
      page(
        ['export const prerender = true'],
        [
          '<ConsentEmbed id="map" service="google-maps" src="https://www.google.com/maps/embed?pb=p" title="t" poster="/images/karta.jpg" />',
          '<ConsentEmbed id="plain" service="google-maps" src="https://www.google.com/maps/embed?pb=q" title="u" />',
        ].join('\n'),
      ),
    ),
  )
  expect(build.code).toBe(0)
  const html = build.html('affisch/index.html')
  const img = html.querySelector('#map [data-placeholder] img')!
  expect(img.getAttribute('src')).toBe('/images/karta.jpg')
  expect(img.getAttribute('alt')).toBe('')
  expect(html.querySelector('#map')!.classList.contains('isolate')).toBe(true)
  expect(html.querySelector('#map [data-placeholder]')!.classList.contains('bg-black/65')).toBe(true)
  // The payload is untouched, and an embed without a poster is as before.
  expect(html.querySelector('#map template[data-payload]')).not.toBeNull()
  expect(html.querySelector('#plain img')).toBeNull()
  expect(html.querySelector('#plain')!.classList.contains('isolate')).toBe(false)
  expect(html.querySelector('#plain [data-placeholder]')!.classList.contains('bg-black/65')).toBe(false)
})

const WIDGET_SCRIPT = 'https://elfsightcdn.com/platform.js'
const WIDGET_IMPORT = "import ConsentWidget from '@visionmediahq/astro-consent/components/ConsentWidget.astro'"

function widgetPage(body: string): string {
  return ['---', WIDGET_IMPORT, 'export const prerender = true', '---', '<html><head><title>t</title></head><body>', body, '</body></html>'].join('\n')
}

function widget(slot: string, script = WIDGET_SCRIPT): string {
  return `<ConsentWidget service="elfsight" script="${script}" title="x"><div class="elfsight-app-x" data-elfsight-app-lazy></div>${slot}</ConsentWidget>`
}

// #18: a host aligns the links with its own justify-* class, no `!` needed; without one they are centred.
test("PrivacyLinks: centred by default, the host's justify-* class aligns them, responsive too", TIMEOUT, () => {
  const cases: [string, string | undefined, string[]][] = [
    ['default', undefined, ['justify-center']],
    ['start', 'justify-start', ['justify-start']],
    ['center', 'justify-center text-neutral-content', ['justify-center']],
    ['end', 'justify-end', ['justify-end']],
    ['responsive', 'justify-start md:justify-end', ['justify-start', 'md:justify-end']],
    ['grid-only', 'justify-items-start', ['justify-center']],
  ]
  const build = buildDemo('consent', (dir) =>
    writeFileSync(
      join(dir, 'src/pages/lankar.astro'),
      [
        '---',
        "import PrivacyLinks from '@visionmediahq/astro-consent/components/PrivacyLinks.astro'",
        'export const prerender = true',
        '---',
        '<html><head><title>t</title></head><body>',
        ...cases.map(([id, cls]) => `<div id="${id}"><PrivacyLinks${cls === undefined ? '' : ` class="${cls}"`} /></div>`),
        '</body></html>',
      ].join('\n'),
    ),
  )
  expect(build.code).toBe(0)
  const html = build.html('lankar/index.html')
  for (const [id, , expected] of cases) {
    const classes = [...html.querySelector(`#${id} [data-privacy-links]`)!.classList.values()]
    const justify = classes.filter((c) => /(?:^|:)justify-(?!items-|self-)/.test(c))
    expect(justify, id).toEqual(expected)
    expect(classes, id).toContain('flex')
  }
})

// #16: the host sizes the box per breakpoint with `class`. A height class drops the default aspect,
// which would otherwise set the width from the height; an explicit `aspect` is kept as asked. Only a
// height that holds at every width counts: after consent the placeholder is gone, and a box with no
// aspect and no definite height (max-h, h-auto, h-full in an auto parent, md:h-… on a phone) is 0px tall.
test('ConsentEmbed class: merged onto the root; a height class without aspect drops the default 16 / 9', TIMEOUT, () => {
  const MAP = 'https://www.google.com/maps/embed?pb=1'
  const build = buildDemo('consent', (dir) =>
    writeFileSync(
      join(dir, 'src/pages/storlek.astro'),
      page(
        ['export const prerender = true'],
        [
          `<ConsentEmbed id="auto" service="google-maps" src="${MAP}" title="a" aspect="auto" class="h-80 md:h-[420px]" />`,
          `<ConsentEmbed id="height" service="google-maps" src="${MAP}" title="b" class="min-h-64 lg:h-96" />`,
          `<ConsentEmbed id="other" service="google-maps" src="${MAP}" title="c" class="shadow-lg" />`,
          `<ConsentEmbed id="asked" service="google-maps" src="${MAP}" title="d" aspect="4 / 3" class="h-80" />`,
          `<ConsentEmbed id="bp" service="google-maps" src="${MAP}" title="e" class="md:h-[420px]" />`,
          `<ConsentEmbed id="maxh" service="google-maps" src="${MAP}" title="f" class="max-h-96" />`,
          `<ConsentEmbed id="hauto" service="google-maps" src="${MAP}" title="g" class="h-auto" />`,
          `<ConsentEmbed id="hfull" service="google-maps" src="${MAP}" title="h" class="h-full" />`,
          `<ConsentEmbed id="arb" service="google-maps" src="${MAP}" title="i" class="h-[22rem]" />`,
        ].join('\n'),
      ),
    ),
  )
  expect(build.code).toBe(0)
  const html = build.html('storlek/index.html')
  const root = (id: string) => html.querySelector(`#${id}`)!
  expect(root('auto').classList.contains('h-80')).toBe(true)
  expect(root('auto').classList.contains('md:h-[420px]')).toBe(true)
  for (const id of ['auto', 'height', 'other', 'asked']) {
    // The DOM contract and the component's own classes are unchanged.
    expect(root(id).getAttribute('data-consent-embed'), id).toBe('google-maps')
    expect(root(id).classList.contains('relative'), id).toBe(true)
    expect(root(id).querySelector('[data-placeholder] [data-load]'), id).not.toBeNull()
  }
  expect(root('auto').hasAttribute('style')).toBe(false)
  expect(root('height').hasAttribute('style')).toBe(false)
  expect(root('other').getAttribute('style')).toBe('aspect-ratio: 16 / 9')
  expect(root('asked').getAttribute('style')).toBe('aspect-ratio: 4 / 3')
  for (const id of ['bp', 'maxh', 'hauto', 'hfull']) expect(root(id).getAttribute('style'), id).toBe('aspect-ratio: 16 / 9')
  expect(root('arb').hasAttribute('style')).toBe(false)
})

describe('ConsentWidget', () => {
  test('build fails on a widget whose service is not in privacy.json', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) => {
      writePrivacy(dir, { services: ['google-maps'] })
      // The demo's own /flode, /nastlad, /karta-efter-widget and the video pages use other services too; leave bad.astro the only offender.
      rmSync(join(dir, 'src/pages/flode.astro'))
      rmSync(join(dir, 'src/pages/video.astro'))
      rmSync(join(dir, 'src/pages/en/video.astro'))
      rmSync(join(dir, 'src/pages/nastlad.astro'))
      rmSync(join(dir, 'src/pages/karta-efter-widget.astro'))
      writeFileSync(join(dir, 'src/pages/bad.astro'), widgetPage(widget('')))
    })
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/bad\.astro/)
    expect(build.output).toMatch(/elfsight/)
  })

  test('build fails on a script that does not belong to the service', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) =>
      writeFileSync(join(dir, 'src/pages/bad.astro'), widgetPage(widget('', 'https://cdn.example.test/w.js'))),
    )
    expect(build.code).not.toBe(0)
    expect(build.output).toMatch(/does not belong to elfsight/)
  })

  for (const tag of ['<script>console.log(1)</script>', `<script is:inline src="${WIDGET_SCRIPT}"></script>`]) {
    test(`build fails on a <script> in the slot: ${tag}`, TIMEOUT, () => {
      const build = buildDemo('consent', (dir) => writeFileSync(join(dir, 'src/pages/bad.astro'), widgetPage(widget(tag))))
      expect(build.output).toMatch(/no <script> in the slot/)
      expect(build.code).not.toBe(0)
    })
  }
})

describe('banner and footer markup', () => {
  let consentBuild: BuildResult
  let noticeBuild: BuildResult

  beforeAll(() => {
    consentBuild = buildDemo('consent')
    noticeBuild = buildDemo('notice')
  }, 360_000)

  test('consent banner markup: hidden, three actions in one row, no pre-ticked toggle', () => {
    expect(consentBuild.code).toBe(0)
    const banner = consentBuild.html('index.html').querySelector('section[data-consent-banner]')!
    expect(banner.hasAttribute('hidden')).toBe(true)
    expect(banner.getAttribute('data-mode')).toBe('consent')
    expect(banner.getAttribute('data-view')).toBe('main')

    const action = (name: string) => banner.querySelector(`[data-consent-action="${name}"]`)!
    const [settings, none, all] = [action('settings'), action('none'), action('all')]
    expect(none.parentNode).toBe(all.parentNode)
    expect(settings.parentNode).toBe(all.parentNode)
    for (const button of [none, all]) {
      expect(button.classList.contains('btn')).toBe(true)
      expect(button.classList.contains('sm:btn-sm')).toBe(true)
    }
    expect(none.getAttribute('class')).toBe(all.getAttribute('class'))

    const checked = banner.querySelectorAll('input').filter((input) => input.hasAttribute('checked'))
    expect(checked.map((input) => input.getAttribute('name'))).toEqual(['necessary'])
    expect(checked[0]!.hasAttribute('disabled')).toBe(true)

    const categories = banner.querySelectorAll('[data-consent-category]').map((el) => el.getAttribute('data-consent-category'))
    expect(categories).toEqual(['necessary', 'external', 'statistics'])
    expect(banner.querySelector('form[data-consent-settings]')!.hasAttribute('hidden')).toBe(true)
    expect(banner.querySelector('[data-consent-main]')!.hasAttribute('hidden')).toBe(false)
  })

  test('service rows are rendered hidden for each configured service', () => {
    const banner = consentBuild.html('index.html').querySelector('[data-consent-banner]')!
    for (const slug of ['google-maps', 'google-analytics', 'google-calendar', 'elfsight']) {
      const row = banner.querySelector(`[data-consent-service="${slug}"]`)!
      expect(row.hasAttribute('hidden')).toBe(true)
      expect(row.querySelector(`input[name="service:${slug}"]`)).not.toBeNull()
    }
    expect(banner.querySelector('[data-consent-category="external"] [data-consent-service="google-maps"]')).not.toBeNull()
    expect(banner.querySelector('[data-consent-category="external"] [data-consent-service="elfsight"]')).not.toBeNull()
  })

  test('consent demo /flode: the widget payload is inert and nothing loads its script', () => {
    const page = consentBuild.html('flode/index.html')
    const widget = page.querySelector('#flode-a')!
    expect(widget.getAttribute('data-consent-embed')).toBe('elfsight')
    expect(widget.getAttribute('data-script')).toBe(WIDGET_SCRIPT)
    expect(widget.querySelector('template[data-payload]')!.innerHTML).toContain('elfsight-app-demo-a')
    expect(widget.querySelector('a[data-open]')).toBeNull()
    // The placeholder is live markup after the template, never inside it (Astro 6 left a self-closed template open).
    expect(widget.querySelector('template[data-payload] [data-load]')).toBeNull()
    expect(widget.querySelector(':scope > [data-placeholder] [data-load]')).not.toBeNull()
    const sources = page.querySelectorAll('script[src]').map((el) => el.getAttribute('src')!)
    expect(sources.filter((src) => src.includes('elfsight'))).toEqual([])
  })

  test('notice banner markup has only OK', () => {
    expect(noticeBuild.code).toBe(0)
    const banner = noticeBuild.html('index.html').querySelector('section[data-consent-banner]')!
    expect(banner.getAttribute('data-mode')).toBe('notice')
    const actions = banner.querySelectorAll('[data-consent-action]')
    expect(actions.map((el) => el.getAttribute('data-consent-action'))).toEqual(['notice_ok'])
    expect(banner.querySelector('form')).toBeNull()
  })

  test('policy link appears only when policy_url is set', () => {
    const consentPage = consentBuild.html('index.html')
    const href = 'a[href="https://demo.test/integritet"]'
    expect(consentPage.querySelector(`[data-consent-banner] ${href}`)).not.toBeNull()
    expect(consentPage.querySelector(`[data-privacy-links] ${href}`)).not.toBeNull()
    expect(consentPage.querySelector('[data-privacy-links] [data-consent-open]')).not.toBeNull()
    const noticePage = noticeBuild.html('index.html')
    expect(noticePage.querySelectorAll('[data-consent-banner] a')).toHaveLength(0)
    expect(noticePage.querySelectorAll('[data-privacy-links] a')).toHaveLength(0)
    expect(noticePage.querySelector('[data-privacy-links] [data-consent-open]')).not.toBeNull()
  })

  describe('language', () => {
    const EN_POLICY = 'https://demo.test/en/integritet'
    const fragments = (text: string): string[] => text.split(/\{\w+\}/).map((part) => part.trim()).filter((part) => part.length >= 4)
    const markup = (page: ReturnType<BuildResult['html']>): string =>
      ['[data-consent-banner]', '[data-privacy-links]', '[data-placeholder]'].flatMap((selector) => page.querySelectorAll(selector).map((el) => el.outerHTML)).join('\n')
    const values = (value: unknown): string[] =>
      typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(values) : []
    const englishFragments = values(TEXTS.en).flatMap(fragments)
    // A Swedish fragment that English text also contains (a brand name, "OK") cannot prove anything.
    const swedishOnly = (texts: unknown): string[] => values(texts).flatMap(fragments).filter((f) => !englishFragments.some((en) => en.includes(f)))

    test('/en/ (consent): English banner text, root lang, English policy link, no Swedish text', () => {
      const page = consentBuild.html('en/index.html')
      const banner = page.querySelector('[data-consent-banner]')!
      expect(banner.getAttribute('lang')).toBe('en')
      expect(banner.querySelector('[data-consent-action="all"]')!.text.trim()).toBe(TEXTS.en.consent.acceptAll)
      expect(banner.querySelector('[data-consent-action="none"]')!.text.trim()).toBe(TEXTS.en.consent.decline)
      expect(banner.querySelector(`a[href="${EN_POLICY}"]`)!.text.trim()).toBe(TEXTS.en.consent.more)
      expect(banner.querySelector('a[href="https://demo.test/integritet"]')).toBeNull()
      const links = page.querySelector('[data-privacy-links]')!
      expect(links.getAttribute('lang')).toBe('en')
      expect(links.querySelector('[data-consent-open]')!.text.trim()).toBe(TEXTS.en.links.settings)
      expect(links.querySelector(`a[href="${EN_POLICY}"]`)!.text.trim()).toBe(TEXTS.en.links.policy)
      const html = markup(page)
      for (const fragment of swedishOnly(TEXTS.sv)) expect(html, fragment).not.toContain(fragment)
      expect(banner.querySelector('[data-consent-service="google-maps"]')!.text).toContain('Google Maps')
      const bannerHtml = banner.outerHTML
      const swedishNames = Object.values(SERVICES).filter((s) => s.name_en && s.name_en !== s.name).map((s) => s.name)
      expect(swedishNames.length).toBeGreaterThan(0)
      for (const name of swedishNames) expect(bannerHtml, name).not.toContain(name)
    })

    test('/en/map (consent): the placeholder is English and names the service', () => {
      const placeholder = consentBuild.html('en/map/index.html').querySelector('#en-map [data-placeholder]')!
      expect(placeholder.querySelector('[data-load]')!.text.trim()).toBe('Show Google Maps')
      expect(placeholder.text).toContain('Always show content from Google Maps')
      expect(placeholder.text).toContain('Map to us is fetched from Google Maps')
      for (const fragment of swedishOnly(TEXTS.sv.embed)) expect(placeholder.outerHTML, fragment).not.toContain(fragment)
    })

    test('/en/ (notice): English notice and links', () => {
      const page = noticeBuild.html('en/index.html')
      const banner = page.querySelector('[data-consent-banner]')!
      expect(banner.getAttribute('lang')).toBe('en')
      expect(banner.querySelector('[data-consent-action="notice_ok"]')!.text.trim()).toBe(TEXTS.en.notice.ok)
      expect(banner.text).toContain(TEXTS.en.notice.title)
      expect(banner.querySelector(`a[href="${EN_POLICY}"]`)!.text.trim()).toBe(TEXTS.en.notice.more)
      expect(page.querySelector('[data-privacy-links] [data-consent-open]')!.text.trim()).toBe(TEXTS.en.links.settings)
      expect(page.querySelector('[data-privacy-links]')!.getAttribute('lang')).toBe('en')
      for (const fragment of swedishOnly({ n: TEXTS.sv.notice, l: TEXTS.sv.links })) expect(markup(page), fragment).not.toContain(fragment)
    })

    // #156: Swedish fallback text on a page in an unsupported language says it is Swedish, and the
    // English placeholder says it is English, like the banner and the links do.
    test('a page in an unsupported language: banner, links and placeholder carry lang="sv"; an English placeholder lang="en"', TIMEOUT, () => {
      const build = buildDemo('consent', (dir) =>
        writeFileSync(
          join(dir, 'src/pages/fr.astro'),
          [
            '---',
            EMBED_IMPORT,
            "import Base from '../layouts/Base.astro'",
            'export const prerender = true',
            '---',
            '<Base title="fr" lang="fr">',
            '<ConsentEmbed id="fr-map" lang="fr" service="google-maps" src="https://www.google.com/maps/embed?pb=fr" title="Carte" />',
            '<ConsentEmbed id="fr-bad" lang="fr" service="google-maps" src="https://example.com/x" title="Autre" />',
            '<ConsentEmbed id="en-map" lang="en" service="google-maps" src="https://www.google.com/maps/embed?pb=en" title="Map" />',
            '<ConsentEmbed id="sv-map" service="google-maps" src="https://www.google.com/maps/embed?pb=sv" title="Karta" />',
            '</Base>',
          ].join('\n'),
        ),
      )
      expect(build.code).toBe(0)
      const page = build.html('fr/index.html')
      expect(page.querySelector('[data-consent-banner]')!.getAttribute('lang')).toBe('sv')
      expect(page.querySelector('[data-privacy-links]')!.getAttribute('lang')).toBe('sv')
      expect(page.querySelector('#fr-map [data-placeholder]')!.getAttribute('lang')).toBe('sv')
      expect(page.querySelector('#fr-bad')!.getAttribute('lang')).toBe('sv')
      expect(page.querySelector('#en-map [data-placeholder]')!.getAttribute('lang')).toBe('en')
      expect(page.querySelector('#sv-map [data-placeholder]')!.hasAttribute('lang')).toBe(false)
      // The embed's root holds the provider's content once shown: it gets no lang of its own.
      expect(page.querySelector('#fr-map')!.hasAttribute('lang')).toBe(false)
      expect(consentBuild.html('en/map/index.html').querySelector('#en-map [data-placeholder]')!.getAttribute('lang')).toBe('en')
    })

    // #163: a German page gets German everywhere, and its own policy URL.
    test('a German page: German banner, links and placeholder, lang="de", policy_urls.de, no Swedish text', TIMEOUT, () => {
      const DE_POLICY = 'https://demo.test/de/datenschutz'
      const build = buildDemo('consent', (dir) => {
        const privacy = JSON.parse(readFileSync(join(dir, 'src/data/privacy.json'), 'utf8')) as { policy_urls?: Record<string, string> }
        writePrivacy(dir, { ...privacy, policy_urls: { ...privacy.policy_urls, de: DE_POLICY } })
        writeFileSync(
          join(dir, 'src/pages/de.astro'),
          [
            '---',
            EMBED_IMPORT,
            "import Base from '../layouts/Base.astro'",
            'export const prerender = true',
            '---',
            '<Base title="de" lang="de">',
            '<ConsentEmbed id="de-map" lang="de" service="google-maps" src="https://www.google.com/maps/embed?pb=de" title="Anfahrt" />',
            '</Base>',
          ].join('\n'),
        )
      })
      expect(build.code).toBe(0)
      const page = build.html('de/index.html')
      const banner = page.querySelector('[data-consent-banner]')!
      expect(banner.getAttribute('lang')).toBe('de')
      expect(banner.querySelector('[data-consent-action="all"]')!.text.trim()).toBe(TEXTS.de.consent.acceptAll)
      expect(banner.querySelector('[data-consent-action="none"]')!.text.trim()).toBe(TEXTS.de.consent.decline)
      expect(banner.querySelector(`a[href="${DE_POLICY}"]`)!.text.trim()).toBe(TEXTS.de.consent.more)
      expect(banner.querySelector('[data-consent-service="google-calendar"]')!.text).toContain('Google Kalender')
      const links = page.querySelector('[data-privacy-links]')!
      expect(links.getAttribute('lang')).toBe('de')
      expect(links.querySelector(`a[href="${DE_POLICY}"]`)!.text.trim()).toBe(TEXTS.de.links.policy)
      const placeholder = page.querySelector('#de-map [data-placeholder]')!
      expect(placeholder.getAttribute('lang')).toBe('de')
      expect(placeholder.querySelector('[data-load]')!.text.trim()).toBe('Google Maps anzeigen')
      expect(placeholder.text).toContain('Anfahrt wird von Google Maps geladen')
      const germanFragments = values(TEXTS.de).flatMap(fragments)
      const swedishNotGerman = values(TEXTS.sv).flatMap(fragments).filter((f) => !germanFragments.some((de) => de.includes(f)))
      const html = markup(page)
      for (const fragment of swedishNotGerman) expect(html, fragment).not.toContain(fragment)
    })

    // A Norwegian page ("no" and "nn" read Bokmål too): Norwegian everywhere, its own policy URL.
    test('a Norwegian page: Norwegian banner, links and placeholder, lang="nb", policy_urls.nb, no Swedish text', TIMEOUT, () => {
      const NB_POLICY = 'https://demo.test/no/personvern'
      const build = buildDemo('consent', (dir) => {
        const privacy = JSON.parse(readFileSync(join(dir, 'src/data/privacy.json'), 'utf8')) as { policy_urls?: Record<string, string> }
        writePrivacy(dir, { ...privacy, policy_urls: { ...privacy.policy_urls, nb: NB_POLICY } })
        writeFileSync(
          join(dir, 'src/pages/no.astro'),
          [
            '---',
            EMBED_IMPORT,
            "import Base from '../layouts/Base.astro'",
            'export const prerender = true',
            '---',
            '<Base title="no" lang="nb">',
            '<ConsentEmbed id="no-map" lang="no" service="google-maps" src="https://www.google.com/maps/embed?pb=no" title="Veibeskrivelse" />',
            '</Base>',
          ].join('\n'),
        )
      })
      expect(build.code).toBe(0)
      const page = build.html('no/index.html')
      const banner = page.querySelector('[data-consent-banner]')!
      expect(banner.getAttribute('lang')).toBe('nb')
      expect(banner.querySelector('[data-consent-action="all"]')!.text.trim()).toBe(TEXTS.nb.consent.acceptAll)
      expect(banner.querySelector('[data-consent-action="none"]')!.text.trim()).toBe(TEXTS.nb.consent.decline)
      expect(banner.querySelector(`a[href="${NB_POLICY}"]`)!.text.trim()).toBe(TEXTS.nb.consent.more)
      expect(banner.querySelector('[data-consent-service="google-calendar"]')!.text).toContain('Google Calendar')
      const links = page.querySelector('[data-privacy-links]')!
      expect(links.getAttribute('lang')).toBe('nb')
      expect(links.querySelector(`a[href="${NB_POLICY}"]`)!.text.trim()).toBe(TEXTS.nb.links.policy)
      const placeholder = page.querySelector('#no-map [data-placeholder]')!
      expect(placeholder.getAttribute('lang')).toBe('nb')
      expect(placeholder.querySelector('[data-load]')!.text.trim()).toBe('Vis Google Maps')
      expect(placeholder.text).toContain('Veibeskrivelse hentes fra Google Maps')
      const norwegianFragments = values(TEXTS.nb).flatMap(fragments)
      const swedishNotNorwegian = values(TEXTS.sv).flatMap(fragments).filter((f) => !norwegianFragments.some((nb) => nb.includes(f)))
      const html = markup(page)
      for (const fragment of swedishNotNorwegian) expect(html, fragment).not.toContain(fragment)
    })

    test('/ keeps Swedish text and no lang attribute on the banner or the links', () => {
      for (const build of [consentBuild, noticeBuild]) {
        const page = build.html('index.html')
        expect(page.querySelector('[data-consent-banner]')!.hasAttribute('lang')).toBe(false)
        expect(page.querySelector('[data-privacy-links]')!.hasAttribute('lang')).toBe(false)
        expect(page.querySelector('[data-privacy-links] [data-consent-open]')!.text.trim()).toBe(TEXTS.sv.links.settings)
      }
      const consent = consentBuild.html('index.html')
      expect(consent.querySelector('[data-consent-action="all"]')!.text.trim()).toBe(TEXTS.sv.consent.acceptAll)
      expect(consent.querySelector('a[href="https://demo.test/integritet"]')!.text.trim()).toBe(TEXTS.sv.consent.more)
      expect(noticeBuild.html('index.html').querySelector('[data-consent-action="notice_ok"]')!.text.trim()).toBe(TEXTS.sv.notice.ok)
    })
  })

  test('the banner still carries card-actions', () => {
    expect(consentBuild.html('index.html').querySelector('[data-consent-banner] .card-actions')).not.toBeNull()
    expect(noticeBuild.html('index.html').querySelector('[data-consent-banner] .card-actions')).not.toBeNull()
  })

  // #116: astro-starter's mobile full-width rule leaves .btn-sm out, so the banner sets its own.
  test('every banner action is full width below sm', () => {
    for (const build of [consentBuild, noticeBuild]) {
      const actions = build.html('index.html').querySelectorAll('[data-consent-banner] [data-consent-action]')
      expect(actions.length).toBeGreaterThan(0)
      for (const action of actions) expect(action.classList.contains('max-sm:w-full')).toBe(true)
    }
  })

  // #117: the same for "Visa", and at least 16px text below sm (site-factory's mobile checks).
  test('embed placeholder: Visa is full width and the text is text-base below sm', () => {
    const placeholders = consentBuild.html('karta-efter-widget/index.html').querySelectorAll('[data-placeholder]')
    expect(placeholders.length).toBeGreaterThan(1)
    for (const placeholder of placeholders) {
      expect(placeholder.querySelector('[data-load]')!.classList.contains('max-sm:w-full')).toBe(true)
      const texts = [
        placeholder.querySelector('[id$="-info"]')!,
        placeholder.querySelector('[data-remember]')!.closest('label')!,
        ...placeholder.querySelectorAll('[data-open]'),
      ]
      for (const text of texts) {
        expect(text.classList.contains('text-base')).toBe(true)
        expect(text.getAttribute('class')).not.toMatch(/(^|\s)text-(xs|sm)(\s|$)/)
      }
    }
  })

  test('no DaisyUI 4-only classes', () => {
    expect(consentBuild.html('index.html').querySelector('.form-control')).toBeNull()
  })
})

// site 1348189257 (#64): a site's @theme with its own --spacing-<size> scale. Tailwind 4 resolves
// max-w-<size> through --spacing-<size> before --container-<size>, so max-w-2xl became 64px there.
// #101: rollout verify step 2 looks for one daisyUI class per part in the built CSS. A real build
// shows the markers are right: all there with the plain plugin, gone when an include list leaves
// the part out.
test('rollout markers: every daisyUI part the banner uses is in the demo build, and an include list drops them', TIMEOUT, () => {
  const plain = buildDemo('consent')
  expect(plain.code).toBe(0)
  expect(partsMissingFromBuild(builtCss(join(plain.dir, 'dist')))).toEqual([])

  const narrow = buildDemo('consent', (dir) => {
    const path = join(dir, 'src/styles/global.css')
    writeFileSync(path, readFileSync(path, 'utf8').replace('@plugin "daisyui";', '@plugin "daisyui" {\n  include: button, link;\n}'))
  })
  expect(narrow.code).toBe(0)
  expect(partsMissingFromBuild(builtCss(join(narrow.dir, 'dist')))).toEqual(['card', 'toggle', 'badge', 'checkbox'])
})

describe('site theme tokens', () => {
  const SIZES = ['3xs', '2xs', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl']
  const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  /** Every stylesheet the page links or inlines, as one string. */
  function pageCss(build: BuildResult, path: string): string {
    const page = build.html(path)
    const linked = page
      .querySelectorAll('link[rel="stylesheet"]')
      .map((link) => readFileSync(join(build.dir, 'dist/client', link.getAttribute('href')!), 'utf8'))
    return [...linked, ...page.querySelectorAll('style').map((style) => style.text)].join('\n')
  }

  /** The values a class sets for a property in the compiled CSS. Tailwind escapes `[`, `]` and `/` in selectors. */
  function declared(css: string, className: string, property: string): string[] {
    const selector = '.' + className.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`)
    const rule = new RegExp(`${escapeRegExp(selector)}\\s*\\{[^}]*?${property}\\s*:\\s*([^;}]+)`, 'g')
    return [...css.matchAll(rule)].map((m) => m[1]!.trim())
  }

  test('the banner is at most 42rem wide whatever the site sets for --spacing-<size>', TIMEOUT, () => {
    const build = buildDemo('consent', (dir) => {
      const cssPath = join(dir, 'src/styles/global.css')
      const tokens = SIZES.map((size) => `  --spacing-${size}: 4rem;`).join('\n')
      writeFileSync(cssPath, `${readFileSync(cssPath, 'utf8')}\n@theme {\n${tokens}\n}\n`)
      // A site element with max-w-2xl: proves the theme took effect the way it did on site 1348189257.
      writeFileSync(join(dir, 'src/pages/probe.astro'), '<div class="max-w-2xl">probe</div>\n')
    })
    expect(build.code).toBe(0)
    const css = pageCss(build, 'index.html')
    expect(css).toMatch(/--spacing-2xl:\s*4rem/)
    expect(declared(css, 'max-w-2xl', 'max-width')).toEqual(['var(--spacing-2xl)'])
    const banner = build.html('index.html').querySelector('[data-consent-banner]')!
    const widths = [...banner.classList.values()].filter((c) => c.startsWith('max-w-'))
    expect(widths.flatMap((c) => declared(css, c, 'max-width'))).toEqual(['42rem'])
  })
})
