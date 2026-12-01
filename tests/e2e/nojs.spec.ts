import { expect, test } from '@playwright/test'
import { banner, stub } from './helpers'

test('without JavaScript: banner stays hidden, placeholders and open links render, nothing is requested', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: 'http://localhost:4321' })
  const stubs = await stub(context)
  const page = await context.newPage()
  await page.goto('/karta')
  await page.waitForLoadState('networkidle')
  await expect(banner(page)).toBeHidden()
  await expect(page.locator('#with-href [data-placeholder]')).toBeVisible()
  await expect(page.locator('#with-href a[data-open]')).toHaveAttribute(
    'href',
    'https://www.google.com/maps/search/?api=1&query=demo',
  )
  await expect(page.locator('#no-href a[data-open]')).toHaveAttribute('href', 'https://maps.google.com/maps?q=demo')
  await expect(page.locator('iframe')).toHaveCount(0)
  expect(stubs.registry).toEqual([])
  await context.close()
})

test('without JavaScript: /flode shows placeholders, no widget is rendered, nothing is requested', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: 'http://localhost:4321' })
  const stubs = await stub(context)
  const page = await context.newPage()
  await page.goto('/flode')
  await page.waitForLoadState('networkidle')
  await expect(page.locator('#flode-a [data-placeholder]')).toBeVisible()
  await expect(page.locator('#kalender [data-placeholder]')).toBeVisible()
  await expect(page.locator('[class*="elfsight-app-"]')).toHaveCount(0)
  expect(stubs.registry).toEqual([])
  await context.close()
})

test('without JavaScript: /video shows placeholders and watch links, and requests nothing from YouTube', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: 'http://localhost:4321' })
  const stubs = await stub(context)
  const page = await context.newPage()
  await page.goto('/video')
  await page.waitForLoadState('networkidle')
  for (const id of ['video-watch', 'video-shorts', 'video-second']) {
    await expect(page.locator(`#${id} [data-placeholder]`)).toBeVisible()
  }
  await expect(page.locator('#video-watch a[data-open]')).toHaveAttribute('href', 'https://www.youtube.com/watch?v=demoWatch01&t=90')
  await expect(page.locator('iframe')).toHaveCount(0)
  expect(stubs.registry).toEqual([])
  await context.close()
})

test('without JavaScript: /facebook shows placeholders and the page link, and requests nothing from Facebook', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: 'http://localhost:4321' })
  const stubs = await stub(context)
  const page = await context.newPage()
  await page.goto('/facebook')
  await page.waitForLoadState('networkidle')
  for (const id of ['fb-page', 'fb-plugin']) {
    await expect(page.locator(`#${id} [data-placeholder]`)).toBeVisible()
  }
  await expect(page.locator('#fb-page a[data-open]')).toHaveAttribute('href', 'https://www.facebook.com/demobadet/')
  await expect(page.locator('iframe')).toHaveCount(0)
  expect(stubs.registry).toEqual([])
  await context.close()
})
