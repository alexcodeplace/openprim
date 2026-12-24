import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const paragraph = (text: string) => `<!-- wp:paragraph -->\n<p>${text}</p>\n<!-- /wp:paragraph -->`
const UNKNOWN = '<!-- wp:acme/map {"zoom":3} -->\n<div>Map</div>\n<!-- /wp:acme/map -->'

const field = (page: Page) => page.getByRole('textbox', { name: 'Text', exact: true })
const saved = (page: Page) => page.evaluate(() => window.blockEditor!.get())

async function open(page: Page, content = '') {
  await page.goto('/blocks-editor')
  await page.waitForFunction(() => window.blockEditor)
  await page.evaluate((text) => window.blockEditor!.set(text), content)
  await expect(field(page)).toBeVisible()
}

test('a letter changes the block it is typed in, and nothing else', async ({ page }) => {
  const rest = `\n\n\n${UNKNOWN}\n\n<!-- wp:paragraph {"zebra":1,  "align":"wide"} -->\n<p class='alignwide'>Two</p>\n<!-- /wp:paragraph -->\n`
  await open(page, paragraph('One') + rest)
  expect(await saved(page)).toBe(paragraph('One') + rest)
  await field(page).getByText('One', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('!')
  expect(await saved(page)).toBe(paragraph('One!') + rest)
})

test('a new content starts without the undo of the one before', async ({ page }) => {
  await open(page, paragraph('One'))
  await field(page).getByText('One').click()
  await page.keyboard.type('x')
  await page.evaluate((text) => window.blockEditor!.set(text), paragraph('Two'))
  await field(page).getByText('Two').click()
  await page.keyboard.press('Control+z')
  expect(await saved(page)).toBe(paragraph('Two'))
})

test('the list of blocks has every group, and the patterns of the app', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Add a block' }).first().click()
  const list = page.getByRole('dialog', { name: 'Add a block' })
  for (const group of ['Text', 'Media', 'Layout', 'Tables', 'From other sites', 'From your site', 'Patterns']) {
    await expect(list.getByRole('group', { name: group, exact: true }).getByRole('option').first()).toBeVisible()
  }
  await page.getByRole('combobox', { name: 'Search blocks' }).fill('opening')
  await page.keyboard.press('Enter')
  expect(await saved(page)).toContain('Opening hours</h2>')
})

test('a block that the server fills shows what the app answers', async ({ page }) => {
  await open(page, '<!-- wp:latest-posts /-->')
  await expect(page.getByText('Preview of core/latest-posts')).toBeVisible()
  expect(await saved(page)).toBe('<!-- wp:latest-posts /-->')
})

test('the page has no accessibility faults that a program can find', async ({ page }) => {
  await open(page, [paragraph('One'), UNKNOWN].join('\n\n'))
  await field(page).getByText('One', { exact: true }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('complementary', { name: 'Settings' })).toBeVisible()
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
})
