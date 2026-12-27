import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { signalFile } from './signals'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })

test('empty session offers templates, recent projects and recovery with keyboard focus restored', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const launch = page.getByRole('navigation', { name: 'Project shortcuts' })
  const dialog = page.getByRole('dialog')
  await expect(launch).toBeVisible()
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-entry.png' })
  for (const [name, heading, check] of [
    ['New', 'New project', 'Template'],
    ['Open', 'Projects', 'Recent projects'],
    ['Recovery', 'Projects', 'Recovery'],
  ]) {
    const action = launch.getByRole('button', { name, exact: true })
    await action.focus()
    await action.press('Enter')
    await expect(dialog).toHaveAccessibleName(heading)
    await expect(dialog).toContainText(check)
    if (name === 'New') {
      const field = page.getByLabel('New project name', { exact: true })
      await expect(field).toBeFocused()
      await page.keyboard.type('Demo take')
      await expect(field).toHaveValue('Demo take')
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(action).toBeFocused()
  }
  const help = button(page, 'Help')
  await help.focus()
  await help.press('Enter')
  const guide = page.getByRole('searchbox', { name: 'Find in guide' })
  await expect(guide).toBeFocused()
  await page.keyboard.type('Split a clip')
  await expect(guide).toHaveValue('Split a clip')
  await button(page, 'Close').click()
  await expect(help).toBeFocused()
  const title = page.getByRole('textbox', { name: 'Project name', exact: true })
  await title.fill('New local project')
  await title.press('Enter')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await launch.getByRole('button', { name: 'Open recent' }).click()
  await expect(dialog.locator('.project-row')).toHaveCount(1)
  await expect(dialog.locator('.project-row')).toContainText('New local project')
  await button(page, 'Close').click()
  for (const [width, height] of [
    [1024, 640],
    [740, 465],
    [390, 680],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(launch).toBeVisible()
    await page.screenshot({ path: 'artifacts/' + info.project.name + '-entry-' + width + '.png' })
    for (const item of await launch.getByRole('button').all()) {
      await item.focus()
      await expect(item).toBeInViewport({ ratio: 0.98 })
    }
  }
  expect(errors).toEqual([])
})

test('keyboard context menus stay near the focused control and return there on Escape', async ({ page }) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.wav'))
  const clip = page.locator('.clip')
  await expect(clip).toHaveCount(1)
  for (const [item, scope] of [
    [clip, 'clip'],
    [button(page, 'Track options · Pulse stereo'), 'track'],
    [page.getByRole('slider', { name: 'Timeline ruler' }), 'timeline'],
  ] as const) {
    await item.focus()
    await item.press('Shift+F10')
    const menu = page.getByRole('menu', { name: scope + ' commands' })
    await expect(menu).toBeVisible()
    await expect(menu.locator('button:focus')).toHaveCount(1)
    await page.keyboard.press('End')
    await expect(menu.locator('button:enabled').last()).toBeFocused()
    await page.keyboard.press('Home')
    await expect(menu.locator('button:enabled').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(item).toBeFocused()
  }
  await clip.press('Shift+F10')
  await page
    .getByRole('menuitem', { name: /Duplicate clip/ })
    .first()
    .click()
  await expect(page.locator('.clip')).toHaveCount(2)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('remapped transport labels, status hints and keyboard commands stay synchronized after reload', async ({
  page,
}) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const record = button(page, 'Record').first()
  await expect(record).toHaveAttribute('title', 'Record (R)')
  await page.keyboard.press('Control+k')
  await button(page, 'Shortcuts').click()
  const search = page.getByRole('searchbox', { name: 'Search commands' })
  await expect(search).toBeFocused()
  await page.keyboard.type('record or finish')
  await expect(search).toHaveValue('record or finish')
  const cmd = page.locator('.command-list button').first()
  await cmd.click()
  await cmd.press('Shift+F10')
  await expect(page.getByRole('alert')).toContainText('reserved')
  await cmd.press('Control+Alt+9')
  await search.fill('toggle loop')
  await cmd.click()
  await cmd.press('Shift+Q')
  await button(page, 'Close').click()
  await expect(record).toHaveAttribute('title', 'Record (Ctrl Alt 9)')
  await expect(record).toHaveAttribute('aria-keyshortcuts', 'Control+Alt+9')
  await expect(page.locator('.statusbar .hint')).toContainText('Ctrl Alt 9 record')
  await expect(button(page, 'Loop')).toHaveAttribute('title', 'Loop (Shift Q)')
  await page.keyboard.press('l')
  await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Shift+q')
  await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(record).toHaveAttribute('title', 'Record (Ctrl Alt 9)')
  await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'true')
  const title = page.getByLabel('Project name', { exact: true })
  await title.fill('Take (v2)')
  await title.press('Shift+q')
  await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'true')
  await title.press('Escape')
  await page.keyboard.press('Control+k')
  await button(page, 'Shortcuts').click()
  await button(page, 'Restore default keys').click()
  await button(page, 'Close').click()
  await expect(button(page, 'Loop')).toHaveAttribute('title', 'Loop (L)')
  await expect(record).toHaveAttribute('aria-keyshortcuts', 'R')
  expect(errors).toEqual([])
})
