// Clipped buttons (spec C3 step 5), ported from the pilot kit's clip.ts. The pilot checked the
// embed's "Visa" at 320/360/375 px; this checks every visible banner and embed button, plus 1280,
// and that no clipping ancestor (overflow, contain: paint, clip-path) cuts one off.
import type { Browser } from '@playwright/test'
import { freshPage, gotoPage } from './requests'

export interface ClipResult {
  path: string
  width: number
  /**
   * 'button': one banner or embed button. 'page': the page itself (horizontal scroll). 'control': a
   * daisyUI switch, badge or checkbox in the banner (settings view) or a placeholder (#115).
   */
  kind: 'button' | 'page' | 'control'
  /** The button's text, '(page)', or for a control its kind and label ('toggle Externt innehåll'). */
  button: string
  /** Button width and its container's width, rounded px (page: scrollWidth and innerWidth). */
  w: number
  boxW: number
  /** The text overflows the button: scrollWidth > clientWidth. Page: it scrolls sideways. */
  over: boolean
  /** The button sticks out of its container or out of the viewport (right edge, or left edge). */
  out: boolean
  /**
   * A banner button another element covers (a site's fixed call bar on top of the banner): one of
   * five points inside it (centre, and 25 % in from each edge) hits something that is not the
   * button. Embed buttons are not hit-tested, as they can sit below the fold.
   */
  covered: boolean
  /**
   * A banner or embed button, or the rest of an embed button's row ("Visa alltid", the open link),
   * that an ancestor cuts off, wholly or in part (site 1239527674, #43: a map parent 300px tall on
   * phones hid "Visa" below its edge). Every ancestor up to the viewport counts (#32): one with
   * `overflow: hidden` or `clip` (on the axis it hides; an axis that scrolls is not counted, the
   * visitor can scroll to the button) or `contain: paint`, only when it is on the element's
   * containing-block chain (a fixed banner escapes an overflow:hidden wrapper unless the wrapper has a
   * transform); and one with a `clip-path`, which clips every descendant. The visible box is the
   * intersection of them all. An `inset()` clip-path is measured; any other shape is hit-tested at
   * five points with and without it, so only the part inside the viewport is seen.
   */
  cut: boolean
  /** For a cut row: the clipped part, e.g. '"Visa" bottom 42px by div.m (overflow: hidden)'. */
  cutAt?: string
  /** Control rows: the computed top border, e.g. '1px solid'. */
  border?: string
  /** Control rows: the rendered height, rounded px (`w` is the width). */
  h?: number
  /**
   * Control rows: no border at all (width 0 or style none). daisyUI draws every switch, badge and
   * checkbox with `var(--border)`; a site variable of that name with a colour in it (#115) makes
   * those rules invalid, and the controls lose their border and size.
   */
  bare?: boolean
  /**
   * Control rows: a switch or checkbox shrunk to a sliver (review of #140: `--size-selector` /
   * `--size-field` set to colours keep the border but make a switch 2px wide). A switch must be
   * at least 1.4 times as wide as tall and 12px tall; a checkbox at least 12px each way.
   */
  tiny?: boolean
  clipped: boolean
}

// #32: what clips `parts` (elements) on their way up to the viewport. Returns one description per
// clipped part, '"Visa" bottom 42px by div.m (overflow: hidden)', or none. A string for the page.
const CUT = `(parts) => {
  const name = (a) => a.tagName.toLowerCase() + (a.id ? '#' + a.id : '') + [...a.classList].slice(0, 2).map((c) => '.' + c).join('')
  const label = (el) => '"' + (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 30) + '"'
  const hides = (o) => o === 'hidden' || o === 'clip'
  const paints = (s) => /paint|strict|content/.test(s.contain) || s.contentVisibility === 'auto' || s.contentVisibility === 'hidden'
  // What makes an element the containing block of a fixed (and so also an absolute) descendant.
  const holdsFixed = (s) => s.transform !== 'none' || s.translate !== 'none' || s.rotate !== 'none' || s.scale !== 'none' ||
    s.perspective !== 'none' || s.filter !== 'none' || (s.backdropFilter || 'none') !== 'none' || /layout/.test(s.contain) || paints(s) ||
    /transform|translate|rotate|scale|perspective|filter/.test(s.willChange) || (s.containerType || 'normal') !== 'normal'
  // overflow on body goes to the viewport when html's is visible: body clips nothing then.
  const rootStyle = getComputedStyle(document.documentElement)
  const bodyToViewport = rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible'
  const inViewport = (x, y) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
  const out = []
  for (const el of parts) {
    const p = el.getBoundingClientRect()
    // The visible box so far, and what set each of its edges.
    const v = { top: -Infinity, bottom: Infinity, left: -Infinity, right: Infinity }
    const by = {}
    const edge = (side, value, why) => {
      const tighter = side === 'top' || side === 'left' ? value > v[side] : value < v[side]
      if (tighter) { v[side] = value; by[side] = why }
    }
    let sampled = null
    let pos = getComputedStyle(el).position
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a)
      const r = a.getBoundingClientRect()
      const pad = { left: r.left + a.clientLeft, top: r.top + a.clientTop, right: r.left + a.clientLeft + a.clientWidth, bottom: r.top + a.clientTop + a.clientHeight }
      // clip-path clips every descendant, whatever its containing block.
      if (s.clipPath && s.clipPath !== 'none') {
        const why = name(a) + ' (clip-path: ' + s.clipPath.slice(0, 40) + ')'
        const m = /^inset\\(([^)]*)\\)\\s*(border-box|padding-box)?$/.exec(s.clipPath)
        const t = m ? m[1].split(' round ')[0].trim().split(/\\s+/) : []
        const box = m && m[2] === 'padding-box' ? pad : r
        const len = (x, size) => (x.endsWith('%') ? (parseFloat(x) / 100) * size : x.endsWith('px') || x === '0' ? parseFloat(x) : NaN)
        const w = box.right - box.left
        const h = box.bottom - box.top
        const [T, R, B, L] = [t[0], t[1] ?? t[0], t[2] ?? t[0], t[3] ?? t[1] ?? t[0]].map((x, i) => (x === undefined ? NaN : len(x, i % 2 ? w : h)))
        if (m && [T, R, B, L].every(Number.isFinite)) {
          edge('top', box.top + T, why)
          edge('right', box.right - R, why)
          edge('bottom', box.bottom - B, why)
          edge('left', box.left + L, why)
        } else if (!sampled) {
          // Another shape: hit-test the part with and without the clip-path.
          const points = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]]
            .map(([fx, fy]) => [p.left + p.width * fx, p.top + p.height * fy]).filter(([x, y]) => inViewport(x, y))
          const hits = () => points.map(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && el.contains(hit) })
          const clipped = hits()
          const old = [a.style.getPropertyValue('clip-path'), a.style.getPropertyPriority('clip-path')]
          a.style.setProperty('clip-path', 'none', 'important')
          const free = hits()
          a.style.setProperty('clip-path', old[0], old[1])
          const lost = free.filter((f, i) => f && !clipped[i]).length
          if (lost) sampled = 'at ' + lost + ' of ' + points.length + ' points by ' + why
        }
      }
      // overflow and contain: paint only clip what the element's containing-block chain passes through.
      const contains = pos === 'fixed' ? holdsFixed(s) : pos === 'absolute' ? s.position !== 'static' || holdsFixed(s) : true
      if (!contains) continue
      pos = s.position
      if (a === document.body && bodyToViewport) continue
      // Per axis: overflow-x: hidden makes overflow-y auto, which scrolls.
      const x = hides(s.overflowX) || paints(s)
      const y = hides(s.overflowY) || paints(s)
      if (!x && !y) continue
      const why = name(a) + (hides(s.overflowX) || hides(s.overflowY) ? ' (overflow: ' + (y ? s.overflowY : s.overflowX) + ')' : ' (contain: paint)')
      if (y) { edge('top', pad.top, why); edge('bottom', pad.bottom, why) }
      if (x) { edge('left', pad.left, why); edge('right', pad.right, why) }
    }
    const lost = [
      ['top', v.top - p.top],
      ['bottom', p.bottom - v.bottom],
      ['left', v.left - p.left],
      ['right', p.right - v.right],
    ].filter(([, n]) => n > 1).map(([side, n]) => side + ' ' + Math.round(Math.min(n, side === 'top' || side === 'bottom' ? p.height : p.width)) + 'px by ' + by[side])
    if (sampled) lost.push(sampled)
    if (lost.length) out.push(label(el) + ' ' + lost.join(', '))
  }
  return out
}`

// Passed as a string: tsx adds __name helpers to functions, which don't exist in the page.
const MEASURE = `(() => {
  const cutOf = ${CUT}
  const rows = [{
    kind: 'page',
    button: '(page)',
    w: document.documentElement.scrollWidth,
    boxW: innerWidth,
    over: document.documentElement.scrollWidth > innerWidth,
    out: false,
    covered: false,
    cut: false,
  }]
  const buttons = document.querySelectorAll('[data-consent-banner] button, [data-consent-embed] button')
  for (const b of buttons) {
    const bb = b.getBoundingClientRect()
    if (!b.offsetParent || bb.width === 0) continue
    const box = (b.closest('[data-consent-embed]') || b.closest('.card-body') || b.closest('[data-consent-banner]')).getBoundingClientRect()
    rows.push({
      kind: 'button',
      button: (b.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40),
      w: Math.round(bb.width),
      boxW: Math.round(box.width),
      over: b.scrollWidth > b.clientWidth + 1,
      out: bb.right > box.right + 1 || bb.left < box.left - 1 || bb.right > innerWidth + 1 || bb.left < -1,
      covered: !!b.closest('[data-consent-banner]') && [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75]].some(([fx, fy]) => {
        const hit = document.elementFromPoint(bb.left + bb.width * fx, bb.top + bb.height * fy)
        return !hit || !b.contains(hit)
      }),
      ...(() => {
        // An embed button with the rest of its row: "Visa alltid" and the open link can wrap below it.
        const embed = b.closest('[data-consent-embed]')
        const parts = embed ? [b, embed.querySelector('[data-remember]')?.closest('label'), embed.querySelector('a[data-open]')] : [b]
        const cut = cutOf(parts.filter((el) => el && el.offsetParent))
        return cut.length ? { cut: true, cutAt: cut.join('; ') } : { cut: false }
      })(),
    })
  }
  return rows
})()`

// #115: every visible daisyUI control matching `sel`, with its border.
const BANNER_CONTROLS = '[data-consent-banner] .toggle, [data-consent-banner] .badge, [data-consent-banner] .checkbox'
// Only what daisyUI styles (`.checkbox`): a bare native checkbox has no CSS border by design, and a
// site without daisyUI is step 2's finding (#101).
const PLACEHOLDER_CONTROLS = '[data-consent-embed]:not([data-active]) [data-remember].checkbox'
const controls = (sel: string): string => `(() => {
  const rows = []
  for (const el of document.querySelectorAll(${JSON.stringify(sel)})) {
    const r = el.getBoundingClientRect()
    // Hidden (display: none, a hidden service row) is skipped; a collapsed one is measured.
    if (!el.offsetParent) continue
    const s = getComputedStyle(el)
    const kind = el.classList.contains('toggle') ? 'toggle' : el.classList.contains('badge') ? 'badge' : 'checkbox'
    // A stable name: the category or service the control belongs to (the badge: its own text).
    const owner = el.closest('[data-consent-service], [data-consent-category], [data-consent-embed]')
    const label = kind === 'badge'
      ? (el.textContent || '').trim().split(/\\s+/).join(' ')
      : owner ? (owner.getAttribute('data-consent-service') || owner.getAttribute('data-consent-category') || owner.getAttribute('data-consent-embed')) : ''
    const width = parseFloat(s.borderTopWidth) || 0
    rows.push({
      kind: 'control',
      button: (kind + ' ' + label).trim().slice(0, 60),
      w: Math.round(r.width),
      boxW: 0,
      over: false,
      out: false,
      covered: false,
      cut: false,
      h: Math.round(r.height),
      border: s.borderTopWidth + ' ' + s.borderTopStyle,
      bare: width === 0 || s.borderTopStyle === 'none' || s.borderTopStyle === 'hidden',
      tiny: kind === 'toggle' ? r.height < 12 || r.width < r.height * 1.4 : kind === 'checkbox' ? r.width < 12 || r.height < 12 : false,
    })
  }
  return rows
})()`

/**
 * Every path at every width, one fresh page each: a 'page' row (horizontal scroll), a row for
 * every visible banner and embed button, and a 'control' row for every visible daisyUI control in
 * the placeholders and, after opening it, the banner's settings view (#115).
 */
export async function checkClip(
  browser: Browser,
  base: string,
  paths: string[],
  widths: number[] = [320, 360, 375, 1280],
  opts: { stub?: boolean } = {},
): Promise<ClipResult[]> {
  const results: ClipResult[] = []
  for (const path of paths) {
    for (const width of widths) {
      const { context, page } = await freshPage(browser, opts.stub ?? true, { width, height: 800 })
      try {
        await gotoPage(page, base + path)
        await page.waitForTimeout(300)
        const rows = (await page.evaluate(MEASURE)) as Omit<ClipResult, 'path' | 'width' | 'clipped'>[]
        for (const r of rows) results.push({ path, width, ...r, clipped: r.over || r.out || r.covered || r.cut })
        // #115: the placeholders' controls in this view, then the settings view's (consent mode).
        type Control = Omit<ClipResult, 'path' | 'width' | 'clipped'>
        const found = (await page.evaluate(controls(PLACEHOLDER_CONTROLS))) as Control[]
        const settings = page.locator('[data-consent-banner] [data-consent-action="settings"]')
        if (await settings.isVisible().catch(() => false)) {
          // The button's own click, not Playwright's: a covered button (a site's call bar, reported
          // above as covered) would make a real click wait 30 s and throw (review of #140).
          await settings.evaluate((b) => (b as HTMLElement).click())
          await page.waitForTimeout(200)
          const inBanner = (await page.evaluate(controls(BANNER_CONTROLS))) as Control[]
          found.push(...inBanner)
          // The settings view always has a switch per category: none means it did not open or render.
          if (!inBanner.some((c) => c.button.startsWith('toggle')))
            found.push({ kind: 'control', button: 'toggle (none in the settings view)', w: 0, h: 0, boxW: 0, over: false, out: false, covered: false, cut: false, border: '-', bare: true })
        }
        for (const r of found) results.push({ path, width, ...r, clipped: r.bare === true || r.tiny === true })
      } finally {
        await context.close()
      }
    }
  }
  return results
}
