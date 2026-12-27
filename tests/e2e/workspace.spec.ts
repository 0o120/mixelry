import { expect, test, type Page } from '@playwright/test'
import { watch } from './support'
import { signalFile } from './signals'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })

test('saved desk, resized overlays and status retain access to the current timeline', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Drift check.wav'))
  const shelf = page.locator('.shelf'),
    inspector = page.locator('.inspector')
  await btn(page, 'Effects · Drift check').click()
  await btn(page, 'Mixer').click()
  await expect(inspector).toBeVisible()
  await expect(shelf).toBeVisible()
  await btn(page, 'Studio settings').click()
  await page.getByLabel('Layout name').fill('Two sides')
  await btn(page, 'Save layout').click()
  await expect(btn(page, 'Load Two sides layout')).toBeVisible()
  await btn(page, 'Load Recording layout').click()
  await expect(inspector).toHaveCount(0)
  await expect(shelf).toHaveCount(0)
  await expect(page.locator('.dock-body')).toHaveCount(0)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Studio settings').click()
  await btn(page, 'Load Two sides layout').click()
  await expect(inspector).toBeVisible()
  await expect(shelf).toBeVisible()
  await expect(page.locator('.console-channel.master')).toBeInViewport()
  await page.setViewportSize({ width: 768, height: 1024 })
  await expect(inspector).toHaveCount(0)
  await expect(shelf).toHaveCount(0)
  await expect(page.locator('.clip')).toBeInViewport()
  await expect(page.locator('.statusbar')).toContainText('Saved in this browser')
  await btn(page, 'Toggle library').click()
  await expect(shelf).toBeVisible()
  await btn(page, 'Toggle inspector').click()
  await expect(shelf).toHaveCount(0)
  await expect(inspector).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-resized-desk.png' })
  await page.setViewportSize({ width: 1366, height: 768 })
  await expect(shelf).toBeVisible()
  await expect(inspector).toBeVisible()
  await expect(page.locator('.clip')).toBeInViewport()
  await expect(page.locator('.console-channel.master')).toBeInViewport()
  expect(errors).toEqual([])
})

test('position button remains clickable through dock changes, clock repaint and autosave', async ({
  page,
}) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.locator('.clip')).toHaveCount(1)
  for (let i = 0; i < 6; i++) {
    await btn(page, i % 2 ? 'Mixer' : 'Clip editor').click()
    const clock = page.locator('.position')
    const pos = await clock.boundingBox()
    expect(pos).toBeTruthy()
    await page.mouse.move(pos!.x + pos!.width / 2, pos!.y + pos!.height / 2)
    await page.mouse.down()
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    await page.mouse.up()
    const entry = page.getByRole('spinbutton', { name: 'Playhead frame', exact: true })
    await expect(entry).toHaveValue(String(i * 321))
    await entry.fill(String((i + 1) * 321))
    await entry.press('Enter')
    await btn(page, 'Close').click()
  }
  expect(errors).toEqual([])
})

test('malformed local preferences fall back without disabling tracks, count-in or shortcuts', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    const prefs = {
      keymap: { split: null },
      'controller-assignments': [null],
      inputDevice: [],
      countIn: -18,
      layouts: { broken: { inspector: false, dockHeight: 999, rowHeight: 117, dock: 'unknown' } },
      snap: 9999999,
      templates: {},
      rowHeight: 1e12,
      timeDisplay: 'other',
      fps: 0,
      preRoll: 1e65,
      postRoll: -10,
      follow: 'false',
    }
    for (const [key, v] of Object.entries(prefs)) localStorage.setItem('mixelry:' + key, JSON.stringify(v))
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Snap', exact: true })).toHaveValue('-4')
  await expect(page.locator('#position')).toHaveText('001.01.000')
  await btn(page, 'Studio settings').click()
  await expect(btn(page, 'Load broken layout')).toHaveCount(0)
  await expect(page.getByLabel('Default track height')).toHaveValue('96')
  await btn(page, 'Close').click()
  await btn(page, 'Input and count-in').click()
  await expect(page.getByLabel('Count-in', { exact: true })).toHaveValue('0')
  await btn(page, 'Close').click()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('searchbox', { name: 'Search commands' })).toBeVisible()
  expect(errors).toEqual([])
})
