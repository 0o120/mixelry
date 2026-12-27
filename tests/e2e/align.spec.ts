import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { Project } from '../../src/model'
import { watch } from './support'
import { decodeDownload, wave } from './signals'

const RATE = 48000
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
const editor = (page: Page) => page.locator('.sync-editor')
const panel = (page: Page) => page.locator('.sync-review')
const upload = (name: string, buffer: Buffer) => ({ name, mimeType: 'audio/wav', buffer })

function generated(seconds: number) {
  let seed = 1303,
    s = 0,
    y = 0
  return Float32Array.from({ length: seconds * RATE }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    s = 0.55 * s + 0.45 * (seed / 2147483648 - 1)
    y = 0.65 * y + 0.35 * s
    return y * (0.6 + 0.32 * Math.sin(i * 0.0012))
  })
}

function encode(values: Float32Array, rate = RATE) {
  const output = wave(rate, values.length / rate, 31, 1)
  for (let i = 0; i < values.length; i++) output.writeInt16LE(Math.trunc(values[i] * 26000), 44 + i * 2)
  return output
}

async function open(page: Page, a: Buffer, b: Buffer) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles([upload('B.wav', b), upload('A.wav', a)])
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  await button(page, 'Analysis').click()
  await button(page, 'Align analysis').click()
  await expect(editor(page)).toBeVisible()
}

async function portable(page: Page) {
  await saved(page)
  await button(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const p: Project = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project
  return p.revisions.find((r) => r.id === p.head)!.song
}

test('level, polarity and null comparison use the measured graph without changing source placement', async ({
  page,
  browserName,
}, info) => {
  const errors = watch(page)
  if (browserName !== 'webkit')
    await page.addInitScript(() => {
      // Isolated test sink on the real worklet output. It neither replaces
      // the processor nor changes the samples sent to the muted test device.
      const Native = window.AudioWorkletNode
      class Measured extends Native {
        constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
          super(context, name, options)
          if (name !== 'mixelry.engine.1') return
          const scope = context.createAnalyser()
          scope.fftSize = 1024
          this.connect(scope)
          const data = new Float32Array(1024)
          Object.defineProperty(window, 'measureDryPeak', {
            value: () => {
              scope.getFloatTimeDomainData(data)
              let peak = 0
              for (const sample of data) peak = Math.max(peak, Math.abs(sample))
              return peak
            },
          })
        }
      }
      Object.defineProperty(window, 'AudioWorkletNode', { value: Measured })
    })
  const data = generated(6),
    lag = 1771
  const a = encode(data),
    b = Buffer.from(a)
  for (let i = 0; i < data.length; i++) {
    const value = Math.trunc(a.readInt16LE(44 + i * 2) / 2) * 2
    a.writeInt16LE(value, 44 + i * 2)
    b.writeInt16LE(i < lag ? 0 : -a.readInt16LE(44 + (i - lag) * 2) / 2, 44 + i * 2)
  }
  await open(page, a, b)
  await button(page, 'Measure alignment').click()
  await expect(panel(page)).toContainText('1771.00 fr')
  await expect(panel(page)).toContainText('Opposite')
  await expect(editor(page)).toContainText('6.02 dB')
  await page.getByLabel('Match level').check()
  await expect(panel(page)).toContainText('≤−160 dB')
  await button(page, 'Show matched waveforms').click()
  await page.getByRole('combobox', { name: 'Aligned waveform span' }).selectOption('64')
  await expect(panel(page).locator('.align-overlay svg')).toHaveAccessibleName(/64 samples/)
  await page.screenshot({ path: 'artifacts/align-' + info.project.name + '-waves.png' })
  if (browserName !== 'webkit') {
    const peak = () =>
      page.evaluate(
        () => (globalThis as typeof globalThis & { measureDryPeak?: () => number }).measureDryPeak?.() ?? -1,
      )
    const position = await page.locator('#clock').textContent()
    await page.getByLabel('Audition duration').selectOption('6')
    await button(page, 'Reference A').click()
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    await expect.poll(peak).toBeGreaterThan(0.01)
    const before = await page.locator('#clock').textContent()
    await button(page, 'Aligned target B').click()
    await expect(button(page, 'Aligned target B')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(peak).toBeGreaterThan(0.01)
    await expect.poll(() => page.locator('#clock').textContent()).not.toBe(before)
    await button(page, 'Difference A minus B').click()
    await expect(button(page, 'Difference A minus B')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(peak, { intervals: [100, 100, 100] }).toBeLessThan(1e-6)
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    console.log('Live matched difference peak', await peak())
    await button(page, 'Stop alignment audition').click()
    await expect(page.locator('#clock')).toHaveText(position!)
  }
  await button(page, 'Reject alignment').click()
  await expect(button(page, 'Apply alignment')).toHaveCount(0)
  const unchanged = await portable(page)
  expect(unchanged.tracks[0].clips[0]).toMatchObject({ offset: 0, start: 0, gainDb: 0 })
  await button(page, 'Measure alignment').click()
  await page.getByLabel('Match level').check()
  await button(page, 'Apply alignment').click()
  const song = await portable(page)
  expect(song.tracks[0].polarity).toBe(true)
  expect(song.tracks[0].clips[0]).toMatchObject({ offset: lag, start: 0, length: data.length - lag })
  expect(song.tracks[0].clips[0].gainDb).toBeCloseTo(6.0205999, 4)
  expect(errors).toEqual([])
})

test('mixed-rate nonlinear timing, anchor review, application and one-step undo survive reload', async ({
  page,
}, info) => {
  const errors = watch(page)
  const input = generated(8),
    n = input.length
  const points = [
    [0, 4000],
    [2.3 * RATE, 4055],
    [4.8 * RATE, 4267],
    [6.1 * RATE, 3990],
    [n, 4180],
  ]
  const lag = (t: number) => {
    const i = Math.max(
      1,
      points.findIndex((p) => p[0] >= t),
    )
    const [x, a] = points[i - 1],
      [y, b] = points[i]
    return a + ((t - x) * (b - a)) / (y - x)
  }
  const target = Float32Array.from({ length: 44100 * 8 }, (_, i) => {
    const t = (i * RATE) / 44100
    let at = t - 4000
    for (let j = 0; j < 6; j++) at = t - lag(at)
    const index = Math.floor(at),
      f = at - index
    return 0.7 * ((input[index] ?? 0) * (1 - f) + (input[index + 1] ?? 0) * f)
  })
  await open(page, encode(input), encode(target, 44100))
  await button(page, 'Measure alignment').click()
  await expect(panel(page)).toContainText('Consistent timing')
  await expect(page.getByLabel('Timing correction')).toHaveValue('anchors')
  await expect(panel(page)).toContainText('Peak')
  await button(page, 'Inspect middle').click()
  await expect(page.locator('#clock')).not.toHaveText('00:00.000')
  await editor(page).locator('summary').filter({ hasText: 'Edit timing anchors' }).click()
  await page.getByLabel('Timing anchor', { exact: true }).selectOption('1')
  const offset = page.getByLabel('Anchor lag', { exact: true })
  const measured = Number(await offset.inputValue())
  await offset.fill('-90000')
  await offset.press('Enter')
  await expect(button(page, 'Apply alignment')).toBeDisabled()
  await expect(editor(page).getByRole('alert')).toContainText('cross')
  await button(page, 'Reset timing anchors').click()
  await expect(button(page, 'Apply alignment')).toBeEnabled()
  await page.getByLabel('Timing anchor', { exact: true }).selectOption('1')
  await offset.fill(String(measured + 0.25))
  await offset.press('Enter')
  await expect(editor(page)).toContainText('Modified timing')
  await page.screenshot({ path: 'artifacts/align-' + info.project.name + '-anchors.png' })
  await button(page, 'Apply alignment').click()
  const first = (await portable(page)).tracks[0].clips[0]
  if (first.kind !== 'audio') throw Error('Expected audio')
  expect(first.warp?.length).toBeGreaterThanOrEqual(5)
  const pin = first.warp!.find((p) => Math.abs(p.frame - 2.3 * RATE) < 100)
  expect(pin).toBeTruthy()
  expect((pin!.source * RATE) / 44100 - pin!.frame).toBeCloseTo(measured + 0.25, 3)
  await button(page, 'Undo').click()
  const undone = (await portable(page)).tracks[0].clips[0]
  expect(undone).not.toHaveProperty('warp')
  expect(undone).toMatchObject({ offset: 0, length: n })
  await button(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await saved(page)
  expect((await portable(page)).tracks[0].clips[0]).toEqual(first)
  expect(errors).toEqual([])
})

test('repeated material provides no automatic alignment action', async ({ page }) => {
  const errors = watch(page)
  const data = generated(4)
  const period = 18971
  const repeated = encode(Float32Array.from(data, (_, i) => data[i % period]))
  await open(page, repeated, repeated)
  const limit = page.getByLabel('Offset search')
  await limit.fill('0.05')
  await limit.press('Enter')
  await button(page, 'Measure alignment').click()
  await expect(editor(page)).toContainText('Original timing retained')
  await expect(button(page, 'Apply alignment')).toHaveCount(0)
  await expect(button(page, 'Difference A minus B')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a reversed target retains channel direction and nulls against its reference in a downloaded float mix', async ({
  page,
}, info) => {
  const errors = watch(page)
  const reference = generated(4),
    lag = 4321
  const delayed = new Float32Array(reference.length)
  delayed.set(reference.subarray(0, reference.length - lag), lag)
  await open(page, encode(reference), encode(delayed.reverse()))
  await button(page, 'Clip editor').click()
  await button(page, 'Reverse').click()
  await expect(button(page, 'Reverse')).toHaveAttribute('aria-pressed', 'true')
  const before = await portable(page)
  const original = before.tracks[0].clips[0]
  expect(original).toMatchObject({ reverse: true, offset: 0, length: reference.length })
  await button(page, 'Analysis').click()
  await button(page, 'Align analysis').click()
  await expect(editor(page)).toContainText('Reversed')
  await button(page, 'Measure alignment').click()
  await expect(panel(page)).toContainText('4321.00 fr')
  await expect(panel(page)).toContainText('≤−160 dB')
  await expect(editor(page)).toContainText('Lead-in trimmed before zero.')
  await page.getByLabel('Invert target track').check()
  await button(page, 'Apply alignment').click()
  const aligned = await portable(page)
  expect(aligned.tracks[0].clips[0]).toMatchObject({ ...original, length: reference.length - lag })
  expect(aligned.tracks[0].polarity).toBe(true)
  await button(page, 'Undo').click()
  await saved(page)
  const undo = await portable(page)
  expect(undo.tracks[0].clips[0]).toEqual(original)
  await button(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await saved(page)
  await button(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const event = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  const target = info.outputPath('reverse-null.wav')
  await (await event).saveAs(target)
  const { samples, frames } = decodeDownload(target)
  expect(frames).toBe(reference.length)
  let peak = 0,
    tail = 0
  for (let i = 0; i < frames; i++)
    for (let ch = 0; ch < 2; ch++) {
      const value = Math.abs(samples[i * 2 + ch])
      if (i < frames - lag) peak = Math.max(peak, value)
      else tail = Math.max(tail, value)
    }
  expect(peak).toBeLessThan(1e-7)
  expect(tail).toBeGreaterThan(0.01)
  console.log('Reversed alignment exported overlap and tail peaks', peak, tail)
  expect(errors).toEqual([])
})
