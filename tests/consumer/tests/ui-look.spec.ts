import { expect, test, type Locator, type Page } from '@playwright/test'

async function open(page: Page) {
  await page.goto('/ui-look')
  await expect(page.locator('astro-island')).not.toHaveAttribute('ssr', '')
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const style = (locator: Locator, name: string) => locator.evaluate((element, key) => getComputedStyle(element).getPropertyValue(key), name)
/** A color as the browser paints it. */
const paint = (page: Page, color: string) => page.evaluate((value) => {
  const probe = document.body.appendChild(Object.assign(document.createElement('i'), { style: `color: ${value}` }))
  const painted = getComputedStyle(probe).color
  probe.remove()
  return painted
}, color)
const MODES = [['light', '#0e5a52', '#ffffff'], ['dark', '#7fd6c2', '#000000']] as const

test('the layout components have their gaps', async ({ page }) => {
  await open(page)
  expect(await style(page.getByTestId('stack'), 'row-gap')).toBe('24px')
  expect(await style(page.getByTestId('page'), 'padding-left')).toBe('24px')
  expect(await style(page.getByRole('separator'), 'margin-top')).toBe('8px')
  const [save, cancel] = [(await button(page, 'Save').boundingBox())!, (await button(page, 'Cancel').boundingBox())!]
  expect(cancel.x - (save.x + save.width)).toBeCloseTo(12, 0)
})
