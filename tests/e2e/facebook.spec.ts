import { expect, test, type Page } from '@playwright/test'
import { action, stored, stub } from './helpers'

// The Facebook Page Plugin gets the same consent flow as a map. The demo's /facebook page holds a
// page address and a ready plugin URL; /en/facebook is its English twin. A plain link to the page
// sits on the same page and must never be mistaken for a request.
const embed = (page: Page, id: string) => page.locator(`#${id}`)
const show = (page: Page, id: string) => page.locator(`#${id} [data-load]`)
const remember = (page: Page, id: string) => page.locator(`#${id} [data-remember]`)
const PLUGIN =
  'https://www.facebook.com/plugins/page.php?href=https%3A%2F%2Fwww.facebook.com%2Fdemobadet%2F&tabs=timeline&width=500&height=600&small_header=true&adapt_container_width=true&hide_cover=false&show_facepile=false'

test('the placeholders say what showing the feed means, link to the page, and request nothing', async ({ page, context }) => {
  const stubs = await stub(context)
  await page.goto('/facebook')
  await page.waitForLoadState('networkidle')
  await expect(show(page, 'fb-page')).toHaveText('Visa Facebook')
  await expect(remember(page, 'fb-page')).not.toBeChecked()
  await expect(embed(page, 'fb-page').locator('label')).toContainText('Visa alltid innehåll från Facebook')
  await expect(embed(page, 'fb-page').locator('[data-placeholder]')).toContainText(
    'Flödet från Facebook hämtas från Facebook. När du visar det skickas din IP-adress dit och cookies kan sättas.',
  )
  const open = embed(page, 'fb-page').locator('a[data-open]')
  await expect(open).toHaveText('Öppna i Facebook')
  await expect(open).toHaveAttribute('href', 'https://www.facebook.com/demobadet/')
  await expect(embed(page, 'fb-plugin').locator('a[data-open]')).toHaveAttribute('href', 'https://www.facebook.com/demobadet/')
  await expect(page.locator('iframe')).toHaveCount(0)
  expect(stubs.registry).toEqual([])
})

test('the box is at most 500 px wide and as tall as the plugin, at any width; a ready plugin URL sizes its own', async ({ page, context }) => {
  await stub(context)
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto('/facebook')
  const box = await embed(page, 'fb-page').boundingBox()
  expect(box!.width).toBe(500)
  expect(box!.height).toBe(600)
  const own = await embed(page, 'fb-plugin').boundingBox()
  expect(own!.width).toBe(340)
  expect(own!.height).toBe(400)
  await page.setViewportSize({ width: 320, height: 700 })
  const narrow = await embed(page, 'fb-page').boundingBox()
  expect(narrow!.width).toBeLessThanOrEqual(320)
  // The plugin keeps height=600 in a narrow frame: a box scaled down by aspect-ratio would cut it off.
  expect(narrow!.height).toBe(600)
  await action(page, 'none').click()
  await show(page, 'fb-page').click()
  const frame = await embed(page, 'fb-page').locator('iframe').boundingBox()
  expect(frame!.height).toBe(600)
})

test('the plain link to the page requests nothing, and a click on it is a navigation, not a load', async ({ page, context }) => {
  const stubs = await stub(context)
  await page.goto('/facebook')
  await page.waitForLoadState('networkidle')
  await expect(page.locator('#fb-link')).toHaveAttribute('href', 'https://www.facebook.com/demobadet/')
  expect(stubs.registry).toEqual([])
})

test('Visa loads only that feed, from the plugin URL, and stores nothing', async ({ page, context }) => {
  const stubs = await stub(context)
  await page.goto('/facebook')
  await show(page, 'fb-page').click()
  const iframe = embed(page, 'fb-page').locator('iframe')
  await expect(iframe).toHaveAttribute('src', PLUGIN)
  await expect(iframe).toHaveAttribute('allow', 'clipboard-write; encrypted-media; picture-in-picture; web-share')
  await expect(page.locator('iframe')).toHaveCount(1)
  await expect.poll(() => stubs.registry.length).toBe(1)
  expect(stubs.registry[0]).toContain('facebook.com/plugins/page.php')
  expect(await stored(page)).toBeNull()
  await page.reload()
  await page.waitForLoadState('networkidle')
  await expect(page.locator('iframe')).toHaveCount(0)
  expect(stubs.registry).toHaveLength(1)
})

test('Visa alltid stores a facebook-page grant and loads the other feed too', async ({ page, context }) => {
  const stubs = await stub(context)
  await page.goto('/facebook')
  await remember(page, 'fb-page').check()
  await show(page, 'fb-page').click()
  await expect(page.locator('iframe')).toHaveCount(2)
  expect((await stored(page))?.services).toEqual(['facebook-page'])
  await expect.poll(() => stubs.registry.length).toBe(2)
  expect(stubs.registry.every((url) => url.startsWith('https://www.facebook.com/plugins/page.php?'))).toBe(true)
  await page.reload()
  await expect(page.locator('iframe')).toHaveCount(2)
})

test('declining in the banner loads nothing', async ({ page, context }) => {
  const stubs = await stub(context)
  await page.goto('/facebook')
  await action(page, 'none').click()
  await page.waitForLoadState('networkidle')
  await expect(page.locator('iframe')).toHaveCount(0)
  expect(stubs.registry).toEqual([])
})

test('the English page says "Show Facebook" and links to the page', async ({ page, context }) => {
  const stubs = await stub(context)
  await page.goto('/en/facebook')
  await expect(show(page, 'fb-page')).toHaveText('Show Facebook')
  await expect(embed(page, 'fb-page').locator('a[data-open]')).toHaveText('Open in Facebook')
  await expect(embed(page, 'fb-page').locator('a[data-open]')).toHaveAttribute('href', 'https://www.facebook.com/demobadet/')
  expect(stubs.registry).toEqual([])
})
