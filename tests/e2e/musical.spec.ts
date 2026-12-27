import { expect, test, type Page } from '@playwright/test'
import { accessibleMedia } from '../../scripts/media-a11y'
import { decodeDownload, wave } from './signals'
import { watch } from './support'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const spin = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true })
const menu = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const check = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true })
const rate = 48000

async function number(page: Page, name: string, value: number) {
  const field = spin(page, name)
  await field.fill(String(value))
  await field.press('Enter')
  await expect(field).toHaveValue(String(value))
}
async function start(page: Page, name: string, buffer: Buffer) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'audio/wav', buffer })
  await expect(page.locator('.clip')).toHaveCount(1)
  return errors
}
async function print(page: Page, out: string) {
  await button(page, 'Export').click()
  await page.getByLabel('Bit depth').selectOption('32')
  const next = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  await (await next).saveAs(out)
  await button(page, 'Done').click()
  return decodeDownload(out)
}
async function beats(page: Page) {
  await button(page, 'Analysis').click()
  await button(page, 'Beats analysis').click()
  await button(page, 'Detect beats').click()
  await expect(spin(page, 'Suggested tempo')).toHaveValue('120')
}
function oscillator(hz: number, sampleRate: number, seconds: number) {
  const file = wave(sampleRate, seconds)
  for (let i = 0; i < seconds * sampleRate; i++) {
    const sample = Math.round(9600 * Math.sin((2 * Math.PI * hz * i) / sampleRate))
    file.writeInt16LE(sample, 44 + i * 4)
    file.writeInt16LE(-sample, 46 + i * 4)
  }
  return file
}
function hz(data: Float32Array, a: number, b: number) {
  const times: number[] = []
  for (let i = Math.round(a * rate); i < Math.round(b * rate); i++) {
    const x = data[2 * i],
      y = data[2 * i - 2]
    if (x >= 0 && y < 0) times.push(i - x / (x - y))
    if (x !== -data[2 * i + 1]) throw new Error('Stereo null lost at frame ' + i)
  }
  return ((times.length - 1) * rate) / (times.at(-1)! - times[0])
}

test('measured rhythm, editable anchors, markers and reversible elastic render preserve aligned snap and gain points', async ({
  page,
}, info) => {
  const buffer = wave(rate, 6, 223, 1)
  buffer.fill(0, 44)
  for (let i = 0; i < 12; i++) buffer.writeInt16LE(i % 4 ? 12000 : 23000, 44 + 2 * (320 + 24000 * i))
  const errors = await start(page, 'Calibration pulses.wav', buffer)
  await button(page, 'Automation').click()
  await menu(page, 'Automation parameter').selectOption('clipGain')
  await button(page, 'Add point at playhead').click()
  await number(page, 'Point frame', 24320)
  await number(page, 'Point value', -4)
  await number(page, 'Tempo BPM', 144)
  await beats(page)
  await expect(page.locator('.beat-tool')).toContainText('12 onsets')
  await expect(spin(page, 'First beat')).toHaveValue('320')
  await button(page, 'Half tempo').click()
  await expect(spin(page, 'Suggested tempo')).toHaveValue('60')
  await button(page, 'Double tempo').click()
  await number(page, 'Beat number', 2)
  const point = spin(page, 'Beat anchor')
  await expect(point).toHaveValue('24320')
  const strip = page.getByRole('slider', { name: 'Transient positions' })
  await strip.press('Shift+ArrowRight')
  await expect(point).toHaveValue('24321')
  const bounds = (await strip.boundingBox())!
  const x = bounds.x + (24321 / 288000) * bounds.width,
    y = bounds.y + 15
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 25, y, { steps: 5 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(point).toHaveValue('24321')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 15, y, { steps: 4 })
  await page.mouse.up()
  expect(Number(await point.inputValue())).toBeGreaterThan(24321)
  await number(page, 'Beat anchor', 24110)
  await button(page, 'Snap beats to transients').click()
  await expect(point).toHaveValue('24320')
  await button(page, 'Mark beat grid').click()
  await expect(button(page, 'Beat 1')).toBeAttached()
  await button(page, 'Save beat snap points').click()
  const guides = page.locator('.transient-handle')
  await expect(guides).toHaveCount(12)
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-beats.png' })
  await accessibleMedia(page, info, '.musical')
  await button(page, 'Warp to project tempo').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 244000 frames/)
  await button(page, 'Clip editor').click()
  await button(page, 'Warp and tune').click()
  await expect(spin(page, 'Warp frame 2')).toHaveValue('20320')
  await expect(spin(page, 'Warp source 2')).toHaveValue('24320')
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 288000 frames/)
  await beats(page)
  await button(page, 'Render elastic beats').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 244000 frames/)
  await expect(page.locator('.asset')).toHaveCount(2)
  await expect(guides).toHaveCount(12)
  const position = await page
    .locator('.clip')
    .evaluate(
      (el) =>
        parseFloat(el.querySelectorAll<HTMLElement>('.transient-handle')[1].style.left) /
        parseFloat((el as HTMLElement).style.width),
    )
  expect(Math.abs(position - 20320 / 244000)).toBeLessThan(0.0001)
  await button(page, 'Automation').click()
  await expect(menu(page, 'Automation parameter')).toHaveValue('clipGain')
  await expect(button(page, 'Point 20320 at -4 dB')).toBeAttached()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 244000 frames/)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 288000 frames/)
  await beats(page)
  await button(page, 'Slice transients').click()
  await expect(page.locator('.clip')).toHaveCount(13)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('selection tuning with strength, temporary A/B, verified float mix, undo and signed-bend extraction', async ({
  page,
  browserName,
}, info) => {
  const errors = await start(page, 'Measurement.wav', oscillator(444, 44100, 4))
  await page.locator('.position').click()
  await number(page, 'Selection start', 24000)
  await number(page, 'Selection end', 120000)
  await button(page, 'Close').click()
  await button(page, 'Analysis').click()
  await button(page, 'Pitch analysis').click()
  await check(page, 'Time selection').check()
  await menu(page, 'Analysis channel').selectOption('1')
  await button(page, 'Track pitch').click()
  await expect(page.locator('.pitch-notes')).toContainText('A4 +15.7 ct')
  await button(page, 'Auto-tune notes').click()
  await expect(check(page, 'Correct note 1')).toBeChecked()
  await number(page, 'Correction strength', 50)
  await expect(page.locator('.pitch-notes')).toContainText('→ A4 +8 ct')
  await number(page, 'Pitch offset 1', 1)
  await expect(page.locator('.pitch-notes')).toContainText('A♯4')
  await button(page, 'Clear corrections').click()
  await expect(button(page, 'Correct pitch')).toBeDisabled()
  await check(page, 'Correct note 1').check()
  if (browserName === 'chromium') {
    await button(page, 'Prepare tuning preview').click()
    await expect(button(page, 'Corrected B')).toBeVisible()
    await expect(page.locator('.asset')).toHaveCount(1)
    await button(page, 'Corrected B').click()
    await expect(button(page, 'Corrected B')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Original A').click()
    await expect(button(page, 'Original A')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Stop tuning preview').click()
    await expect(page.locator('#transport-state')).toHaveText('Stopped')
  }
  await page.screenshot({ path: 'artifacts/media-' + info.project.name + '-pitch.png' })
  await accessibleMedia(page, info, '.musical')
  await button(page, 'Correct pitch').click()
  await expect(page.locator('.asset')).toHaveCount(2)
  await expect(page.locator('.clip')).toHaveCount(3)
  await expect(page.locator('.clip').nth(1)).toHaveAccessibleName(/24000 to 120000 frames/)
  const printed = await print(page, info.outputPath('tuned.wav'))
  expect(printed.frames).toBe(192000)
  expect(hz(printed.samples, 0.1, 0.4)).toBeCloseTo(444, 2)
  expect(hz(printed.samples, 0.8, 2.3)).toBeCloseTo(Math.sqrt(440 * 444), 2)
  expect(hz(printed.samples, 2.65, 3.95)).toBeCloseTo(444, 2)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Redo').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  await button(page, 'Track pitch').click()
  await check(page, 'Include bends').check()
  await button(page, 'Extract MIDI').click()
  await expect(page.locator('.note').first()).toBeVisible()
  await expect(button(page, 'Mute Measurement · pitch')).toHaveAttribute('aria-pressed', 'true')
  await menu(page, 'Note expression').selectOption('-1')
  await expect(page.locator('.cc-lane i').first()).toBeAttached()
  expect(errors).toEqual([])
})

test('stereo guide channel transfers a measured sixteenth offset to a muted extracted MIDI clip', async ({
  page,
}) => {
  const bytes = wave(rate, 6)
  bytes.fill(0, 44)
  for (let i = 0; i < 48; i++) {
    const at = 320 + i * 6000 + (i % 2 ? 700 : 0)
    bytes.writeInt16LE(i % 4 ? 6000 : 23000, 44 + at * 4)
  }
  for (let i = 6000; i < 14400; i++)
    bytes.writeInt16LE(Math.round(10000 * Math.sin(((i - 6000) * 2 * Math.PI * 444) / rate)), 46 + i * 4)
  const errors = await start(page, 'Two probes.wav', bytes)
  await button(page, 'Analysis').click()
  await button(page, 'Pitch analysis').click()
  await menu(page, 'Analysis channel').selectOption('1')
  await button(page, 'Track pitch').click()
  await button(page, 'Extract MIDI').click()
  await expect(page.locator('.note')).toHaveAccessibleName(/A4 note, tick 240,/)
  await button(page, 'Analysis').click()
  await button(page, 'Beats analysis').click()
  await menu(page, 'Analysis channel').selectOption('0')
  await button(page, 'Detect beats').click()
  await expect(page.locator('.beat-tool')).toContainText('48 onsets')
  await number(page, 'Suggested tempo', 120)
  await number(page, 'First beat', 320)
  await menu(page, 'Groove destination').selectOption({ index: 1 })
  await number(page, 'Groove strength', 100)
  await number(page, 'Groove swing', 10)
  await number(page, 'Groove velocity', 100)
  await button(page, 'Apply groove').click()
  await button(page, 'Piano roll').click()
  await expect(page.locator('.note')).toHaveAccessibleName(/A4 note, tick 292, velocity 53/)
  await button(page, 'Undo').click()
  await expect(page.locator('.note')).toHaveAccessibleName(/A4 note, tick 240,/)
  expect(errors).toEqual([])
})
