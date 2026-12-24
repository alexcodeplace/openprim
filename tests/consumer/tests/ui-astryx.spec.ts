import { expect, test } from '@playwright/test'

test('the Astryx components work from @openprim/ui-astryx', async ({ page }) => {
  await page.goto('/ui-astryx-capability')
  await expect(page.getByTestId('astryx-capability')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Astryx action' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Astryx project name' })).toHaveValue('Platform')
})
