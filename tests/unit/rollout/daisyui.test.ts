import { describe, expect, test } from 'vitest'
import { daisyuiListEdits, partsMissingFromBuild, readDaisyuiPlugin } from '../../../ci/rollout/lib/daisyui'
import { applyEdits } from '../../../ci/rollout/wire/engine'

describe('readDaisyuiPlugin (#101)', () => {
  test('a bare @plugin "daisyui" loads every part', () => {
    expect(readDaisyuiPlugin(['@import "tailwindcss";\n@plugin "daisyui";\n'])).toEqual({ plugin: true, blocks: 1, missing: [], prefix: '', ownClasses: [] })
  })

  test('a block without include/exclude (themes only) loads every part', () => {
    expect(readDaisyuiPlugin(['@plugin "daisyui" {\n  themes: light --default;\n}']).missing).toEqual([])
  })

  test('include: button alone leaves out the rest, in the package order', () => {
    expect(readDaisyuiPlugin(['@plugin "daisyui" {\n  include: button;\n  themes: false;\n}']).missing).toEqual([
      'card',
      'toggle',
      'badge',
      'link',
      'checkbox',
    ])
  })

  test('include with every part, quoted or not, misses nothing', () => {
    const css = `@plugin "daisyui" { include: "button", card, toggle, badge, link, 'checkbox', input; }`
    expect(readDaisyuiPlugin([css]).missing).toEqual([])
  })

  test('exclude lists only what it names', () => {
    const css = '@plugin "daisyui" {\n  exclude: steps, checkbox, mask,\n    toggle;\n}'
    expect(readDaisyuiPlugin([css]).missing).toEqual(['toggle', 'checkbox'])
  })

  test('a commented-out @plugin and daisyui/theme are not the plugin', () => {
    const css = '/* @plugin "daisyui"; */\n@plugin "daisyui/theme" {\n  name: "x";\n}\n'
    expect(readDaisyuiPlugin([css]).plugin).toBe(false)
  })

  test('a comment inside the block that names parts does not count as the list', () => {
    const css = '@plugin "daisyui" {\n  /* card, toggle and badge are for the banner */\n  include: button;\n}'
    expect(readDaisyuiPlugin([css]).missing).toContain('card')
  })

  test('the plugin in a second file is found', () => {
    expect(readDaisyuiPlugin(['@import "tailwindcss";', "@plugin 'daisyui' { include: button; }"]).plugin).toBe(true)
  })

  test('prefix is reported', () => {
    expect(readDaisyuiPlugin(['@plugin "daisyui" { prefix: "d-"; }']).prefix).toBe('d-')
  })

  test("the site's own class for a missing part is reported, a longer class name is not", () => {
    const css = '@plugin "daisyui" { include: button; }\n.card, .panel { padding: 2rem; }\n.badge-row { gap: 1rem; }\n.btn { x: y; }'
    expect(readDaisyuiPlugin([css]).ownClasses).toEqual(['card'])
  })
})

describe('readDaisyuiPlugin: blocks and the site\'s own classes in markup (#101, wire)', () => {
  test('every @plugin "daisyui" statement is counted, across files', () => {
    expect(readDaisyuiPlugin(['@import "tailwindcss";']).blocks).toBe(0)
    expect(readDaisyuiPlugin(['@plugin "daisyui" { include: button; }', '@plugin "daisyui/theme" { name: "x"; }']).blocks).toBe(1)
    expect(readDaisyuiPlugin(['@plugin "daisyui";', '@plugin "daisyui" { include: button; }']).blocks).toBe(2)
  })

  const css = ['@plugin "daisyui" { include: button; }']

  test("a missing part used as a class in markup is the site's own, a longer class name is not", () => {
    const markup = [
      '<div class="card shadow-md"><div class="card-wrapper">x</div></div>',
      "<span className='p-2 toggle'></span>",
      '<a class:list={["badge-row", { link: active }]}>x</a>',
    ]
    // `{ link: active }` in class:list adds the class `link` too.
    expect(readDaisyuiPlugin(css, markup).ownClasses).toEqual(['card', 'toggle', 'link'])
  })

  test('a class:list string counts, and a rule in a component <style> counts', () => {
    expect(readDaisyuiPlugin(css, ['<b class:list={["badge", size]}>1</b>']).ownClasses).toEqual(['badge'])
    expect(readDaisyuiPlugin(css, ['<a href="/">x</a>\n<style>\n  .link { color: red; }\n</style>']).ownClasses).toEqual(['link'])
  })

  test('prose and scripts that name a part are not a class', () => {
    expect(readDaisyuiPlugin(css, ['<p>Klicka på card eller link</p>\n<script>const card = 1</script>']).ownClasses).toEqual([])
  })

  test('a class the plugin already builds is not reported', () => {
    expect(readDaisyuiPlugin(['@plugin "daisyui";'], ['<div class="card">x</div>']).ownClasses).toEqual([])
  })
})

describe('daisyuiListEdits (#101, wire)', () => {
  const fix = (css: string, parts: Parameters<typeof daisyuiListEdits>[1]): string => applyEdits(css, daisyuiListEdits(css, parts))
  const banner = ['button', 'card', 'toggle', 'badge', 'link'] as const

  test('include gets the missing parts after its last item', () => {
    expect(fix('@plugin "daisyui" {\n  include: button;\n  themes: false;\n}\n', [...banner])).toBe(
      '@plugin "daisyui" {\n  include: button, card, toggle, badge, link;\n  themes: false;\n}\n',
    )
  })

  test('a multi-line, quoted include keeps its shape and quotes', () => {
    expect(fix('@plugin "daisyui" {\n  include:\n    "button",\n    "properties"\n}', [...banner, 'checkbox'])).toBe(
      '@plugin "daisyui" {\n  include:\n    "button",\n    "properties", "card", "toggle", "badge", "link", "checkbox"\n}',
    )
  })

  test('exclude loses the needed parts; the rest, and the separators before them, stay', () => {
    expect(fix('@plugin "daisyui" {\n  /* tung */ exclude: scrollbar, toggle, badge,\n    steps;\n}', [...banner])).toBe(
      '@plugin "daisyui" {\n  /* tung */ exclude: scrollbar,\n    steps;\n}',
    )
    expect(fix('@plugin "daisyui" { exclude: toggle, steps; }', [...banner])).toBe('@plugin "daisyui" { exclude: steps; }')
  })

  test('an exclude of only needed parts is removed, with its line', () => {
    expect(fix('@plugin "daisyui" {\n  themes: light --default;\n  exclude: card, badge;\n}\n', [...banner])).toBe(
      '@plugin "daisyui" {\n  themes: light --default;\n}\n',
    )
    expect(fix('@plugin "daisyui" { themes: light --default; exclude: card }', [...banner])).toBe('@plugin "daisyui" { themes: light --default; }')
  })

  test('include and exclude in one block are both fixed', () => {
    expect(fix('@plugin "daisyui" { include: button, card, toggle, badge; exclude: link; }', [...banner])).toBe(
      '@plugin "daisyui" { include: button, card, toggle, badge, link; }',
    )
  })

  test('a list that already has every part, or only the theme plugin, gets no edit', () => {
    expect(daisyuiListEdits('@plugin "daisyui" { include: button, card, toggle, badge, link; exclude: steps; }', [...banner])).toEqual([])
    expect(daisyuiListEdits('@plugin "daisyui";\n@plugin "daisyui/theme" { include: x; }', [...banner])).toEqual([])
  })

  test('a list inside a comment is not edited', () => {
    expect(daisyuiListEdits('/* @plugin "daisyui" { include: button; } */\n@plugin "daisyui";', [...banner])).toEqual([])
  })
})

describe('partsMissingFromBuild (#101)', () => {
  const all = '.btn-ghost{}.card-body{}.toggle-sm{}.badge-neutral{}.link-hover:hover{}.checkbox-sm{}'

  test('built CSS with every marker misses nothing', () => {
    expect(partsMissingFromBuild([all])).toEqual([])
  })

  test("a site's own .card and .toggle rules are not daisyUI's", () => {
    expect(partsMissingFromBuild(['.btn-ghost{}.card{}.card-surface{}.toggle{}.badge-neutral{}.link-hover{}.checkbox-sm{}'])).toEqual([
      'card',
      'toggle',
    ])
  })

  test('markers may be spread over several files', () => {
    expect(partsMissingFromBuild(['.btn-ghost{}.card-body{}', '.toggle-sm,.badge-neutral{}', '.link-hover{}.checkbox-sm{}'])).toEqual([])
  })

  test('no CSS at all misses every part', () => {
    expect(partsMissingFromBuild([])).toHaveLength(6)
  })
})
