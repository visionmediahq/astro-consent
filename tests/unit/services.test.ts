import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { CATEGORIES, SERVICES, SERVICE_SLUGS, generateServicesJson, isCategory, matchesRegistry, serviceText, srcMatchesService } from '../../src/services'

test('CATEGORIES is necessary, external, statistics, marketing in that order', () => {
  expect([...CATEGORIES]).toEqual(['necessary', 'external', 'statistics', 'marketing'])
})

test('every service has a non-necessary category, a vendor, a Swedish description and at least one match pattern', () => {
  for (const service of Object.values(SERVICES)) {
    expect(['external', 'statistics', 'marketing']).toContain(service.category)
    expect(service.name).not.toBe('')
    expect(service.vendor).not.toBe('')
    expect(service.description_sv).not.toBe('')
    expect(service.match.length).toBeGreaterThan(0)
  }
})

test('no match pattern is a bare google.com, www.google.com, googleapis.com, gstatic.com or facebook.com', () => {
  const bare = ['google.com', 'www.google.com', 'googleapis.com', 'gstatic.com', 'facebook.com']
  for (const service of Object.values(SERVICES)) {
    for (const pattern of service.match) expect(bare).not.toContain(pattern)
  }
})

test('isCategory is true for the four categories and false for service slugs', () => {
  for (const category of CATEGORIES) expect(isCategory(category)).toBe(true)
  for (const slug of Object.keys(SERVICES)) expect(isCategory(slug)).toBe(false)
})

// #107: an embed's src must belong to its service, judged by the host, not by a substring.
test('srcMatchesService accepts the embed URLs client sites use', () => {
  for (const url of [
    'https://www.google.com/maps/embed?pb=!1m18',
    'https://maps.google.com/maps?q=Storgatan%201&output=embed',
    'https://www.google.com/maps?q=x&output=embed',
    '//www.google.com/maps/embed?pb=1',
    'https://maps.google.se/maps?q=x&output=embed',
    'HTTPS://WWW.GOOGLE.COM/maps/embed?pb=1',
    'https://www.google.com./maps/embed?pb=1',
    'https://maps.googleapis.com/maps/embed/v1/place?q=x',
  ])
    expect(srcMatchesService(url, 'google-maps'), url).toBe(true)
  expect(srcMatchesService('https://calendar.google.com/calendar/embed?src=x', 'google-calendar')).toBe(true)
})

test('srcMatchesService refuses look-alikes of the calendar and widget hosts too', () => {
  expect(srcMatchesService('https://evil.io/.calendar.google.com', 'google-calendar')).toBe(false)
  expect(srcMatchesService('https://calendar.google.com.evil.io/', 'google-calendar')).toBe(false)
  expect(srcMatchesService('https://evil.io/.elfsight.com', 'elfsight')).toBe(false)
  expect(srcMatchesService('https://apps.elfsight.com/p/x', 'elfsight')).toBe(true)
})

// #170: an editor pastes whichever YouTube URL they have; every form belongs to youtube.
test('srcMatchesService accepts the YouTube hosts', () => {
  for (const url of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com/watch?v=dQw4w9WgXcQ',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/embed/dQw4w9WgXcQ',
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
  ])
    expect(srcMatchesService(url, 'youtube'), url).toBe(true)
  for (const url of [
    'https://evil.io/youtube.com/embed/dQw4w9WgXcQ',
    'https://youtube.com.evil.io/embed/dQw4w9WgXcQ',
    'https://notyoutube.com/watch?v=dQw4w9WgXcQ',
    'https://example.com/embed/dQw4w9WgXcQ',
  ])
    expect(srcMatchesService(url, 'youtube'), url).toBe(false)
  expect(srcMatchesService('https://www.youtube.com/embed/dQw4w9WgXcQ', 'google-maps')).toBe(false)
})

test('matchesRegistry classifies YouTube player, image and video hosts as youtube', () => {
  for (const url of [
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    'https://rr1---sn-abc.googlevideo.com/videoplayback',
    'https://youtu.be/dQw4w9WgXcQ',
  ])
    expect(matchesRegistry(url), url).toBe('youtube')
})

test('srcMatchesService refuses another host, a look-alike host, a host-less src, and another service', () => {
  for (const url of [
    'https://example.org/map',
    'https://evil.example/?u=https://www.google.com/maps/embed',
    'https://evil.example/google.com/maps',
    'https://evilgoogle.com/maps/embed',
    'https://www.google.com.evil.io/maps/embed',
    'https://www.google.com/search?q=maps',
    // Review of #141: a pattern after a dot in the path, or a look-alike host around it.
    'https://evil.example/a.google.com/maps',
    'https://evil.example/x.maps.googleapis.com',
    'https://evil.io/.maps.gstatic.com',
    'https://maps.google.evil.io/x',
    'https://x.maps.google.attacker.com/',
    'https://www.google.com.evil.io/x.google.com/maps',
    'https://maps.google.com.evil.io/maps',
    'https://calendar.google.com/calendar/embed?src=x',
    '/karta.html',
    'javascript:alert(1)',
    'inte en adress',
    '',
  ])
    expect(srcMatchesService(url, 'google-maps'), url).toBe(false)
})

test('matchesRegistry classifies known URLs', () => {
  expect(matchesRegistry('https://www.google.com/maps/embed?pb=1')).toBe('google-maps')
  expect(matchesRegistry('https://maps.google.com/maps?q=x&output=embed')).toBe('google-maps')
  expect(matchesRegistry('https://maps.googleapis.com/maps/api/js?key=x')).toBe('google-maps')
  expect(matchesRegistry('https://www.googletagmanager.com/gtag/js?id=G-1')).toBe('google-analytics')
  expect(matchesRegistry('https://googleads.g.doubleclick.net/pagead/x')).toBe('google-ads')
  expect(matchesRegistry('https://connect.facebook.net/en_US/fbevents.js')).toBe('meta-pixel')
  expect(matchesRegistry('https://www.facebook.com/tr?id=1')).toBe('meta-pixel')
  expect(matchesRegistry('https://calendar.google.com/calendar/embed?src=x&ctz=Europe%2FStockholm')).toBe('google-calendar')
  expect(matchesRegistry('https://elfsightcdn.com/platform.js')).toBe('elfsight')
  expect(matchesRegistry('https://core.service.elfsight.com/p/boot/?w=abc')).toBe('elfsight')
  expect(matchesRegistry('https://apps.elfsight.com/p/platform.js')).toBe('elfsight')
})

test('matchesRegistry leaves Instagram and Facebook image hosts alone', () => {
  expect(matchesRegistry('https://scontent.cdninstagram.com/v/t51/x.jpg')).toBeNull()
  expect(matchesRegistry('https://scontent-arn2-1.xx.fbcdn.net/v/t51/x.jpg')).toBeNull()
})

test('matchesRegistry ignores fonts, recaptcha, umami, plain facebook links and first-party', () => {
  const urls = [
    'https://fonts.googleapis.com/css2?family=Inter',
    'https://www.google.com/recaptcha/api.js',
    'https://www.gstatic.com/recaptcha/releases/x.js',
    'https://analytics.visionmedia.io/script.js',
    'https://www.facebook.com/visionmedia',
    'https://kund.se/kontakt',
  ]
  for (const url of urls) expect(matchesRegistry(url)).toBeNull()
})

test('services.json on disk equals the generated output', () => {
  const onDisk = JSON.parse(readFileSync(new URL('../../services.json', import.meta.url), 'utf8'))
  expect(onDisk).toEqual(generateServicesJson())
})

test('every service has an English description', () => {
  for (const service of Object.values(SERVICES)) expect(service.description_en?.trim()).toBeTruthy()
})

test('serviceText returns English names, falling back to name', () => {
  expect(serviceText('google-calendar', 'en').name).toBe('Google Calendar')
  expect(serviceText('meta-pixel', 'en').name).toBe('Meta Pixel')
  expect(serviceText('google-maps', 'en').name).toBe('Google Maps')
})

test('serviceText in Swedish returns name and description_sv', () => {
  for (const slug of SERVICE_SLUGS) {
    expect(serviceText(slug, 'sv')).toEqual({ name: SERVICES[slug].name, description: SERVICES[slug].description_sv })
    expect(serviceText(slug, 'en').description).toBe(SERVICES[slug].description_en)
  }
})

// The Facebook Page Plugin is an iframe on facebook.com/plugins/. A link to a Facebook page, and the
// Meta Pixel's hosts, are not it: a footer link must stay unflagged and the pixel stays meta-pixel's.
test('facebook-page matches only the Page Plugin, never a page link or the Meta Pixel', () => {
  for (const url of [
    'https://www.facebook.com/plugins/page.php?href=https%3A%2F%2Fwww.facebook.com%2Fdemo%2F&tabs=timeline',
    'https://web.facebook.com/plugins/page.php?href=x',
  ]) {
    expect(matchesRegistry(url), url).toBe('facebook-page')
    expect(srcMatchesService(url, 'facebook-page'), url).toBe(true)
  }
  for (const url of [
    'https://www.facebook.com/demobadet/',
    'https://facebook.com/',
    'https://www.facebook.com/plugins',
    'https://www.facebook.com/pluginsx/page.php',
    // Other social plugins: ConsentEmbed cannot show them, so they are not this service's.
    'https://www.facebook.com/plugins/like.php?href=x',
    'https://www.facebook.com/plugins/video.php?href=x',
    'https://www.facebook.com/plugins/comments.php?href=x',
  ]) {
    expect(srcMatchesService(url, 'facebook-page'), url).toBe(false)
  }
  expect(matchesRegistry('https://www.facebook.com/demobadet/')).toBeNull()
  expect(matchesRegistry('https://www.facebook.com/plugins/like.php?href=x')).toBeNull()
  expect(matchesRegistry('https://connect.facebook.net/sv_SE/fbevents.js')).toBe('meta-pixel')
  expect(matchesRegistry('https://www.facebook.com/tr?id=1&ev=PageView')).toBe('meta-pixel')
  expect(srcMatchesService('https://www.facebook.com/tr?id=1', 'facebook-page')).toBe(false)
  for (const url of ['https://evil.io/facebook.com/plugins/page.php', 'https://facebook.com.evil.io/plugins/page.php', 'https://notfacebook.com/plugins/page.php']) {
    expect(srcMatchesService(url, 'facebook-page'), url).toBe(false)
  }
})
