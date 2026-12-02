// Contrast (spec C3 step 6), ported from the pilot kit's contrast.ts. The page rasterises each
// computed colour through a canvas, because Chromium can serialise them as oklch(), oklab(… / a) or
// color(srgb …); the ratio is computed here with lib/colour.ts.
//
// Effective background: from the element up, every background colour until the first opaque one,
// composited outside-in. Text with alpha is composited over that. A background image on the way, or
// no opaque background at all (composited over the white canvas then), makes the row indeterminate:
// the ratio is still given, but it is not proof: such a row's `ok` is always false. DaisyUI's noise texture on buttons (an inline SVG
// feTurbulence at 20 % opacity) is decoration on top of the button colour and does not count.
//
// Gradients of colours are not images in that sense (a client footer is a linear-gradient of two
// brand blues). Their stops are read from the computed value (var() already resolved) and
// rasterised by the page. Each segment between two stops is searched for its worst point: on a grid,
// then refined around every local minimum. sRGB segments are interpolated here (premultiplied, as
// browsers paint them); any other space or hue method is mixed by the page itself with color-mix()
// in the same method. Several gradients that show (a client footer's faint radial glow on a dark linear
// gradient) are bounded instead: bottom-up, per channel, the lowest and highest value every layer can
// composite to, and the text against the worst point of that box (see boxWorst). Compositing and
// luminance are monotone per channel, so over sRGB layers the bound is never above the true worst
// point; a layer in another method relies on the sampled search for its mixes' extremes (the same
// search as one gradient's). Each fold but an opaque colour or an opaque sRGB gradient that covers
// the box is widened by one 8-bit level past rounding outward (see widen): stops are read back in 8
// bits and the page rounds what it paints. One gradient and plain colours give the worst point as
// read: exact for opaque text on opaque colours. A gradient is dithered per channel, a level off the
// mix between two stops (never outside their range), and translucent layers and text are rounded a
// level or two per channel (near 4.5, about 0.1 in the ratio). `ok` allows for
// that rounding, and for translucent text's, without moving the ratio shown (#96). A url(), a
// stop or mix the page does not resolve, or a prelude keyword the parser does not know stays
// indeterminate.
//
// Effects the colours do not show are indeterminate too: background-blend-mode, a background-clip or
// -origin other than border/padding/content-box (text), opacity on an element with a background or
// above it, mix-blend-mode, filter or backdrop-filter on the text or any ancestor, and a positioned
// ::before/::after with a background on the way (it may sit over the text; its box is not checked).
// Opacity on the text or a background-less wrapper is folded into the text colour instead.
//
// A faint positioned layer is composited instead (#122, a client footer's ruled texture: a repeating
// currentColor line at opacity 0.018): a ::before/::after over the text that paints colours only (its
// background colour and colour gradients; no url(), border, shadow, filter or blend) at opacity 0.2
// or less, on the element with the row's innermost background or one inside it, is a veil. Each
// colour it can paint (see veilColours), alpha × its opacity, is composited onto the measured
// background, and onto the text too unless a negative z-index in its own stacking context keeps it
// below; one that may be either is tried both ways, and not at all (its box may miss part of the
// text). The worst counts at every background point the search tries. Veils on one row adding up past
// 0.2, or a veil over several gradients, stay indeterminate.
import type { Browser, Page } from '@playwright/test'
import { luminance, type Rgb, wcagContrast } from '../lib/colour'
import { freshPage, open } from './requests'

type Rgba = [number, number, number, number] // 0..255, alpha too

/** 'banner': a banner button. 'links': PrivacyLinks text. 'placeholder': an unloaded embed's info text, Visa button, remember label or open link (#46). */
export type ContrastKind = 'banner' | 'links' | 'placeholder'

export interface RawContrast {
  kind: ContrastKind
  label: string
  /** Text colour as the canvas returns it. */
  fg: Rgba
  /** Background colours from the element outwards, up to and including the first opaque one. */
  layers: Rgba[]
  /** Computed background-image values (other than 'none') on the way to the first opaque background. */
  images: BgImage[]
  /** Product of the opacity of the text and of background-less wrappers below every background: it fades the text. */
  fade?: number
  /** Effects on the way that the colours do not show (background-blend-mode, filter, …). */
  effects?: string[]
  /** An opacity animation is still running on the text or an ancestor (a scroll-in fade). */
  animating?: boolean
  /** Faint positioned ::before/::after layers over the text, composited instead of indeterminate (#122). */
  veils?: RawVeil[]
  /**
   * Banner rows: the [data-consent-banner] element's own background (#106). A banner without an opaque
   * one shows whatever is behind it, which the ancestor walk cannot see (the body's white, a button's own colour).
   */
  banner?: { colour: Rgba; image: boolean }
  /** Stop and color-mix() strings as the page rasterised them; null when it is not a colour. Filled by measureContrast. */
  colours?: Record<string, Rgba | null>
}

/**
 * A positioned pseudo over the text that paints colours only (a background colour, colour gradients)
 * at opacity 0.2 or less, on an element with no background below it.
 */
export interface RawVeil {
  pseudo: '::before' | '::after'
  /** Its background-color as the canvas returns it. */
  colour: Rgba
  /** Its computed background-image ('none', or gradients), currentcolor replaced by its colour. */
  image: string
  opacity: number
  /** A negative z-index in its element's own stacking context: painted below the text, it veils the background only. */
  under: boolean
}

export interface BgImage {
  /** Computed background-image (one or more comma-separated layers, the first on top). */
  value: string
  /** Index into `layers` this image lies directly above: layers[at] is beneath it, layers[at - 1] on top. */
  at: number
  /** Computed background-size, -repeat and -position (comma lists, one per layer). */
  size: string
  repeat: string
  position: string
}

export interface ContrastRow {
  path?: string
  kind: ContrastKind
  /** The button's or link's text. */
  button: string
  ratio: number
  /**
   * ratio ≥ 4.5, still ≥ 4.5 after the page's 8-bit rounding (#96; the note says when only that fails),
   * and not indeterminate. An indeterminate row is never a pass, whatever its ratio.
   */
  ok: boolean
  fg: Rgb
  bg: Rgb
  indeterminate?: string
  /** How the ratio was found when it is not a plain colour, e.g. 'gradient, worst stop'. */
  note?: string
}

/** The evidence line verify and live print for a row. */
export const formatContrast = (r: ContrastRow): string =>
  `${r.path ?? ''} ${r.kind} "${r.button}" ${r.ratio.toFixed(2)}:1 ${r.ok ? 'ok' : 'FAIL'}${r.note ? ` (${r.note})` : ''}${r.indeterminate ? ` (indeterminate: ${r.indeterminate})` : ''}`

// Passed as a string: tsx adds __name helpers to functions, which don't exist in the page.
const MEASURE = `(() => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgba = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = 'rgba(0, 0, 0, 0)'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data] }
  const BOXES = ['border-box', 'padding-box', 'content-box']
  // filter: none, or only functions that change nothing (Tailwind leaves grayscale(0) and the like).
  const IDENTITY = /^(?:(?:grayscale|sepia|invert)\\(0%?\\)|(?:brightness|contrast|saturate|opacity)\\((?:1|100%)\\)|blur\\(0(?:px)?\\)|hue-rotate\\(0(?:deg)?\\))$/
  const noFilter = (f) => !f || f === 'none' || (f.replace(/[a-z-]+\\([^)]*\\)/g, '').trim() === '' && (f.match(/[a-z-]+\\([^)]*\\)/g) || []).every((x) => IDENTITY.test(x)))
  // A translation (or nothing): getBoundingClientRect is then still the box.
  const flat = (t) => t === 'none' || /^matrix\\(1, 0, 0, 1, [-\\d.e]+, [-\\d.e]+\\)$/.test(t)
  const px = (v) => (/^-?[\\d.]+(?:e-?\\d+)?px$/.test(v) ? parseFloat(v) : NaN)
  const opacityRunning = (e) => e.getAnimations().some((a) => (a.playState === 'running' || a.playState === 'pending') && a.effect && a.effect.getKeyframes().some((k) => 'opacity' in k))
  // transform, or Tailwind v4's individual translate/scale/rotate.
  const moved = (s) => s.transform !== 'none' || s.translate !== 'none' || s.scale !== 'none' || s.rotate !== 'none'
  const zoomed = (s) => !!s.zoom && s.zoom !== '1' && s.zoom !== 'normal'
  // Faint feTurbulence grain (a client site's body::after at opacity .055) is decoration: an SVG whose
  // every shape is drawn through a filter, on a pseudo at opacity 0.2 or less with nothing else.
  const NOISE_URL = /url\\("data:image\\/svg\\+xml,([^"]*feTurbulence[^"]*)"\\)/g
  const SHAPES = /<(?:rect|path|circle|ellipse|polygon|polyline|line|image|text|use)\\b[^>]*>/gi
  const filteredOnly = (payload) => {
    let svg
    try { svg = decodeURIComponent(payload) } catch { return false }
    const shapes = svg.match(SHAPES) || []
    return shapes.length > 0 && shapes.every((s) => /\\sfilter\\s*=/.test(s))
  }
  const shows = (c) => rgba(c)[3] > 0
  // What a positioned pseudo paints: 'none', 'box' (inside its border box), 'beyond' (a shadow or an
  // outline, which reach outside it), 'grain' or 'veil' (faint colours inside its box).
  const paintOf = (p) => {
    // Tailwind's resting shadow (0 0 #0000) paints nothing: only a shadow with a visible colour counts.
    if (p.boxShadow && p.boxShadow !== 'none' && !(p.boxShadow.match(/rgba?\\([^)]*\\)|#[0-9a-f]+|[a-z]+\\([^)]*\\)/gi) || ['#000']).every((c) => !shows(c))) return 'beyond'
    if (!noFilter(p.filter) || p.content !== '""') return 'beyond'
    if (p.backdropFilter && p.backdropFilter !== 'none') return 'box'
    if (p.outlineStyle !== 'none' && px(p.outlineWidth) > 0 && shows(p.outlineColor)) return 'beyond'
    const border = ['Top', 'Right', 'Bottom', 'Left'].some((side) => px(p['border' + side + 'Width']) > 0 && !/none|hidden/.test(p['border' + side + 'Style']) && shows(p['border' + side + 'Color']))
    if (border) return 'box'
    const image = p.backgroundImage
    const none = !image || image === 'none'
    // Faint colours only (#122, a client footer's ruled texture: a repeating currentColor line at
    // opacity 0.018): a background colour and colour gradients, no url(), no blend, opacity 0.2 or
    // less. Node composites each colour it can paint instead of giving up (see veilColours).
    const faint = Number(p.opacity) <= 0.2 && p.mixBlendMode === 'normal' && p.backgroundBlendMode.split(',').every((v) => v.trim() === 'normal')
    if (shows(p.backgroundColor)) return faint && (none || !/url\\(/i.test(image)) ? 'veil' : 'box'
    if (none) return 'none'
    if (faint && !/url\\(/i.test(image)) return 'veil'
    let grain = true
    const rest = image.replace(NOISE_URL, (_, payload) => { if (!filteredOnly(payload)) grain = false; return '' })
    if (rest.replace(/none|,|\\s/g, '') !== '') return 'box'
    return grain && Number(p.opacity) <= 0.2 ? 'grain' : 'box'
  }
  // Whether e's positioned ::before/::after paints over the text's box. Its box is computed only
  // when its containing block is known: e itself (positioned, not scrolled, and neither it nor an
  // ancestor scaled, rotated or zoomed) for absolute, the viewport for fixed (no ancestor that would
  // capture it); anything else counts. 'exempt': above the opaque layer with no z-index between,
  // where a negative z-index paints below that layer's in-flow background. 'below': a background has
  // been seen below e; 'negInner': an element between e and the text has a negative z-index.
  const pseudoOver = (e, pseudo, text, exempt, below, negInner) => {
    const p = getComputedStyle(e, pseudo)
    if (p.content === 'none' || p.content === 'normal' || !/absolute|fixed/.test(p.position)) return false
    // A pseudo switched off (a client site's modifier class) still computes position and background, but
    // paints nothing: display none, visibility hidden, or opacity 0 that no animation of it can change.
    if (p.display === 'none' || /hidden|collapse/.test(p.visibility)) return false
    if (Number(p.opacity) === 0 && !document.getAnimations().some((a) => a.effect && a.effect.target === e && a.effect.pseudoElement === pseudo)) return false
    if (exempt && parseInt(p.zIndex, 10) < 0) return false
    let paint = paintOf(p)
    if (paint === 'none') return false
    if (paint === 'grain') { grainSum += Number(p.opacity); return grainSum > 0.2 }
    const z = parseInt(p.zIndex, 10)
    // A veil is placed on top of the background the row measures, so nothing may lie between: no
    // background below e, no opacity animation that can lift it past 0.2, and a negative z-index only
    // in e's own stacking context (below e's in-flow content: the text, unless that sits in a
    // negative z-index of its own, then the veil may be over it).
    if (paint === 'veil' && (below || document.getAnimations().some((a) => a.effect && a.effect.target === e && a.effect.pseudoElement === pseudo && a.effect.getKeyframes().some((k) => 'opacity' in k)) || (z < 0 && !stacking(e)))) paint = 'box'
    if (paint === 'beyond') return true
    const hit = boxOver(e, p, text)
    if (paint === 'box' || hit !== true) return hit !== false
    veilSum += Number(p.opacity)
    veils.push({ pseudo, colour: rgba(p.backgroundColor), image: (p.backgroundImage || 'none').replace(/\\bcurrentcolor\\b/gi, p.color), opacity: Number(p.opacity), under: z < 0 && !negInner })
    return veilSum > 0.2
  }
  // Whether p (a positioned pseudo of e) has its box over the text: 'unknown' when the box is not known.
  const boxOver = (e, p, text) => {
    if (moved(p) || zoomed(p) || p.offsetPath !== 'none' || p.direction === 'rtl') return 'unknown'
    let x0, y0
    if (p.position === 'absolute') {
      const s = getComputedStyle(e)
      // display: contents has no box (its rect is 0,0), whatever its position says.
      if (s.position === 'static' || s.display === 'contents' || e.scrollTop || e.scrollLeft || (s.display === 'inline' && e.getClientRects().length > 1)) return 'unknown'
      for (let a = e; a; a = a.parentElement) {
        const t = getComputedStyle(a)
        if (!flat(t.transform) || t.scale !== 'none' || t.rotate !== 'none' || zoomed(t) || t.offsetPath !== 'none') return 'unknown'
      }
      const r = e.getBoundingClientRect()
      x0 = r.left + px(s.borderLeftWidth)
      y0 = r.top + px(s.borderTopWidth)
    } else {
      for (let a = e; a; a = a.parentElement) {
        const s = getComputedStyle(a)
        if (moved(s) || zoomed(s) || s.offsetPath !== 'none' || s.transformStyle === 'preserve-3d' || (s.filter && s.filter !== 'none') || s.perspective !== 'none' || (s.backdropFilter && s.backdropFilter !== 'none') || /paint|strict|content|layout/.test(s.contain) || (s.contentVisibility && s.contentVisibility !== 'visible') || /transform|translate|scale|rotate|offset|filter|perspective|contain/.test(s.willChange)) return 'unknown'
      }
      x0 = 0
      y0 = 0
    }
    const extra = (a, b, c, d) => (p.boxSizing === 'border-box' ? 0 : px(a) + px(b) + px(c) + px(d))
    const left = x0 + px(p.left) + px(p.marginLeft)
    const top = y0 + px(p.top) + px(p.marginTop)
    const w = px(p.width) + extra(p.paddingLeft, p.paddingRight, p.borderLeftWidth, p.borderRightWidth)
    const h = px(p.height) + extra(p.paddingTop, p.paddingBottom, p.borderTopWidth, p.borderBottomWidth)
    if (![left, top, w, h].every(Number.isFinite)) return 'unknown'
    const ix = Math.min(left + w, text.right) - Math.max(left, text.left)
    // A fixed box is over the text whenever the text is scrolled to it: any height will do.
    const iy = p.position === 'fixed' ? h : Math.min(top + h, text.bottom) - Math.max(top, text.top)
    return ix > 0 && iy > 0
  }
  // Genuine stacking contexts only; one this misses keeps a negative z-index veil indeterminate.
  const stacking = (e) => {
    const s = getComputedStyle(e)
    return e === document.documentElement || s.isolation === 'isolate' || /fixed|sticky/.test(s.position) || (s.position !== 'static' && s.zIndex !== 'auto') || Number(s.opacity) < 1 || moved(s) || (s.filter && s.filter !== 'none') || s.mixBlendMode !== 'normal' || (s.backdropFilter && s.backdropFilter !== 'none') || /paint|strict|content|layout/.test(s.contain)
  }
  let grainSum = 0
  let veilSum = 0
  let veils = []
  const layersOf = (el) => {
    grainSum = 0
    veilSum = 0
    veils = []
    const text = el.getBoundingClientRect()
    const layers = []
    const images = []
    const effects = []
    let fade = 1
    let animating = false
    let below = false // a background has been seen below this element
    let reached = false // the first opaque background is behind us
    let zSeen = false // a z-index on the opaque element or between it and the current element
    let negInner = false // a negative z-index on the text or between it and the current element
    for (let e = el; e; e = e.parentElement) {
      const style = getComputedStyle(e)
      const opacity = Number(style.opacity)
      if (opacityRunning(e)) animating = true
      if (style.mixBlendMode !== 'normal') effects.push('mix-blend-mode')
      if (!noFilter(style.filter)) effects.push('filter')
      for (const pseudo of ['::before', '::after']) if (pseudoOver(e, pseudo, text, reached && !zSeen, below, negInner)) effects.push('positioned ' + pseudo + ' with a background')
      if (style.position !== 'static' && parseInt(style.zIndex, 10) < 0) negInner = true
      if (reached && style.zIndex !== 'auto') zSeen = true
      if (reached) {
        if (opacity < 1) effects.push('opacity')
        continue
      }
      const image = style.backgroundImage && style.backgroundImage !== 'none'
      const c = rgba(style.backgroundColor)
      const has = image || c[3] > 0
      // Behind an opaque background of its own, the backdrop cannot reach the text.
      if (style.backdropFilter && style.backdropFilter !== 'none' && c[3] !== 255) effects.push('backdrop-filter')
      if (opacity < 1) {
        if (!below && !has) fade *= opacity
        else effects.push('opacity')
      }
      if (has && style.backgroundBlendMode.split(',').some((v) => v.trim() !== 'normal')) effects.push('background-blend-mode')
      if (has && [...style.backgroundClip.split(','), ...style.backgroundOrigin.split(',')].some((v) => !BOXES.includes(v.trim()))) effects.push('background-clip')
      if (image) images.push({ value: style.backgroundImage, at: layers.length, size: style.backgroundSize, repeat: style.backgroundRepeat, position: style.backgroundPosition })
      if (c[3] > 0) layers.push(c)
      if (has) below = true
      if (c[3] === 255) {
        reached = true
        zSeen = style.zIndex !== 'auto'
      }
    }
    return { layers, images, fade, animating, effects: [...new Set(effects)], ...(veils.length ? { veils } : {}) }
  }
  const visible = (e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0
  const own = (e) => {
    const s = getComputedStyle(e.closest('[data-consent-banner]'))
    return { colour: rgba(s.backgroundColor), image: !!s.backgroundImage && s.backgroundImage !== 'none' }
  }
  const row = (kind, e) => ({ kind, label: (e.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40), fg: rgba(getComputedStyle(e).color), ...layersOf(e), ...(kind === 'banner' ? { banner: own(e) } : {}) })
  return [
    ...[...document.querySelectorAll('[data-consent-banner] button')].filter(visible).map((e) => row('banner', e)),
    ...[...document.querySelectorAll('[data-privacy-links] button, [data-privacy-links] a')].filter(visible).map((e) => row('links', e)),
    // A dark theme that sets base-content but not base-200 leaves light text on the light
    // placeholder (a client site, about 1.2:1). Only embeds that have not loaded show one.
    ...[...document.querySelectorAll(['> div:first-child', '[data-load]', 'label', 'a[data-open]'].map((s) => '[data-consent-embed]:not([data-active]) [data-placeholder] ' + s).join(', '))].filter(visible).map((e) => row('placeholder', e)),
  ]
})()`

// Rasterises colour strings (color-mix() included) through a probe element's computed colour and
// the canvas; null for anything CSS does not take as a colour.
const RASTER = `((colours) => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const probe = document.createElement('span')
  probe.style.display = 'none'
  document.documentElement.appendChild(probe)
  const out = colours.map((c) => {
    if (!CSS.supports('color', c)) return null
    probe.style.color = ''
    probe.style.color = c
    if (!probe.style.color) return null
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = 'rgba(0, 0, 0, 0)'; ctx.fillStyle = getComputedStyle(probe).color; ctx.fillRect(0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  })
  probe.remove()
  return out
})`

// Finite animations (a Motion inView fade, not an infinite spinner) that are still running.
const BUSY = `document.getAnimations().filter((a) => (a.playState === 'running' || a.playState === 'pending') && a.effect && Number.isFinite(a.effect.getComputedTiming().endTime))`
const ANIMATION_TIMEOUT = 5000
/**
 * Until no finite animation runs, or the timeout: true when settled. An infinite animation (a
 * spinner) never counts, so it cannot hang a step. CSS and Web Animations only: a rAF-driven JS
 * animation (GSAP) is invisible to `document.getAnimations()`. Shared with the screenshots (#21).
 */
export const SETTLED = `new Promise((done) => {
  const t0 = performance.now()
  const tick = () => { const busy = ${BUSY}.length > 0; if (!busy || performance.now() - t0 > ${ANIMATION_TIMEOUT}) done(!busy); else setTimeout(tick, 100) }
  tick()
})`
/** Waits for the running finite animations to finish, or the timeout: true when they did. */
const FINISHED = `Promise.race([Promise.all(${BUSY}.map((a) => a.finished)).then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), ${ANIMATION_TIMEOUT}))])`

/** `top` over `below`, unrounded: the worst point of a gradient must not be rounded up past 4.5. */
const over = (top: Rgba, below: Rgb): Rgb => {
  const a = top[3] / 255
  const mix = (t: number, b: number) => a * t + (1 - a) * b
  return { r: mix(top[0], below.r), g: mix(top[1], below.g), b: mix(top[2], below.b) }
}
const round = (c: Rgb): Rgb => ({ r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) })

const WHITE: Rgb = { r: 255, g: 255, b: 255 }

const DAISY_NOISE = /url\("data:image\/svg\+xml[^"]*feTurbulence[^"]*"\)/g

/** A background-image that can change what is behind the text: anything but 'none' and DaisyUI's noise. */
export function coversBackground(backgroundImage: string): boolean {
  return backgroundImage.replace(DAISY_NOISE, '').replace(/none|,|\s/g, '') !== ''
}

/** Splits at commas (or whitespace) outside parentheses. */
function splitTop(s: string, sep: ',' | ' '): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (depth === 0 && (sep === ',' ? ch === ',' : /\s/.test(ch))) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const COLOUR_FN = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i
const LEGACY = /^(?:rgba?\(|hsla?\(|#|transparent$)/i
const isColour = (t: string) => COLOUR_FN.test(t) || /^#[0-9a-f]{3,8}$/i.test(t) || /^transparent$/i.test(t)
const POSITION = /^-?(?:\d+\.?\d*|\.\d+)(?:%|[a-z]+)?$|^calc\(/i
const PRELUDE = new Set(['to', 'left', 'right', 'top', 'bottom', 'center', 'circle', 'ellipse', 'closest-side', 'closest-corner', 'farthest-side', 'farthest-corner', 'at', 'from'])
const SPACES = new Set(['srgb', 'srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'lab', 'oklab', 'xyz', 'xyz-d50', 'xyz-d65', 'hsl', 'hwb', 'lch', 'oklch'])
const POLAR = new Set(['hsl', 'hwb', 'lch', 'oklch'])
const HUE = new Set(['shorter', 'longer', 'increasing', 'decreasing'])

/**
 * The colour stops of one computed gradient layer, in order, and its interpolation method when that
 * is not sRGB ('oklch', 'hsl longer hue'). Undefined for anything else (url(), image-set(),
 * currentcolor, a var() left unresolved, a keyword it does not know): the caller is then indeterminate.
 */
export function gradientStops(layer: string): { stops: string[]; method?: string } | undefined {
  const m = /^(?:repeating-)?(?:linear|radial|conic)-gradient\((.*)\)$/is.exec(layer.trim())
  if (!m) return undefined
  const args = splitTop(m[1]!, ',')
  const stops: string[] = []
  let method: string | undefined
  for (const [i, arg] of args.entries()) {
    const tokens = splitTop(arg, ' ')
    if (tokens.length && isColour(tokens[0]!)) {
      if (tokens.length > 3 || !tokens.slice(1).every((t) => POSITION.test(t))) return undefined
      stops.push(tokens[0]!)
    } else if (tokens.length === 1 && POSITION.test(tokens[0]!) && stops.length) {
      // A colour hint between two stops: it moves the midpoint, not the colours.
    } else if (i === 0) {
      // Direction, shape, size and position, and an interpolation method ("in hsl longer hue").
      for (let k = 0; k < tokens.length; k++) {
        const t = tokens[k]!.toLowerCase()
        if (t !== 'in') {
          if (!PRELUDE.has(t) && !POSITION.test(t)) return undefined
          continue
        }
        const space = tokens[k + 1]?.toLowerCase()
        if (method !== undefined || !space || !SPACES.has(space)) return undefined
        method = space
        k++
        const hue = tokens[k + 1]?.toLowerCase()
        if (hue && HUE.has(hue)) {
          if (!POLAR.has(space) || tokens[k + 2]?.toLowerCase() !== 'hue') return undefined
          method += ` ${hue} hue`
          k += 2
        }
      }
    } else return undefined
  }
  if (stops.length < 2) return undefined
  // Stops that are not all legacy sRGB colours interpolate in oklab by default (CSS Color 4).
  if (method === undefined && !stops.every((c) => LEGACY.test(c))) method = 'oklab'
  if (method === 'srgb') method = undefined
  return method ? { stops, method } : { stops }
}

/** Whether an image layer covers the whole box: it repeats, or is the box's size at its origin. */
const covers = (size: string, repeat: string, position: string) =>
  /^repeat(?: repeat)?$/.test(repeat) || (/^(?:auto(?: auto)?|cover|100% 100%)$/.test(size) && /^(?:0%(?: 0%)?|0px 0px)$/.test(position))

const pct = (n: number) => Number(n.toFixed(4))
/** The color-mix() the page resolves for a point t (0..1) between stops a and b. */
const mixKey = (method: string, a: string, b: string, t: number) => `color-mix(in ${method}, ${a} ${pct(100 - pct(t * 100))}%, ${b} ${pct(t * 100)}%)`

type Gradient = { stops: string[]; method?: string; covers: boolean }
type Entry = { kind: 'colour'; c: Rgba } | ({ kind: 'gradient' } & Gradient) | { kind: 'unknown' }

/** A row's background from the bottom up: colours and image layers in paint order. */
function entries(r: RawContrast): Entry[] {
  const imageLayers = (img: BgImage): Entry[] => {
    const sizes = splitTop(img.size, ',')
    const repeats = splitTop(img.repeat, ',')
    const positions = splitTop(img.position, ',')
    const nth = (xs: string[], i: number, d: string) => xs[i % Math.max(1, xs.length)] ?? d
    const es: Entry[] = []
    for (const [i, layer] of splitTop(img.value, ',').entries()) {
      if (!coversBackground(layer)) continue
      const g = gradientStops(layer)
      if (!g) es.push({ kind: 'unknown' })
      else es.push({ kind: 'gradient', ...g, covers: covers(nth(sizes, i, 'auto'), nth(repeats, i, 'repeat'), nth(positions, i, '0% 0%')) })
    }
    return es.reverse() // the first layer is painted on top
  }
  const out: Entry[] = []
  for (let i = r.layers.length; i >= 0; i--) {
    if (i < r.layers.length) out.push({ kind: 'colour', c: r.layers[i]! })
    // images[] runs inner to outer: at the same index, the outer element's image is painted first.
    for (const img of [...r.images].reverse()) if (img.at === i) out.push(...imageLayers(img))
  }
  return out
}

/** Opaque everywhere and covering the box; for a gradient, every stop opaque (any mix of them is too). */
const opaqueCover = (e: Entry, colours: RawContrast['colours']) =>
  e.kind === 'colour' ? e.c[3] === 255 : e.kind === 'gradient' && e.covers && e.stops.every((s) => colours?.[s]?.[3] === 255)

const GRID = 64
const REFINE = 32
const LEVELS = 2
const MINIMA = 8

/**
 * The minimum of f on [0, 1]: a grid, then two finer grids around each of the lowest local minima.
 * f returns undefined for a point it cannot evaluate yet (a mix the page has not resolved); the
 * search then stops at that level and returns undefined, having asked f for every point of it.
 */
function minimise(f: (t: number) => number | undefined): { t: number; v: number } | undefined {
  const grid = Array.from({ length: GRID + 1 }, (_, k) => k / GRID)
  const vals = grid.map(f)
  if (vals.some((v) => v === undefined)) return undefined
  const vs = vals as number[]
  let best = { t: 0, v: Infinity }
  for (const [k, v] of vs.entries()) if (v < best.v) best = { t: grid[k]!, v }
  const minima = vs
    .map((v, k) => ({ k, v }))
    .filter(({ k, v }) => v <= (vs[k - 1] ?? Infinity) && v <= (vs[k + 1] ?? Infinity))
    .sort((a, b) => a.v - b.v)
    .slice(0, MINIMA)
  let pending = false
  for (const { k } of minima) {
    let centre = grid[k]!
    let h = 1 / GRID
    for (let level = 0; level < LEVELS; level++) {
      const ts = Array.from({ length: REFINE + 1 }, (_, j) => Math.min(1, Math.max(0, centre - h + (2 * h * j) / REFINE)))
      const got = ts.map(f)
      if (got.some((v) => v === undefined)) {
        pending = true
        break
      }
      let j = 0
      for (let i = 1; i < got.length; i++) if (got[i]! < got[j]!) j = i
      centre = ts[j]!
      if (got[j]! < best.v) best = { t: centre, v: got[j]! }
      h = (2 * h) / REFINE
    }
  }
  return pending ? undefined : best
}

/** Premultiplied sRGB interpolation, as browsers paint a gradient without an `in` method. */
const lerpSrgb = (a: Rgba, b: Rgba, t: number): Rgba => {
  const alpha = a[3] + (b[3] - a[3]) * t
  const ch = (j: number) => (alpha === 0 ? 0 : (a[j]! * a[3] + (b[j]! * b[3] - a[j]! * a[3]) * t) / alpha)
  return [ch(0), ch(1), ch(2), alpha]
}

/** Source-over of two colours with alpha (0..255), unrounded. */
const overRgba = (top: Rgba, below: Rgba): Rgba => {
  const [at, ab] = [top[3] / 255, below[3] / 255]
  const a = at + ab * (1 - at)
  const ch = (j: number) => (a === 0 ? 0 : (top[j]! * at + below[j]! * ab * (1 - at)) / a)
  return [ch(0), ch(1), ch(2), a * 255]
}

const VEIL_STEPS = 8

/**
 * Every colour a faint layer can paint, with alpha × its opacity: each point of each gradient (every
 * stop and 7 points between each pair: sRGB mixed here, any other method by the page) composited over
 * the layers below it and its background colour. 'unknown' for a layer that is not a colour gradient;
 * undefined while a colour is unresolved (every colour it needs is asked for all the same). At 0.2 or
 * less a mix between the sampled points is a fraction of a level from them.
 */
export function veilColours(v: RawVeil, colour: (s: string) => Rgba | undefined): Rgba[] | 'unknown' | undefined {
  let paints: Rgba[] = [v.colour]
  let pending = false
  for (const layer of splitTop(v.image, ',').reverse()) {
    if (layer === 'none') continue
    const g = gradientStops(layer)
    if (!g) return 'unknown'
    const stops = g.stops.map(colour)
    if (stops.some((c) => c === undefined)) {
      pending = true
      continue
    }
    const cs = stops as Rgba[]
    const points: Rgba[] = []
    for (let i = 1; i < cs.length; i++)
      for (let k = 0; k <= VEIL_STEPS; k++) {
        const t = k / VEIL_STEPS
        const c = !g.method || k === 0 || k === VEIL_STEPS ? lerpSrgb(cs[i - 1]!, cs[i]!, t) : colour(mixKey(g.method, g.stops[i - 1]!, g.stops[i]!, t))
        if (c) points.push(c)
        else pending = true
      }
    paints = points.flatMap((p) => paints.map((b) => overRgba(p, b)))
    paints = [...new Map(paints.map((c) => [c.map((x) => x.toFixed(6)).join(), c])).values()]
  }
  return pending ? undefined : paints.map((c) => [c[0], c[1], c[2], c[3] * v.opacity] as Rgba)
}

/** Per channel, the lowest and highest value a background can take (unrounded). */
type Box = { lo: Rgb; hi: Rgb }
const CHANNELS = ['r', 'g', 'b'] as const
const boxOf = (f: (k: (typeof CHANNELS)[number]) => [number, number]): Box => {
  const [r, g, b] = CHANNELS.map(f) as [[number, number], [number, number], [number, number]]
  return { lo: { r: r[0], g: g[0], b: b[0] }, hi: { r: r[1], g: g[1], b: b[1] } }
}
const union = (xs: Box[]): Box => boxOf((k) => [Math.min(...xs.map((x) => x.lo[k])), Math.max(...xs.map((x) => x.hi[k]))])
/** `top` over every colour of the box: source-over is monotone in the colour below, per channel. */
const overBox = (top: Rgba, below: Box): Box => ({ lo: over(top, below.lo), hi: over(top, below.hi) })
/**
 * The box rounded outward to whole 8-bit levels and widened by `margin` more, clamped to 0..255. The
 * colours are read back from the canvas in 8 bits (alpha 0.15 comes back as 38/255 = 0.149), and the
 * page rounds every layer it paints, so a painted pixel can lie a level outside the unrounded box.
 * Margin 0 leaves the box as it is (a test checks the fold maths alone that way).
 */
const widen = (b: Box, margin: number): Box =>
  margin ? boxOf((k) => [Math.max(0, Math.floor(b.lo[k]) - margin), Math.min(255, Math.ceil(b.hi[k]) + margin)]) : b

/**
 * What one gradient layer can show over `below`. sRGB: composited over a fixed colour, a premultiplied
 * sRGB mix is linear between the composites of its two stops, so the stops are the extremes. Any
 * other method: the page's mixes are searched, per channel, for the premultiplied colour's and the
 * alpha's extremes, which bound the composite independently of `below`. Undefined while a colour is
 * unresolved; every colour it needs is asked for all the same.
 */
function gradientBox(g: Gradient, below: Box, colour: (s: string) => Rgba | undefined): Box | undefined {
  const stops = g.stops.map(colour)
  if (stops.some((c) => c === undefined)) return undefined
  const cs = stops as Rgba[]
  let boxes: Box[]
  if (!g.method) boxes = cs.map((c) => overBox(c, below))
  else {
    const method = g.method
    boxes = []
    let pending = false
    for (let i = 1; i < g.stops.length; i++) {
      const at = (t: number): Rgba | undefined => (t === 0 ? cs[i - 1] : t === 1 ? cs[i] : colour(mixKey(method, g.stops[i - 1]!, g.stops[i]!, t)))
      // Premultiplied channel j (0..2) or alpha (3), 0..1, with sign s: minimised for both signs.
      const extreme = (j: number, s: 1 | -1) =>
        minimise((t) => {
          const c = at(t)
          return c && (s * (j === 3 ? c[3] : (c[j]! * c[3]) / 255)) / 255
        })
      const ext = [0, 1, 2, 3].map((j) => [extreme(j, 1), extreme(j, -1)] as const)
      if (ext.some(([mn, mx]) => !mn || !mx)) {
        pending = true
        continue
      }
      const [aMin, aMax] = [ext[3]![0]!.v, -ext[3]![1]!.v]
      boxes.push(
        boxOf((k) => {
          const j = CHANNELS.indexOf(k)
          const [pMin, pMax] = [ext[j]![0]!.v * 255, -ext[j]![1]!.v * 255]
          return [Math.max(0, pMin + (1 - aMax) * below.lo[k]), Math.min(255, pMax + (1 - aMin) * below.hi[k])]
        }),
      )
    }
    if (pending) return undefined
  }
  // A layer that may not cover the box leaves the colour below showing somewhere.
  return union(g.covers ? boxes : [...boxes, below])
}

const SLICES = 16

/**
 * The lowest ratio text `fg` can have over any background in the box, and the corner where that bound
 * is reached. For each sub-box, the text and background luminances lie between their values at its
 * low and high corners (compositing and luminance are monotone per channel); separated ranges give a
 * lower bound, overlapping ones give 1. Opaque text has one luminance, so the whole box is exact;
 * translucent text follows the background, so the box is sliced to keep the bound tight.
 */
function boxWorst(fg: Rgba, box: Box, textMargin = 0): { bg: Rgb; ratio: number } {
  const n = fg[3] === 255 ? 1 : SLICES
  const cuts = (k: (typeof CHANNELS)[number]) => Array.from({ length: n + 1 }, (_, i) => box.lo[k] + ((box.hi[k] - box.lo[k]) * i) / n)
  const [rs, gs, bs] = CHANNELS.map(cuts) as [number[], number[], number[]]
  let worst = { bg: box.hi, ratio: Infinity }
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++)
      for (let k = 0; k < n; k++) {
        const lo = { r: rs[i]!, g: gs[j]!, b: bs[k]! }
        const hi = { r: rs[i + 1]!, g: gs[j + 1]!, b: bs[k + 1]! }
        const [bgLo, bgHi] = [luminance(lo), luminance(hi)]
        const text = widen({ lo: over(fg, lo), hi: over(fg, hi) }, textMargin)
        const [fgLo, fgHi] = [luminance(text.lo), luminance(text.hi)]
        // Overlapping: the corner nearer the text in luminance is shown.
        const found =
          fgLo > bgHi
            ? { bg: hi, ratio: (fgLo + 0.05) / (bgHi + 0.05) }
            : bgLo > fgHi
              ? { bg: lo, ratio: (bgLo + 0.05) / (fgHi + 0.05) }
              : { bg: Math.abs(fgLo - bgLo) <= Math.abs(fgHi - bgHi) ? lo : hi, ratio: 1 }
        if (found.ratio < worst.ratio) worst = found
      }
  return worst
}

interface Evaluated {
  row: ContrastRow
  /** Colour strings the page still has to resolve before this row can be measured. */
  missing: string[]
}

/**
 * `margin`: 8-bit levels each rounding the page does is allowed for (see widen): each fold of several
 * gradients, each translucent layer or gradient under one, and translucent text's blend.
 */
export interface ContrastOptions {
  margin?: number
}

function evaluate(r: RawContrast, { margin = 1 }: ContrastOptions = {}): Evaluated {
  const missing = new Set<string>()
  const colour = (s: string): Rgba | undefined => {
    const c = r.colours?.[s]
    if (c === undefined) missing.add(s)
    return c ?? undefined
  }
  const fgBase: Rgba = [r.fg[0], r.fg[1], r.fg[2], r.fg[3] * (r.fade ?? 1)]
  let unresolved = false
  // Faint layers (#122): what each can paint; one that is not colours stays an effect, as before.
  const veils: { v: RawVeil; cs: Rgba[] }[] = []
  const veilEffects: string[] = []
  for (const v of r.veils ?? []) {
    const cs = veilColours(v, colour)
    if (cs === 'unknown') veilEffects.push(`positioned ${v.pseudo} with a background`)
    else if (cs === undefined) unresolved = true
    else veils.push({ v, cs })
  }
  type Pick = { c: Rgba; under: boolean } | undefined
  type Look = { bg: Rgb; fg: Rgb; ratio: number }
  // Veils below the text over the background, the text, then veils over both.
  const look = (bg: Rgb, picks: Pick[]): Look => {
    let b = bg
    for (const p of picks) if (p?.under) b = over(p.c, b)
    let fg = over(fgBase, b)
    for (const p of picks)
      if (p && !p.under) {
        b = over(p.c, b)
        fg = over(p.c, fg)
      }
    return { bg: b, fg, ratio: wcagContrast(fg, b) }
  }
  // The worst colour of each veil in turn, given the ones before it (or none: it may miss the text).
  const veiled = (bg: Rgb): Look => {
    const picks: Pick[] = []
    let worst = look(bg, picks)
    for (const { v, cs } of veils) {
      let pick: Pick
      for (const c of cs)
        for (const under of v.under ? [true] : [true, false]) {
          const l = look(bg, [...picks, { c, under }])
          if (l.ratio < worst.ratio) [worst, pick] = [l, { c, under }]
        }
      picks.push(pick)
    }
    return worst
  }
  const es = entries(r)
  // Everything beneath the topmost opaque layer that covers the box is hidden.
  let start = es.length - 1
  while (start >= 0 && !opaqueCover(es[start]!, r.colours)) start--
  const opaque = start >= 0
  const shown = es.slice(Math.max(0, start))
  const gradients = shown.filter((e) => e.kind === 'gradient')
  const unknown = shown.some((e) => e.kind === 'unknown')
  // Colours beneath the (single) gradient, composited, and the colour layers above it.
  const gi = shown.findIndex((e) => e.kind === 'gradient')
  const colours = (es: Entry[]) => es.filter((e): e is { kind: 'colour'; c: Rgba } => e.kind === 'colour')
  let beneath = WHITE
  for (const e of colours(gi < 0 ? shown : shown.slice(0, gi))) beneath = over(e.c, beneath)
  const above = gi < 0 ? [] : colours(shown.slice(gi + 1))
  const withAbove = (bg: Rgb) => above.reduce((b, e) => over(e.c, b), bg)
  const ratioOn = (bg: Rgb) => veiled(bg).ratio

  type Worst = { bg: Rgb; ratio: number; stop: boolean }
  let worst: Worst = { bg: withAbove(beneath), ratio: ratioOn(withAbove(beneath)), stop: true }
  const g = gradients.length === 1 ? (gradients[0] as { kind: 'gradient' } & Gradient) : undefined
  if (g) {
    const stops = g.stops.map(colour)
    if (stops.some((c) => c === undefined)) unresolved = true
    else {
      const bgOf = (c: Rgba) => withAbove(over(c, beneath))
      const found: Worst[] = []
      for (let i = 1; i < g.stops.length; i++) {
        const [a, b] = [stops[i - 1]!, stops[i]!]
        const at = (t: number): Rgba | undefined =>
          !g.method || t === 0 || t === 1 ? (t === 0 ? a : t === 1 ? b : lerpSrgb(a, b, t)) : colour(mixKey(g.method, g.stops[i - 1]!, g.stops[i]!, t))
        const min = minimise((t) => {
          const c = at(t)
          return c && ratioOn(bgOf(c))
        })
        if (!min) unresolved = true
        else found.push({ bg: bgOf(at(min.t)!), ratio: min.v, stop: min.t === 0 || min.t === 1 })
      }
      if (!g.covers) found.push(worst)
      worst = found.reduce((w, x) => (x.ratio < w.ratio - 1e-9 || (Math.abs(x.ratio - w.ratio) <= 1e-9 && x.stop && !w.stop) ? x : w), {
        bg: WHITE,
        ratio: Infinity,
        stop: true,
      })
      if (!Number.isFinite(worst.ratio)) worst = { bg: withAbove(beneath), ratio: ratioOn(withAbove(beneath)), stop: true }
    }
  }
  // Several gradients: every layer bottom-up over the box of what lies below it, from white as above.
  const methods = new Set<string>()
  // An opaque colour or an opaque sRGB gradient that covers the box paints exactly the 8-bit values
  // read back, and nothing outside its stops; every other layer the page composites and rounds.
  const exact = (e: Entry) => opaqueCover(e, r.colours) && !(e.kind === 'gradient' && e.method)
  let box: Box = { lo: WHITE, hi: WHITE }
  if (gradients.length > 1) {
    // Each fold is widened by a level (see widen), except an exact one.
    for (const e of shown) {
      if (e.kind === 'colour') box = exact(e) ? overBox(e.c, box) : widen(overBox(e.c, box), margin)
      else if (e.kind === 'gradient') {
        if (e.method) methods.add(e.method)
        const next = gradientBox(e, box, colour)
        if (next) box = exact(e) ? next : widen(next, margin)
        else unresolved = true // keep going: the layers above still ask for their colours
      }
    }
    if (!unresolved) worst = { ...boxWorst(fgBase, box), stop: true }
  }
  // A veil over several gradients is not folded into their bound: indeterminate, as before #122.
  if (gradients.length > 1) for (const { v } of veils) veilEffects.push(`positioned ${v.pseudo} with a background`)
  const effects = [...new Set([...(r.effects ?? []), ...veilEffects])]
  const indeterminate = r.animating
    ? 'animation not settled'
    : r.banner && r.banner.colour[3] !== 255 && !r.banner.image
    ? 'the banner has no opaque background of its own: what is behind it shows through'
    : effects.length
    ? `effect on the text or its background: ${effects.join(', ')}`
    : unknown
      ? 'background image behind the text'
      : unresolved
        ? 'gradient colour the page did not resolve'
        : !opaque
          ? 'no opaque background; composited over white'
          : undefined
  // ok allows for the page's 8-bit rounding (#96); the ratio and colours stay the worst point as read.
  // The page rounds each translucent layer it composites, and translucent text once more, so a painted
  // pixel can lie a level per such layer past that point. Chromium also dithers a gradient per channel,
  // so even an opaque sRGB one paints a level off the mix between its stops (#97 review). One gradient
  // and plain colours: the point widened by a level per translucent layer and one for the gradient.
  // Several gradients: the box is widened already (dither never leaves the stops' range); only the
  // text's own rounding is added.
  const softText = fgBase[3] < 255
  // The text and background the worst point shows, veils included.
  const shownAt = gradients.length > 1 ? { bg: worst.bg, fg: over(fgBase, worst.bg) } : veiled(worst.bg)
  let painted = worst.ratio
  if (!indeterminate && worst.ratio >= 4.5) {
    if (gradients.length > 1) {
      if (softText) painted = boxWorst(fgBase, box, margin).ratio
    } else {
      const layers = shown.filter((e) => e.kind === 'colour' && e.c[3] > 0 && e.c[3] < 255).length + (g ? 1 : 0)
      if (veils.length) {
        // Each veil is one more translucent layer the page rounds, on the background and on the text.
        let around: Box = { lo: shownAt.bg, hi: shownAt.bg }
        for (let i = 0; i < layers + veils.length; i++) around = widen(around, margin)
        painted = boxWorst([shownAt.fg.r, shownAt.fg.g, shownAt.fg.b, 255], around, margin).ratio
      } else if (layers || softText) {
        let around: Box = { lo: worst.bg, hi: worst.bg }
        for (let i = 0; i < layers; i++) around = widen(around, margin)
        painted = boxWorst(fgBase, around, softText ? margin : 0).ratio
      }
    }
  }
  const marginal = painted < 4.5 && worst.ratio >= 4.5 ? 'within the 8-bit margin of 4.5' : undefined
  const note =
    [
      unresolved
        ? undefined
        : g
          ? `gradient, ${worst.stop ? 'worst stop' : 'worst point between stops'}${g.method ? `; interpolated in ${g.method}` : ''}`
          : gradients.length > 1
            ? `${gradients.length} gradients, bound over all stops${methods.size ? `; points between stops sampled in ${[...methods].join(', ')}` : ''}`
            : undefined,
      veils.length && !veilEffects.length ? `faint ${[...new Set(veils.map(({ v }) => v.pseudo))].join(' and ')} layer${veils.length > 1 ? 's' : ''}, worst point` : undefined,
      marginal,
    ]
      .filter(Boolean)
      .join('; ') || undefined
  const row: ContrastRow = {
    kind: r.kind,
    button: r.label,
    ratio: worst.ratio,
    ok: worst.ratio >= 4.5 && painted >= 4.5 && !indeterminate,
    fg: round(shownAt.fg),
    bg: round(shownAt.bg),
    ...(indeterminate ? { indeterminate } : {}),
    ...(note ? { note } : {}),
  }
  return { row, missing: [...missing] }
}

/** Pure: composites the page's raw colours and computes the WCAG ratio for each row. */
export function contrastRows(raw: RawContrast[], opts: ContrastOptions = {}): ContrastRow[] {
  return raw.map((r) => evaluate(r, opts).row)
}

/** The stop and color-mix() strings the rows still need the page to resolve. */
export function pendingColours(raw: RawContrast[]): string[] {
  return [...new Set(raw.flatMap((r) => evaluate(r).missing))]
}

/** Banner buttons, PrivacyLinks text and unloaded embed placeholders on the page as it is now. */
export async function measureContrast(page: Pick<Page, 'evaluate'>, opts: ContrastOptions = {}): Promise<ContrastRow[]> {
  let raw = (await page.evaluate(MEASURE)) as RawContrast[]
  // A scroll-in fade still running on the way: wait for it once, then read again.
  if (raw.some((r) => r.animating)) {
    await page.evaluate(FINISHED)
    raw = (await page.evaluate(MEASURE)) as RawContrast[]
  }
  const colours: Record<string, Rgba | null> = {}
  for (const r of raw) r.colours = colours
  // Stops first, then the grid and each refinement level of any non-sRGB segment: a few rounds.
  for (let round = 0; round < 6; round++) {
    const wanted = pendingColours(raw)
    if (!wanted.length) break
    const got = (await page.evaluate(`${RASTER}(${JSON.stringify(wanted)})`)) as (Rgba | null)[]
    for (const [i, c] of wanted.entries()) colours[c] = got[i] ?? null
  }
  return contrastRows(raw, opts)
}

/**
 * Opens each path (default '/') in a fresh context and measures the visible banner buttons, the
 * PrivacyLinks text and any embed placeholder against their effective backgrounds. Step 6 wants
 * every ratio ≥ 4.5.
 */
export async function checkContrast(
  browser: Browser,
  base: string,
  paths: string[] = ['/'],
  opts: { stub?: boolean } = {},
): Promise<ContrastRow[]> {
  const rows: ContrastRow[] = []
  for (const path of paths) {
    const { context, page } = await freshPage(browser, opts.stub ?? true)
    try {
      // Scrolled through and back, as the request check does: the starter's [data-animate] is
      // opacity 0 until Motion's inView fades it in, and ~25 sites wrap an embed in one.
      await open(page, base, path)
      // DaisyUI buttons animate colour changes; read the settled value. A constructed sheet, not a
      // <style>: a strict style-src CSP refuses an injected <style> and the step threw (#102).
      await page.evaluate(() => {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync('* { transition: none !important }')
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
      })
      await page.waitForTimeout(300)
      await page.evaluate(SETTLED)
      for (const row of await measureContrast(page)) rows.push({ path, ...row })
    } finally {
      await context.close()
    }
  }
  return rows
}
