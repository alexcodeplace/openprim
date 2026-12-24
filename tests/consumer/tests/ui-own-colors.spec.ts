import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const style = (page: Page, selector: string, name: string) =>
  page.locator(selector).first().evaluate((element, key) => getComputedStyle(element).getPropertyValue(key), name)

for (const [scheme, background] of [['light', 'rgb(252, 252, 253)'], ['dark', 'rgb(17, 17, 19)']] as const) {
  test.describe(`with one line of CSS, in ${scheme} mode`, () => {
    test.use({ colorScheme: scheme })

    test('the page follows the system, and the buttons take the accent', async ({ page }) => {
      await page.goto('/ui-own-colors')
      expect(await style(page, 'body', 'background-color')).toBe(background)
      expect(await style(page, 'button:text("Save")', 'background-color')).toBe('rgb(181, 70, 31)')
      expect(await style(page, 'button[role="checkbox"]', 'background-color')).toBe('rgb(181, 70, 31)')
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])

      await page.getByRole('button', { name: 'Save' }).hover()
      expect(await style(page, 'button:text("Save")', 'background-color')).not.toBe('rgb(181, 70, 31)')
      expect((await new AxeBuilder({ page }).withRules(['color-contrast']).analyze()).violations).toEqual([])
    })
  })
}

test('data-mode decides, whatever the system says', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/ui-own-colors')
  await page.evaluate(() => { document.documentElement.dataset.mode = 'dark' })
  expect(await style(page, 'body', 'background-color')).toBe('rgb(17, 17, 19)')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => { document.documentElement.dataset.mode = 'light' })
  expect(await style(page, 'body', 'background-color')).toBe('rgb(252, 252, 253)')
})

test('a class of the app wins', async ({ page }) => {
  await page.goto('/ui-own-colors')
  expect(await style(page, 'button:text("Round")', 'padding-left')).toBe('32px')
  expect(await style(page, 'button:text("Save")', 'padding-left')).toBe('16px')
  expect(parseFloat(await style(page, 'button:text("Round")', 'border-top-left-radius'))).toBeGreaterThan(100)
})
