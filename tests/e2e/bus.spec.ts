import { test, expect } from '@playwright/test'
import { watch } from './support'
import { signalFile, decodeDownload, wave } from './signals'
type Evidence = {
  ready: boolean
  first: number
  release?: number
  midpoint?: boolean
  delay: number
  quantum: number
  sampleRate: number
  samples: number[]
  error?: string
}
declare global {
  interface Window {
    __mixelryBusEvidence?: Evidence
  }
}
test('real mixed-rate import, live worklet stereo samples against independent float download', async ({
  page,
  browserName,
}, info) => {
  test.skip(
    process.env.MX_PROBE !== '1' || browserName === 'webkit',
    'Only for an instrumented Web Audio test build',
  )
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[type=file]')
    .setInputFiles([signalFile('Drift check.wav'), signalFile('Pulse stereo.flac')])
  await expect(page.locator('.clip')).toHaveCount(2)
  await page.getByRole('button', { name: 'Effects · Drift check' }).click()
  await page.getByRole('combobox', { name: 'Add effect' }).selectOption('eq')
  await page.getByRole('button', { name: 'Close inspector' }).click()
  await page.getByRole('button', { name: 'Automation · Drift check' }).click()
  await page.getByRole('button', { name: 'Ramp across selection or loop' }).click()
  const curve = page.getByRole('spinbutton', { name: 'Point curve' })
  await curve.fill('-0.3')
  await curve.press('Enter')
  await page.getByRole('button', { name: 'Prepare signal observer' }).click()
  await page.waitForFunction(() => window.__mixelryBusEvidence?.ready || window.__mixelryBusEvidence?.error)
  expect(await page.evaluate(() => window.__mixelryBusEvidence?.error)).toBeFalsy()
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.waitForFunction(() => !!window.__mixelryBusEvidence?.samples)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  const measured = await page.evaluate(() => window.__mixelryBusEvidence!)
  expect(measured.sampleRate).toBe(48000)
  expect(measured.samples).toHaveLength(48000)
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const event = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Render mix', exact: true }).click()
  const output = info.outputPath('offline.wav')
  await (await event).saveAs(output)
  const { samples } = decodeDownload(output)
  expect(samples.length).toBeGreaterThan(measured.samples.length)
  let max = 0
  for (let i = 0; i < measured.samples.length; i++)
    max = Math.max(max, Math.abs(samples[i] - measured.samples[i]))
  expect(measured.samples[24000]).toBeGreaterThan(0.7)
  expect(measured.samples[24081]).toBeLessThan(-0.8)
  expect(max).toBeLessThan(2e-7)
  console.log(
    JSON.stringify({
      browser: info.project.name,
      quantum: measured.quantum,
      rate: measured.sampleRate,
      max,
      warmClickToBusMessageMs: measured.delay,
    }),
  )
  expect(errors).toEqual([])
})

test('already playing Ctrl edge moves the timing immediately without transposing and returns seamlessly to the exact finished mix', async ({
  page,
  browserName,
}, info) => {
  test.skip(process.env.MX_PROBE !== '1' || browserName === 'webkit', 'Requires the observation-only worklet')
  const errors = watch(page)
  const buffer = wave(48000, 8)
  for (let i = 0; i < 8 * 48000; i++) {
    const freq = i < 96000 ? 997 : i < 192000 ? 499 : 1291
    const value = Math.round(6464 * Math.cos((2 * Math.PI * i * freq) / 48000))
    buffer.writeInt16LE(value, 44 + i * 4)
    buffer.writeInt16LE(-value, 46 + i * 4)
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  let release!: () => void,
    delayed = false
  const hold = new Promise<void>((r) => {
    release = r
  })
  await page.route('**/stretch-groups-*.js', async (route) => {
    delayed = true
    await hold
    await route.continue()
  })
  await page.goto('./?probe=stretch')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Three frequencies.wav', mimeType: 'audio/wav', buffer })
  const clip = page.locator('.clip')
  await expect(clip).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await button('Zoom out').click()
  const box = (await clip.boundingBox())!
  await button('Prepare signal observer').click()
  await page.waitForFunction(() => window.__mixelryBusEvidence?.ready)
  try {
    await button('Play').click()
    await page.waitForFunction(() => window.__mixelryBusEvidence?.first !== undefined)
    const x = box.x + box.width - 4,
      y = box.y + box.height * 0.67
    await page.keyboard.down('Control')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + box.width * 0.5, y, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Control')
    await expect(clip).toHaveAccessibleName(/0 to 576000 frames/)
    await expect.poll(() => delayed).toBe(true)
    await page.waitForFunction(() => window.__mixelryBusEvidence?.midpoint)
    await expect(page.locator('.stretch-progress')).toContainText('Stretching')
  } finally {
    release()
  }
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.waitForFunction(() => window.__mixelryBusEvidence?.samples)
  await button('Stop').click()
  const result = await page.evaluate(() => {
    const { samples, sampleRate, release } = window.__mixelryBusEvidence!
    const data = new Uint8Array(Float32Array.from(samples).buffer)
    let encoded = ''
    for (let i = 0; i < data.length; i += 16384)
      encoded += String.fromCharCode(...data.subarray(i, i + 16384))
    return { sampleRate, release, pcm: btoa(encoded) }
  })
  expect(result.sampleRate).toBe(48000)
  expect(result.release).toBeLessThan(48000)
  const bytes = Buffer.from(result.pcm, 'base64'),
    data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
  expect(data.length).toBe(672000)
  let silent = 0,
    run = 0,
    maxStep = 0,
    polarity = 0
  for (let i = 0; i < data.length; i += 2) {
    const x = data[i]
    run = Math.abs(x) < 1e-8 ? run + 1 : 0
    silent = Math.max(silent, run)
    polarity = Math.max(polarity, Math.abs(x + data[i + 1]))
    if (i) maxStep = Math.max(maxStep, Math.abs(x - data[i - 2]))
  }
  function hz(start: number) {
    const crossings = []
    for (let i = start; i < start + 12000; i++)
      if (data[i * 2] < 0 && data[i * 2 + 2] >= 0)
        crossings.push(i - data[i * 2] / (data[i * 2 + 2] - data[i * 2]))
    return (48000 * (crossings.length - 1)) / (crossings.at(-1)! - crossings[0])
  }
  const observed = [hz(60000), hz(113000), hz(151000), hz(230000), hz(302000)]
  await button('Export').click()
  await page.getByRole('combobox', { name: 'Bit depth', exact: true }).selectOption('32')
  const download = page.waitForEvent('download')
  await button('Render mix').click()
  const output = info.outputPath('complete.wav')
  await (await download).saveAs(output)
  const { samples, frames } = decodeDownload(output)
  let residual = 0
  for (let i = 48000 * 2 * 5.5; i < data.length; i++)
    residual = Math.max(residual, Math.abs(data[i] - samples[i]))
  console.log(
    JSON.stringify({
      browser: info.project.name,
      release: result.release,
      frequencies: observed,
      silent,
      maxStep,
      polarity,
      residual,
    }),
  )
  expect(frames).toBe(576000)
  for (const [j, f] of [997, 997, 499, 499, 1291].entries())
    expect(Math.abs(observed[j] - f)).toBeLessThan(0.5)
  expect(maxStep).toBeLessThan(0.2)
  expect(silent).toBeLessThan(5)
  expect(polarity).toBeLessThan(0.00001)
  expect(residual).toBeLessThan(2e-7)
  expect(errors).toEqual([])
})
