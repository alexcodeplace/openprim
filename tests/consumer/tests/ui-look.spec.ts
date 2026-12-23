import AxeBuilder from '@axe-core/playwright'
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

for (const [scheme, accent] of MODES) {
  test.describe(`the keyboard in ${scheme} mode`, () => {
    test.use({ colorScheme: scheme })

    test('shows where you are, in the accent', async ({ page }) => {
      await open(page)
      await page.keyboard.press('Tab')
      await expect(button(page, 'Save')).toBeFocused()
      expect(await button(page, 'Save').evaluate((element) => {
        const { outlineStyle, outlineWidth, outlineOffset, outlineColor } = getComputedStyle(element)
        return { outlineStyle, outlineWidth, outlineOffset, outlineColor }
      })).toEqual({ outlineStyle: 'solid', outlineWidth: '2px', outlineOffset: '2px', outlineColor: await paint(page, accent) })
    })
  })
}

test('the layout components have their gaps', async ({ page }) => {
  await open(page)
  expect(await style(page.getByTestId('stack'), 'row-gap')).toBe('24px')
  expect(await style(page.getByTestId('page'), 'padding-left')).toBe('24px')
  expect(await style(page.getByRole('separator'), 'margin-top')).toBe('8px')
  const [save, cancel] = [(await button(page, 'Save').boundingBox())!, (await button(page, 'Cancel').boundingBox())!]
  expect(cancel.x - (save.x + save.width)).toBeCloseTo(12, 0)
})

for (const [scheme, accent, label] of MODES) {
  test.describe(`the accent in ${scheme} mode`, () => {
    test.use({ colorScheme: scheme })

    test("is the palette's, on buttons and tabs", async ({ page }) => {
      await open(page)
      const [fill, text] = [await paint(page, accent), await paint(page, label)]
      for (const control of [button(page, 'Save'), page.getByRole('tab', { name: 'All' })]) {
        expect(await style(control, 'background-color')).toBe(fill)
        expect(await style(control, 'color')).toBe(text)
      }
      await button(page, 'Save').hover()
      expect(await style(button(page, 'Save'), 'background-color')).not.toBe(fill)
      expect((await new AxeBuilder({ page }).withRules(['color-contrast']).analyze()).violations).toEqual([])
    })
  })
}
