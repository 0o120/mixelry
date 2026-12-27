import { test, expect, type Page } from '@playwright/test'
import { holdWorklet, watch } from './support'
import { signalFile, decodeDownload, wave } from './signals'
import { send, simulatedPorts, unplug } from './virtual-midi'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const pick = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
async function prepare(page: Page, both = false) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[type=file]')
    .setInputFiles((both ? ['Pulse stereo.flac', 'Drift check.wav'] : ['Pulse stereo.flac']).map(signalFile))
  await expect(page.locator('.clip')).toHaveCount(both ? 2 : 1)
  await btn(page, 'Performance').click()
  await btn(page, 'Create live set').click()
  await pick(page, 'Launch grid').selectOption('beat')
  await page.getByTitle('Select Scene 1 · Pulse stereo', { exact: true }).click()
  await pick(page, 'Fill from track').selectOption({ index: 1 })
  await pick(page, 'Cell launch mode').selectOption('gate')
  return errors
}

test('a released gate during cold startup cannot leave a hidden playing graph', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const resume = await holdWorklet(page)
  try {
    const errors = await prepare(page)
    const fire = btn(page, 'Launch Scene 1 · Pulse stereo')
    await fire.focus()
    await page.keyboard.down('Enter')
    await page.waitForFunction(() => document.documentElement.dataset.engineWaiting === 'true')
    await expect(page.locator('.live-slot.queued')).toHaveCount(1)
    await page.keyboard.up('Enter')
    await expect(page.locator('.live-slot.queued')).toHaveCount(0)
    await resume()
    await page.waitForFunction(() => document.documentElement.dataset.engineReady === 'true')
    // Give the cancelled request enough time to return from the real worklet.
    await page.waitForTimeout(420)
    await expect(page.locator('#transport-state')).toHaveText('Stopped')
    await expect(page.locator('.live-slot.sounding')).toHaveCount(0)
    await expect(page.locator('#clock')).toHaveText('00:00.000')
    await fire.focus()
    await page.keyboard.down('Enter')
    await expect(page.locator('.live-slot.sounding')).toHaveCount(1)
    await btn(page, 'Performance MIDI').focus()
    await page.keyboard.up('Enter')
    await expect(page.locator('.live-slot.sounding')).toHaveCount(0)
    await btn(page, 'Stop').click()
    expect(errors).toEqual([])
  } finally {
    if (!page.isClosed()) await resume()
  }
})

test('releasing one gate before the bar leaves the other queued track intact', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const errors = await prepare(page, true)
  await page.getByTitle('Select Scene 1 · Drift check', { exact: true }).click()
  await pick(page, 'Fill from track').selectOption({ index: 1 })
  await pick(page, 'Launch grid').selectOption('two')
  await btn(page, 'Play').click()
  await expect(page.locator('#transport-state')).toHaveText('Playing')
  const other = btn(page, 'Launch Scene 1 · Drift check')
  await other.click()
  await expect(page.locator('.live-slot.queued')).toHaveCount(1)
  const gate = btn(page, 'Launch Scene 1 · Pulse stereo')
  await gate.focus()
  await page.keyboard.down('Enter')
  await expect(page.locator('.live-slot.queued')).toHaveCount(2)
  await page.keyboard.up('Enter')
  await expect(page.locator('.live-slot.queued')).toHaveCount(1)
  await expect(page.locator('.live-slot.queued .live-label')).toHaveAccessibleName(
    'Select Scene 1 · Drift check · Queued Loop',
  )
  await expect(page.locator('.live-slot.sounding')).toContainText('Drift check')
  await expect(page.locator('.live-slot.sounding')).toHaveCount(1)
  await btn(page, 'Stop').click()
  expect(errors).toEqual([])
})

test('live pad learn prevents conflicts, releases gates on disconnect and restores assignments', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  await simulatedPorts(page)
  const errors = await prepare(page)
  await btn(page, 'Performance MIDI').click()
  await btn(page, 'Enable MIDI').click()
  await pick(page, 'MIDI input').selectOption('test-input')
  await btn(page, 'Close').click()
  await btn(page, 'Learn cell pad').click()
  await send(page, [0x90, 60, 82])
  await send(page, [0x80, 60, 0])
  await expect(btn(page, 'Clear cell pad · C4 ×')).toContainText('C4')
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await btn(page, 'Learn scene pad').click()
  await send(page, [0x90, 60, 110])
  await send(page, [0x80, 60, 0])
  await expect(page.getByRole('alert')).toContainText('already launches a cell')
  await expect(btn(page, 'Map scene')).toHaveAttribute('aria-pressed', 'false')
  await btn(page, 'Learn scene pad').click()
  await send(page, [0x90, 62, 85])
  await send(page, [0x80, 62, 0])
  await expect(btn(page, 'Clear scene pad · D4 ×')).toContainText('D4')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-live-pads.png' })
  await send(page, [0x90, 60, 100])
  await expect(page.locator('.live-slot.sounding')).toHaveCount(1)
  await unplug(page, 'disconnected')
  await expect(page.locator('.live-slot.sounding')).toHaveCount(0)
  await btn(page, 'Stop').click()
  await unplug(page, 'connected')
  await send(page, [0x90, 62, 100])
  await send(page, [0x80, 62, 0])
  await expect(page.locator('.live-slot.sounding')).toHaveCount(1)
  await btn(page, 'Stop').click()
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Performance').click()
  await page.getByTitle('Select Scene 1 · Pulse stereo', { exact: true }).click()
  await expect(btn(page, 'Clear scene pad · D4 ×')).toContainText('D4')
  await expect(btn(page, 'Clear cell pad · C4 ×')).toContainText('C4')
  await btn(page, 'Clear cell pad · C4 ×').click()
  await expect(btn(page, 'Map cell')).toHaveAttribute('aria-pressed', 'false')
  await btn(page, 'Undo').click()
  await expect(btn(page, 'Clear cell pad · C4 ×')).toContainText('C4')
  expect(errors).toEqual([])
})

test('capture a layer curve with a cell offset and verify the decoded gain on each frame across the cut', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const errors = await prepare(page)
  await pick(page, 'Cell launch mode').selectOption('toggle')
  const number = async (name: string, n: number) => {
    const input = page.getByRole('spinbutton', { name, exact: true })
    await input.fill(String(n))
    await input.press('Enter')
  }
  await number('Cell gain', -3)
  await page.getByText(/Layer gain · 0 points/).click()
  await number('Layer gain value', -2)
  await number('Layer gain curve', 0.5)
  await number('Layer gain frame', 24000)
  await number('Layer gain value', -10)
  await expect(page.getByText(/Layer gain · 2 points/)).toBeVisible()
  const graph = page.locator('.cell-curve')
  await graph.scrollIntoViewIfNeeded()
  const r = (await graph.boundingBox())!
  await page.mouse.move(r.x + 0.72 * r.width, r.y + 0.5 * r.height)
  await page.mouse.down()
  await page.mouse.move(r.x + 0.84 * r.width, r.y + 0.61 * r.height, { steps: 6 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.getByText(/Layer gain · 2 points/)).toBeVisible()
  await btn(page, 'Read layer envelope').click()
  await expect(btn(page, 'Read layer envelope')).toHaveAttribute('aria-pressed', 'false')
  await btn(page, 'Undo').click()
  await expect(btn(page, 'Read layer envelope')).toHaveAttribute('aria-pressed', 'true')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-cell-envelope.png' })
  await btn(page, 'Capture launches').click()
  await btn(page, 'Launch Scene 1').click()
  await expect(page.locator('#clock')).toHaveText(/^00:0[1-2]/)
  await btn(page, 'Stop').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  const labels = await page
    .locator('.clip')
    .evaluateAll((list) => list.map((c) => c.getAttribute('aria-label')!))
  const boundary = Number(labels.find((s) => s.includes('· 0 to '))!.match(/0 to (\d+)/)![1])
  expect(boundary).toBeGreaterThan(40000)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  await btn(page, 'Export').click()
  await pick(page, 'Bit depth').selectOption('32')
  const event = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const path = info.outputPath('layer.wav')
  await (await event).saveAs(path)
  const mix = decodeDownload(path),
    source = decodeDownload(signalFile('Pulse stereo.flac'))
  expect(mix.frames).toBe(source.frames)
  let worst = 0
  for (let i = 0; i < mix.frames; i++) {
    const db = i >= boundary ? 0 : -5 - 8 * Math.min(1, i / 24000) ** 2.5
    for (let side = 0; side < 2; side++)
      worst = Math.max(
        worst,
        Math.abs(mix.samples[i * 2 + side] - source.samples[i * 2 + side] * 10 ** (db / 20)),
      )
  }
  console.log('cell envelope max residual', worst, 'return to timeline', boundary)
  expect(worst).toBeLessThan(1e-6)
  expect(errors).toEqual([])
})

test('following a second scene updates the sounding pad and stops its one shot on the audible clock', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'Cue.wav', mimeType: 'audio/wav', buffer: wave(48000, 1) })
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Performance').click()
  await btn(page, 'Create live set').click()
  for (const scene of [1, 2]) {
    await page.getByTitle('Select Scene ' + scene + ' · Cue', { exact: true }).click()
    await pick(page, 'Fill from track').selectOption({ index: 1 })
    if (scene === 1) await pick(page, 'Follow action').selectOption('next')
    else await pick(page, 'Cell launch mode').selectOption('once')
  }
  const one = btn(page, 'Launch Scene 1 · Cue'),
    two = btn(page, 'Launch Scene 2 · Cue')
  await btn(page, 'Capture launches').click()
  await btn(page, 'Launch Scene 1').click()
  await expect(one).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.live-slot.sounding')).toHaveAttribute('data-pass', '1')
  await expect(two).toHaveAttribute('aria-pressed', 'true')
  await expect(one).toHaveAttribute('aria-pressed', 'false')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-follow.png' })
  await expect(page.locator('.live-slot.sounding')).toHaveCount(0)
  await btn(page, 'Stop').click()
  await btn(page, 'Fit song').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  await expect(page.locator('.clip').nth(0)).toHaveAccessibleName(/0 to 48000 frames/)
  await expect(page.locator('.clip').nth(1)).toHaveAccessibleName(/48000 to 96000 frames/)
  expect(errors).toEqual([])
})

test('Play before the first worklet loads still quantizes a launch and cancels only the released gate', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const resume = await holdWorklet(page)
  try {
    const errors = await prepare(page, true)
    await page.getByTitle('Select Scene 1 · Drift check', { exact: true }).click()
    await pick(page, 'Fill from track').selectOption({ index: 1 })
    await pick(page, 'Launch grid').selectOption('two')
    await btn(page, 'Play').click()
    await page.waitForFunction(() => document.documentElement.dataset.engineWaiting === 'true')
    await expect(page.locator('#transport-state')).toHaveText('Starting…')
    await btn(page, 'Launch Scene 1 · Drift check').click()
    await expect(page.getByText('Queued · 00:04.000', { exact: true })).toBeVisible()
    await btn(page, 'Launch Scene 1 · Pulse stereo').focus()
    await page.keyboard.down('Enter')
    await expect(page.locator('.live-slot.queued')).toHaveCount(2)
    await page.keyboard.up('Enter')
    await expect(page.locator('.live-slot.queued')).toHaveCount(1)
    await expect(page.locator('.live-slot.sounding')).toHaveCount(0)
    await resume()
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    await expect(page.getByText('Queued · 00:04.000', { exact: true })).toBeVisible()
    await expect(page.locator('.live-slot.queued .live-label')).toHaveAccessibleName(
      'Select Scene 1 · Drift check · Queued Loop',
    )
    await expect(page.locator('.live-slot.sounding')).toContainText('Drift check')
    await expect(page.locator('.live-slot.sounding')).toHaveCount(1)
    await btn(page, 'Stop').click()
    expect(errors).toEqual([])
  } finally {
    if (!page.isClosed()) await resume()
  }
})

test('Stop before the first Play completes drops queued launches without starting the graph', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const resume = await holdWorklet(page)
  try {
    const errors = await prepare(page)
    await btn(page, 'Play').click()
    await page.waitForFunction(() => document.documentElement.dataset.engineWaiting === 'true')
    await btn(page, 'Launch Scene 1 · Pulse stereo').focus()
    await page.keyboard.down('Enter')
    await expect(page.locator('.live-slot.queued')).toHaveCount(1)
    await btn(page, 'Stop').click()
    await page.keyboard.up('Enter')
    await resume()
    await page.waitForFunction(() => document.documentElement.dataset.engineReady === 'true')
    await page.waitForTimeout(350)
    await expect(page.locator('#transport-state')).toHaveText('Stopped')
    await expect(page.locator('.live-slot.queued,.live-slot.sounding')).toHaveCount(0)
    await expect(page.locator('#clock')).toHaveText('00:00.000')
    expect(errors).toEqual([])
  } finally {
    if (!page.isClosed()) await resume()
  }
})
