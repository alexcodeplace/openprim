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

test('the page has a maximum width, and buttons have space at their sides', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page)
  expect((await page.getByTestId('page').boundingBox())!.width).toBe(896)
  expect(await style(button(page, 'Save'), 'padding-left')).toBe('16px')
  expect(await style(button(page, 'Save'), 'padding-right')).toBe('16px')
})

for (const [scheme] of MODES) {
  test.describe(`in ${scheme} mode`, () => {
    test.use({ colorScheme: scheme })

    test('the page behind a dialog gets darker', async ({ page }) => {
      await open(page)
      await button(page, 'Open dialog').click()
      expect(await page.evaluate(() => getComputedStyle(document.elementFromPoint(5, 5)!).backgroundColor)).toBe('rgba(0, 0, 0, 0.28)')
    })

    test('the days of a calendar are easy to read, also under the mouse', async ({ page }) => {
      await open(page)
      for (const date of [/February 12, 2026/, /February 10, 2026, selected/]) {
        await page.getByRole('button', { name: date }).hover()
        expect((await new AxeBuilder({ page }).include('#calendar').withRules(['color-contrast']).analyze()).violations).toEqual([])
      }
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

test.describe('dialog', () => {
  for (const [name, viewport] of [['a laptop', { width: 1280, height: 800 }], ['a phone', { width: 360, height: 640 }]] as const) {
    test(`opens in the middle of ${name}, with room around the text`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await open(page)
      await button(page, 'Open dialog').click()
      const box = (await page.getByRole('dialog').boundingBox())!
      expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(1)
      expect(Math.abs(box.y + box.height / 2 - viewport.height / 2)).toBeLessThanOrEqual(1)
      expect(box.width).toBeCloseTo(Math.min(512, viewport.width - 32), 0)
      expect(await style(page.getByRole('dialog'), 'padding-left')).toBe('24px')
    })
  }

  test('takes clicks, and so does a menu and a list that opens over it', async ({ page }) => {
    await open(page)
    await button(page, 'Open dialog').click()
    await button(page, 'More').click({ timeout: 3000 })
    await page.getByRole('menuitem', { name: 'Copy the link' }).click({ timeout: 3000 })
    await page.getByRole('combobox', { name: 'Country' }).click({ timeout: 3000 })
    await page.getByRole('option', { name: 'Italy' }).click({ timeout: 3000 })
    await expect(page.getByRole('combobox', { name: 'Country' })).toContainText('Italy')
    await button(page, 'Send').click({ timeout: 3000 })
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('Picked: copy')).toBeVisible()
  })

  test('works with the keyboard', async ({ page }) => {
    await open(page)
    await button(page, 'Open dialog').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('textbox', { name: 'Email' })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button(page, 'Send')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(button(page, 'Open dialog')).toBeFocused()
  })

  test('stays where an app has put it with CSS of its own', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 })
    await open(page)
    await page.addStyleTag({ content: `[role='dialog'][data-state] {
      position: fixed; left: 50%; top: 50%; translate: -50% -50%; width: min(40rem, calc(100vw - 2rem)); max-height: calc(100dvh - 2rem); padding: 1.75rem;
    }` })
    await button(page, 'Open dialog').click()
    const box = (await page.getByRole('dialog').boundingBox())!
    expect([box.x, box.width, Math.round(box.y + box.height / 2)]).toEqual([480, 640, 450])
    expect(await style(page.getByRole('dialog'), 'padding-left')).toBe('28px')
  })

  test("lets the app's own classes place it", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page)
    await button(page, 'Open side panel').click()
    expect(await page.getByRole('dialog').boundingBox()).toEqual({ x: 1024, y: 0, width: 256, height: 800 })
    expect(await style(page.getByRole('dialog'), 'padding-left')).toBe('8px')
  })
})

test('a grid fills its own width with columns', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await open(page)
  const columns = async (id: string) => (await style(page.getByTestId(id), 'grid-template-columns')).split(' ').length
  for (const [width, three, two] of [[1200, 3, 2], [513, 3, 2], [511, 2, 2], [449, 2, 2], [447, 1, 1], [320, 1, 1]] as const) {
    await page.locator('#grids').evaluate((element, value) => { element.style.width = `${value}px` }, width)
    expect([width, await columns('three'), await columns('two')]).toEqual([width, three, two])
  }
  expect(await columns('own')).toBe(4)
})

test('controls with choices have a label, a hint and an error', async ({ page }) => {
  await open(page)
  const country = page.getByRole('combobox', { name: 'Shipping country' })
  await expect(country).toHaveAccessibleDescription('Where the parcel goes. Choose a country.')
  await page.getByText('Shipping country').click()
  await expect(page.getByRole('option', { name: 'France' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(country).toBeFocused()
  await expect(page.getByRole('radiogroup', { name: 'Plan' })).toHaveAccessibleDescription('You can change it later.')
  await expect(page.getByRole('radio', { name: 'Pro' })).toBeChecked()
  await page.getByText('Offers').click()
  await expect(page.getByRole('checkbox', { name: 'Offers' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Press' })).toBeDisabled()
  await expect(page.getByRole('checkbox', { name: 'I accept the terms' })).toHaveAccessibleDescription('Please accept the terms.')
  await page.getByText('Maintenance').click()
  await expect(page.getByRole('switch', { name: 'Maintenance' })).not.toBeChecked()
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
})

test('a calendar gives back the range that somebody picked', async ({ page }) => {
  await open(page)
  const trip = page.locator('#trip')
  await trip.getByRole('button', { name: /March 10, 2026/ }).click()
  await expect(trip).toContainText('Trip: 3/10/2026 to …')
  await trip.getByRole('button', { name: /March 14, 2026/ }).click()
  await expect(trip).toContainText('Trip: 3/10/2026 to 3/14/2026')
  await trip.getByRole('button', { name: /March 20, 2026/ }).click()
  await expect(trip).toContainText('Trip: 3/20/2026 to …')
})

test('a table sorts, searches and has pages', async ({ page }) => {
  await open(page)
  const table = page.getByRole('table', { name: 'Orders' })
  const numbers = () => table.locator('tbody tr td:nth-child(2)').allTextContents()
  expect(await numbers()).toEqual(['A-103', 'A-101'])
  await table.getByRole('button', { name: 'Total' }).click()
  expect(await numbers()).toEqual(['A-102', 'A-103'])
  await page.getByRole('navigation', { name: 'Orders pagination' }).getByRole('button', { name: 'Next' }).click()
  expect(await numbers()).toEqual(['A-101'])
  await page.getByRole('searchbox', { name: 'Search orders' }).fill('102')
  expect(await numbers()).toEqual(['A-102'])
  await page.getByRole('checkbox', { name: 'Select A-102' }).check()
  await expect(page.getByRole('checkbox', { name: 'Select all rows on this page' })).toBeChecked()
})

test('something that failed can be tried again, and a list has a next page', async ({ page }) => {
  await open(page)
  await expect(page.getByRole('alert').filter({ hasText: "Messages couldn't load" })).toContainText('There was no answer.')
  await button(page, 'Try again').click()
  await expect(page.getByRole('listitem').filter({ hasText: 'Hello' })).toBeVisible()
  await button(page, 'Show more').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('listitem').filter({ hasText: 'Good morning' })).toBeVisible()
  await expect(button(page, 'Show more')).toHaveCount(0)
})

for (const [scheme] of MODES) {
  test.describe(`a form in ${scheme} mode`, () => {
    test.use({ colorScheme: scheme })

    test('shows the error at the field, waits, and says that it has worked', async ({ page }) => {
      await open(page)
      const send = button(page, 'Send newsletter')
      await send.click()
      await expect(send).toHaveAttribute('aria-busy', 'true')
      const subject = page.getByRole('textbox', { name: 'Subject' })
      await expect(subject).toHaveAccessibleDescription('Please enter a subject.')
      await expect(subject).toBeFocused()
      expect((await new AxeBuilder({ page }).include('form[aria-label="Newsletter"]').analyze()).violations).toEqual([])
      await subject.fill('Autumn')
      await page.keyboard.press('Enter')
      await expect(page.getByText('Newsletter sent', { exact: true })).toBeVisible()
      await expect(subject).toHaveAccessibleDescription('')
    })
  })
}

test('a button that asks first', async ({ page }) => {
  await open(page)
  await button(page, 'Delete').click()
  const question = page.getByRole('alertdialog', { name: 'Delete the newsletter?' })
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused()
  expect((await new AxeBuilder({ page }).include('[role="alertdialog"]').analyze()).violations).toEqual([])
  await question.getByRole('button', { name: 'Delete' }).click()
  await expect(question).toHaveCount(0)
  await expect(page.getByText('Newsletter deleted', { exact: true })).toBeVisible()
  await expect(button(page, 'Delete')).toBeFocused()
})

for (const [scheme] of MODES) {
  test.describe(`a long list in ${scheme} mode`, () => {
    test.use({ colorScheme: scheme })

    test('finds what somebody types, and takes several', async ({ page }) => {
      await open(page)
      const authors = page.getByRole('combobox', { name: 'Authors' })
      await authors.click()
      await expect(page.getByRole('option')).toHaveCount(3)
      await expect(page.getByRole('option', { name: 'Ada Lovelace' })).toHaveAttribute('aria-selected', 'true')
      for (let press = 0; press < 4; press++) await page.keyboard.press('ArrowDown')
      await expect(page.getByRole('option')).toHaveCount(5)
      expect((await new AxeBuilder({ page }).withRules(['color-contrast', 'aria-required-children', 'aria-valid-attr-value']).analyze()).violations).toEqual([])
      await authors.pressSequentially('grace')
      await expect(page.getByRole('option')).toHaveCount(1)
      await page.keyboard.press('Enter')
      await expect(button(page, 'Remove Grace Hopper')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('listbox')).toHaveCount(0)
      await button(page, 'Remove Ada Lovelace').click()
      await expect(button(page, 'Remove Ada Lovelace')).toHaveCount(0)
      await expect(authors).toBeFocused()
    })
  })
}
