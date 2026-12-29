import { expect, test, type Page, type Locator } from '@playwright/test'
import { wave } from './signals'
import { watch } from './support'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const clip = (p: Page, name: string) => p.locator('.clip').filter({ hasText: name })
const row = (p: Page, i: number) => p.locator('.lane-row').nth(i)

async function prepared(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.getByLabel('Choose audio or project files', { exact: true }).setInputFiles(
    ['Alpha', 'Beta', 'Gamma'].map((name, i) => ({
      name: name + '.wav',
      mimeType: 'audio/wav',
      buffer: wave(48000, 2, 113 + i),
    })),
  )
  await expect(p.locator('.clip')).toHaveCount(3)
  await p.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await button(p, 'Zoom out').click()
  await button(p, 'Return to start').click()
  return errors
}
async function titleDrag(
  p: Page,
  el: Locator,
  keys: ('Shift' | 'Alt' | 'Control')[],
  fraction: number,
  to?: number,
  abort = false,
) {
  const r = (await el.boundingBox())!
  const x = r.x + r.width * 0.38,
    y = r.y + 9
  const goal = to === undefined ? undefined : (await row(p, to).boundingBox())!
  for (const k of keys) await p.keyboard.down(k)
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + r.width * fraction, goal ? goal.y + goal.height * 0.57 : y, { steps: 7 })
  if (abort) await p.keyboard.press('Escape')
  await p.mouse.up()
  for (const k of keys.reverse()) await p.keyboard.up(k)
}
test('Alt copies without changing the source, Shift bypasses the grid, Ctrl+Shift moves vertically and Alt+Shift copies at the same time', async ({
  page,
}) => {
  const errors = await prepared(page)
  const alpha = clip(page, 'Alpha')
  await titleDrag(page, alpha, ['Alt'], 0.45, undefined, true)
  await expect(alpha).toHaveCount(1)
  await titleDrag(page, alpha, ['Alt'], 0.45)
  await expect(alpha).toHaveCount(2)
  await expect(page.locator('.clip.selected')).toHaveAccessibleName(/Alpha .*48000 to 144000 frames/)
  await expect(alpha.first()).toHaveAccessibleName(/0 to 96000 frames/)
  await page.keyboard.press('Control+z')
  await expect(alpha).toHaveCount(1)
  await titleDrag(page, alpha, ['Shift'], 0.155)
  const pos = await alpha.getAttribute('aria-label')
  const start = Number(pos!.match(/(\d+) to/)![1])
  expect(start).toBeGreaterThan(14000)
  expect(start).toBeLessThan(16000)
  await expect(clip(page, 'Beta')).toHaveAccessibleName(/0 to 96000 frames/)
  await titleDrag(page, alpha, ['Control', 'Shift'], 0.4, 1)
  await expect(row(page, 0).locator('.clip')).toHaveCount(0)
  await expect(row(page, 1).locator('.clip')).toHaveCount(2)
  await expect(alpha).toHaveAccessibleName(pos!)
  await titleDrag(page, alpha, ['Alt', 'Shift'], 0.4, 2)
  await expect(alpha).toHaveCount(2)
  await expect(row(page, 2).locator('.clip.selected')).toHaveAccessibleName(pos!)
  await button(page, 'Undo').click()
  await expect(alpha).toHaveCount(1)
  await expect(alpha).toHaveAccessibleName(pos!)
  await button(page, 'Undo').click()
  await expect(row(page, 0).locator('.clip')).toHaveAccessibleName(pos!)
  expect(errors).toEqual([])
})
test('Ctrl+Shift+A groups a track, arrows move clips or step the playhead without changing the other clips', async ({
  page,
}) => {
  const errors = await prepared(page)
  const alpha = clip(page, 'Alpha')
  await titleDrag(page, alpha, ['Alt'], 0.47)
  await expect(page.locator('.clip.selected')).toHaveCount(1)
  await page.keyboard.press('Control+Shift+a')
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await page.keyboard.press('ArrowDown')
  await expect(row(page, 0).locator('.clip')).toHaveCount(0)
  await expect(row(page, 1).locator('.clip.selected')).toHaveCount(2)
  await page.keyboard.press('ArrowUp')
  await expect(row(page, 0).locator('.clip.selected')).toHaveCount(2)
  await page.keyboard.press('Shift+ArrowRight')
  await expect(alpha.first()).toHaveAccessibleName(/24000 to 120000 frames/)
  await expect(alpha.last()).toHaveAccessibleName(/72000 to 168000 frames/)
  await expect(clip(page, 'Beta')).toHaveAccessibleName(/0 to 96000 frames/)
  const clock = page.locator('#clock')
  await page.keyboard.press('Control+ArrowRight')
  await expect(clock).toHaveText('00:00.020')
  await page.keyboard.press('Control+Shift+ArrowLeft')
  await expect(clock).toHaveText('00:00.019')
  await page.keyboard.press('Control+Shift+ArrowRight')
  await expect(clock).toHaveText('00:00.020')
  await page.keyboard.press('Control+ArrowLeft')
  await expect(clock).toHaveText('00:00.000')
  await expect(alpha.first()).toHaveAccessibleName(/24000 to 120000 frames/)
  await page.keyboard.press('Control+z')
  await expect(alpha.first()).toHaveAccessibleName(/0 to 96000 frames/)
  expect(errors).toEqual([])
})
test('Ctrl on Mute or Solo clears all channels, including mixer strips, without changing clip content', async ({
  page,
}) => {
  const errors = await prepared(page)
  const muted = page.locator('.track-head .mute[aria-pressed=true]')
  const solos = page.locator('.track-head .solo[aria-pressed=true]')
  await button(page, 'Mute Alpha').click()
  await button(page, 'Mute Beta').click()
  await expect(muted).toHaveCount(2)
  await button(page, 'Mute Gamma').click({ modifiers: ['Control'] })
  await expect(muted).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(muted).toHaveCount(2)
  await button(page, 'Solo Alpha').click()
  await button(page, 'Solo Beta').click()
  await expect(solos).toHaveCount(2)
  await button(page, 'Mixer').click()
  await button(page, 'Channel solo · Alpha').click({ modifiers: ['Control'] })
  await expect(solos).toHaveCount(0)
  await button(page, 'Channel mute · Alpha').click({ modifiers: ['Control'] })
  await expect(muted).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(3)
  expect(errors).toEqual([])
})
test('an existing custom assignment owns a newly introduced chord, text fields retain native keys', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('mixelry:keymap', JSON.stringify({ loop: 'Ctrl+Shift+A' })),
  )
  const errors = await prepared(page)
  await page.keyboard.press('Control+Shift+a')
  await expect(button(page, 'Loop')).toHaveAttribute('aria-pressed', 'true')
  const title = page.getByLabel('Project name', { exact: true })
  await title.fill('keyboard test')
  await title.press('Control+ArrowLeft')
  await title.press('Control+m')
  await expect(page.locator('.track-head .mute[aria-pressed=true]')).toHaveCount(0)
  await title.press('Enter')
  await button(page, 'Return to start').click()
  await page.keyboard.press('Control+m')
  await expect(button(page, 'Mute Alpha')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('m')
  await expect(button(page, 'Metronome')).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})

test('focused clips navigate with Tab, fixed shortcuts retain fractions, G restores grid and Escape clears a range', async ({
  page,
}) => {
  const errors = await prepared(page)
  const alpha = clip(page, 'Alpha'),
    beta = clip(page, 'Beta')
  await alpha.click()
  await expect(alpha).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(beta).toBeFocused()
  await expect(beta).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Shift+Tab')
  await expect(alpha).toBeFocused()
  const setting = page.getByRole('combobox', { name: 'Snap', exact: true })
  for (const [key, value] of [
    ['1', '-5'],
    ['2', '1920'],
    ['3', '960'],
    ['4', '480'],
    ['5', '240'],
    ['6', '120'],
    ['7', '60'],
    ['g', '-4'],
  ]) {
    await page.keyboard.press(key)
    await expect(setting).toHaveValue(value)
  }
  await page.keyboard.press('3')
  const ruler = page.locator('.ruler'),
    b = (await ruler.boundingBox())!
  const width = (await alpha.boundingBox())!.width
  await page.mouse.move(b.x + width * 0.25, b.y + 24)
  await page.mouse.down()
  await page.mouse.move(b.x + width * 0.75, b.y + 24, { steps: 3 })
  await page.mouse.up()
  await expect(page.locator('.timeline-foot')).toContainText('00:00.500 – 00:01.500')
  await ruler.click({ modifiers: ['Shift'], position: { x: width, y: 24 } })
  await expect(page.locator('.timeline-foot')).toContainText('00:00.500 – 00:02.000')
  await page.keyboard.press('Escape')
  await expect(page.locator('.timeline-foot')).not.toContainText('00:00.500')
  await expect(page.locator('.clip.selected')).toHaveCount(0)
  await page.keyboard.press('g')
  await expect(setting).toHaveValue('-4')
  expect(errors).toEqual([])
})

test('a six-pixel clip still supports Ctrl-click and a normal move instead of trimming the source', async ({
  page,
}) => {
  const errors = await prepared(page)
  const a = clip(page, 'Alpha'),
    b = clip(page, 'Beta')
  for (let i = 0; i < 6; i++) await button(page, 'Zoom out').click()
  const first = (await a.boundingBox())!
  expect(first.width).toBeLessThan(8)
  expect(first.width).toBeGreaterThan(3)
  await b.locator('.clip-title').click({ modifiers: ['Control'] })
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await b.locator('.clip-title').click({ modifiers: ['Control'] })
  await expect(page.locator('.clip.selected')).toHaveCount(1)
  await page.getByLabel('Snap', { exact: true }).selectOption('0')
  const x = first.x + first.width * 0.5,
    y = first.y + 9
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 58, y, { steps: 6 })
  await page.mouse.up()
  const range = (await a.getAttribute('aria-label'))!.match(/(\d+) to (\d+) frames/)!
  expect(Number(range[1])).toBeGreaterThan(0)
  expect(Number(range[2]) - Number(range[1])).toBe(96000)
  await expect(b).toHaveAccessibleName(/0 to 96000 frames/)
  await page.keyboard.press('Control+z')
  await expect(a).toHaveAccessibleName(/0 to 96000 frames/)
  expect(errors).toEqual([])
})
