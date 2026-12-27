import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { watch } from './support'
import { decodeDownload, signalFile } from './signals'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function enter(p: Page, name: string, n: number) {
  const input = p.getByRole('spinbutton', { name, exact: true })
  await input.fill(String(n))
  await input.press('Enter')
}
test('local collection de-duplicates bytes, retains tags and rating, preview stays out of project', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Open local audio library').click()
  const input = page.locator('input[aria-label="Library files"]')
  await input.setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.getByRole('status')).toContainText('Added 1')
  await input.setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.getByRole('status')).toContainText('1 duplicate')
  await btn(page, 'Favorite audio').click()
  await page.getByLabel('Audio rating').selectOption('5')
  const tags = page.getByLabel('Audio tags')
  await tags.fill('impulse, stereo')
  await tags.press('Enter')
  await enter(page, 'Source BPM', 110)
  await page.getByLabel('Match BPM').check()
  if (info.project.name !== 'webkit') {
    await btn(page, 'Preview selection').click()
    await expect(btn(page, 'Preview selection')).toHaveAttribute('aria-pressed', 'true')
  }
  await expect(page.locator('.clip')).toHaveCount(0)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-library.png' })
  await btn(page, 'Insert original').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Open local audio library').click()
  await expect(page.getByLabel('Audio tags')).toHaveValue('impulse, stereo')
  await expect(page.getByLabel('Audio rating')).toHaveValue('5')
  await btn(page, 'Generate local kit').click()
  await expect(page.getByRole('status')).toContainText('Added 16', { timeout: 45000 })
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})
test('automatic punch bounds exclude pre/post roll and match the corresponding dry master frames', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No AudioContext on Windows WebKit')
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.locator('.position').click()
  await enter(page, 'Selection start', 20001)
  await enter(page, 'Selection end', 51819)
  await btn(page, 'Close').click()
  await btn(page, 'Input and count-in').click()
  await page.getByLabel('Record from', { exact: true }).selectOption('master')
  await page.getByLabel('Punch into time selection').check()
  await enter(page, 'Pre-roll', 325)
  await enter(page, 'Post-roll', 225)
  // A 325 ms pre-roll can fit between two Playwright locator polls if
  // input preparation runs long. Observe each actual DOM transition.
  const transport = await page.locator('#transport-state').evaluateHandle((node) => {
    const phases: string[] = []
    const observer = new MutationObserver(() => {
      const text = node.textContent
      if (text === 'Pre-roll' || text === 'Recording' || text === 'Post-roll') phases.push(text)
    })
    observer.observe(node, { childList: true, characterData: true, subtree: true })
    return { phases, observer }
  })
  try {
    await btn(page, 'Start recording').click()
    await expect
      .poll(() => transport.evaluate(({ phases }) => phases))
      .toEqual(['Pre-roll', 'Recording', 'Post-roll'])
    await expect(page.locator('.clip')).toHaveCount(2)
    expect(await transport.evaluate(({ phases }) => phases)).toEqual(['Pre-roll', 'Recording', 'Post-roll'])
  } finally {
    await transport.evaluate(({ observer }) => observer.disconnect())
    await transport.dispose()
  }
  await expect(page.locator('.clip').nth(1)).toHaveAccessibleName(/20001 to 51819 frames/)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await btn(page, 'Mute Pulse stereo').click()
  await btn(page, 'Export').click()
  const event = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const path = info.outputPath('punch.wav')
  await (await event).saveAs(path)
  const signal = decodeDownload(signalFile('Pulse stereo.flac')).samples,
    rendered = decodeDownload(path).samples
  expect(rendered.length).toBe(288000)
  expect(rendered.every((x, i) => x === (i < 40002 || i >= 103638 ? 0 : signal[i]))).toBe(true)
  await btn(page, 'Done').click()
  await page.getByTitle('Audio diagnostics', { exact: true }).click()
  const report = page.waitForEvent('download')
  await btn(page, 'Export diagnostics').click()
  const data = JSON.parse(readFileSync(await (await report).path(), 'utf8'))
  const enhanced = process.env.MX_ISOLATED === '1'
  expect(data.capabilities.isolation).toBe(enhanced)
  expect(data.audio.capturePath).toBe(enhanced ? 'shared' : 'transfer')
  expect(data.audio.gaps).toBe(0)
  expect(data.audio.inputClockLoss).toBe(0)
  expect(data.recording.incomplete).toBe(false)
  console.log('Punch verification', data.audio.capturePath, rendered.length / 2, 'frames')
  expect(errors).toEqual([])
})
