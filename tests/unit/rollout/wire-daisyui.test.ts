// #101: wire adds the daisyUI parts the banner uses to a site's single `@plugin "daisyui"` list, and
// refuses when the site uses one of those class names itself (daisyUI would restyle its own cards).
import { describe, expect, test } from 'vitest'
import { detectCss } from '../../../ci/rollout/detect/css'
import { globToRegExp, type SiteFiles } from '../../../ci/rollout/lib/site-files'
import type { ServiceSlug } from '../../../src/services'
import type { WirePlan } from '../../../ci/rollout/types'
import { wireDaisyui } from '../../../ci/rollout/wire/daisyui'
import { applyEdits, Planner } from '../../../ci/rollout/wire/engine'

function memSite(files: Record<string, string>): SiteFiles {
  return {
    root: '/mem',
    list: (glob) => Object.keys(files).filter((p) => globToRegExp(glob).test(p)).sort(),
    read: (path) => {
      const text = files[path]
      if (text === undefined) throw new Error(`no such file: ${path}`)
      return text
    },
    exists: (path) => path in files,
  }
}

const ENTRY = 'src/styles/global.css'

function plan(files: Record<string, string>, services: ServiceSlug[] = []): { site: SiteFiles; plan: WirePlan } {
  const site = memSite(files)
  const planner = new Planner(site)
  wireDaisyui(planner, { css: detectCss(site), services })
  return { site, plan: planner.result() }
}

/** The text of `path` after the plan's edits. */
function after(r: { site: SiteFiles; plan: WirePlan }, path: string): string {
  if (!r.plan.ok) throw new Error(`refused: ${JSON.stringify(r.plan.refusals)}`)
  const p = r.plan
  return applyEdits(r.site.read(path), p.edits.filter((e) => e.file === path))
}

describe('wireDaisyui (#101)', () => {
  test('an include list gets the banner parts; checkbox only with an embed', () => {
    const css = '@import "tailwindcss";\n@plugin "daisyui" {\n  include: button, properties;\n}\n'
    expect(after(plan({ [ENTRY]: css }), ENTRY)).toBe('@import "tailwindcss";\n@plugin "daisyui" {\n  include: button, properties, card, toggle, badge, link;\n}\n')
    expect(after(plan({ [ENTRY]: css }, ['google-maps']), ENTRY)).toContain('include: button, properties, card, toggle, badge, link, checkbox;')
  })

  test('an exclude list loses them, in the CSS file that has the plugin', () => {
    const files = {
      [ENTRY]: '@import "tailwindcss";\n@import "./daisy.css";\n',
      'src/styles/daisy.css': '@plugin "daisyui" { themes: light --default; exclude: scrollbar, card, toggle, badge; }\n',
    }
    const r = plan(files)
    expect(after(r, 'src/styles/daisy.css')).toBe('@plugin "daisyui" { themes: light --default; exclude: scrollbar; }\n')
    expect(r.plan.ok && r.plan.edits.map((e) => [e.file, e.target])).toEqual([['src/styles/daisy.css', 'css daisyui exclude']])
  })

  test('nothing to do: a bare plugin, or a list with every part, is skipped', () => {
    for (const css of ['@import "tailwindcss";\n@plugin "daisyui";\n', '@plugin "daisyui" { include: button, card, toggle, badge, link, checkbox; }']) {
      const r = plan({ [ENTRY]: css }, ['google-maps'])
      expect(r.plan).toMatchObject({ ok: true, edits: [] })
    }
  })

  test('idempotent: planning again on the edited file plans nothing', () => {
    const first = plan({ [ENTRY]: '@plugin "daisyui" { include: button; exclude: link; }' })
    const again = plan({ [ENTRY]: after(first, ENTRY) })
    expect(again.plan).toMatchObject({ ok: true, edits: [] })
  })

  test("refused when the site styles a missing part's class itself", () => {
    const r = plan({ [ENTRY]: '@plugin "daisyui" { include: button; }\n.card { padding: 2rem; }\n' })
    expect(r.plan).toEqual({
      ok: false,
      refusals: [
        {
          file: ENTRY,
          target: 'css daisyui',
          reason: 'the site uses .card itself, which daisyUI would restyle: add card, toggle, badge, link by hand, with the clashing part scoped to the banner',
        },
      ],
    })
  })

  test("refused when the site's markup uses a missing part's class", () => {
    const r = plan({
      [ENTRY]: '@plugin "daisyui" { exclude: badge, toggle; }',
      'src/components/Tags.astro': '<ul>{tags.map((t) => <li class="badge badge-outline">{t}</li>)}</ul>',
    })
    expect(r.plan.ok).toBe(false)
    expect(!r.plan.ok && r.plan.refusals[0]!.reason).toMatch(/^the site uses \.badge itself/)
  })

  test('refused with several @plugin "daisyui" blocks, or with none', () => {
    const two = plan({ [ENTRY]: '@plugin "daisyui" { include: button; }', 'src/styles/b.css': '@plugin "daisyui";' })
    expect(!two.plan.ok && two.plan.refusals.map((r) => r.reason)).toEqual(['2 @plugin "daisyui" blocks: add card, toggle, badge, link to the right one by hand'])
    const none = plan({ [ENTRY]: '@import "tailwindcss";' })
    expect(!none.plan.ok && none.plan.refusals.map((r) => r.reason)).toEqual(['daisyui is installed but no CSS file loads it: add @plugin "daisyui" by hand'])
  })
})
