import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync, writeFileSync } from 'node:fs'
import { head } from '../../src/domain'
import type { Project } from '../../src/model'
import { decodeDownload, wave } from './signals'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const panel = (p: Page) => p.getByRole('dialog', { name: 'Vocal studio' })
const action = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true })
const pick = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
const carrier = 230
function tone(rate = 48000, seconds = 5) {
  const data = wave(rate, seconds, 0, 1)
  for (let i = 0; i < rate * seconds; i++) {
    const phase = (2 * Math.PI * carrier * i) / rate
    data.writeInt16LE(Math.round(7200 * (Math.sin(phase) + 0.2 * Math.sin(phase * 2))), 44 + i * 2)
  }
  return { name: 'Pitch reference.wav', mimeType: 'audio/wav', buffer: data }
}
function frequency(data: Float32Array, rate: number, channels: number) {
  const frames = data.length / channels,
    edges: number[] = []
  for (let i = Math.round(rate * 0.25); i < frames - rate * 0.08; i++) {
    const a = data[(i - 1) * channels],
      b = data[i * channels]
    if (a <= 0 && b > 0) edges.push(i - b / (b - a))
  }
  return ((edges.length - 1) * rate) / (edges.at(-1)! - edges[0])
}
async function studio(page: Page) {
  await button(page, 'Studio tools').click()
  await page.getByRole('searchbox', { name: 'Find a tool' }).fill('Vocal studio')
  await page.getByRole('searchbox', { name: 'Find a tool' }).press('Enter')
  await expect(panel(page)).toBeVisible()
}
async function hard(page: Page) {
  await action(page, 'Hard tune').click()
  await pick(page, 'Root note').selectOption('9')
  await pick(page, 'Tuning scale').selectOption('1')
  await expect(action(page, 'Allow A')).toHaveAttribute('aria-pressed', 'true')
  await expect(action(page, 'Allow A♯')).toHaveAttribute('aria-pressed', 'false')
}
async function mix(page: Page) {
  await button(page, 'Export').click()
  await pick(page, 'Bit depth').selectOption('32')
  const wav = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  const result = decodeDownload(await (await wav).path())
  await page.keyboard.press('Escape')
  return result
}
test('Vocal studio auditions a disposable pair, changes the target live and saves an undoable insert with delay-compensated export', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'AudioWorklet unavailable in Windows Playwright WebKit')
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(tone())
  await expect(page.locator('.clip')).toHaveCount(1)
  await studio(page)
  await hard(page)
  await action(page, 'Detect key').click()
  await expect(panel(page).locator('.vt-key [role=status]')).toBeVisible()
  await page.screenshot({ path: info.outputPath('vocal-studio.png') })
  await action(page, 'B · Tuned').click()
  await expect(panel(page).getByTestId('vocal-hz')).toHaveText('A♯3')
  await expect(panel(page).getByTestId('vocal-target')).toHaveText('A3')
  await page.screenshot({ path: info.outputPath('tuning.png') })
  await action(page, 'Allow A♯').click()
  await expect(panel(page).getByTestId('vocal-target')).toHaveText('A♯3')
  await page.keyboard.press('Space')
  await expect(action(page, 'Stop vocal preview')).toHaveCount(0)
  await expect(action(page, 'Allow A♯')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Space')
  await expect(action(page, 'B · Tuned')).toHaveAttribute('aria-pressed', 'true')
  await action(page, 'A · Bypass').click()
  await expect(action(page, 'A · Bypass')).toHaveAttribute('aria-pressed', 'true')
  await action(page, 'Difference').click()
  await expect(action(page, 'Difference')).toHaveAttribute('aria-pressed', 'true')
  await action(page, 'Stop vocal preview').click()
  await action(page, 'Close').click()
  await studio(page)
  await expect(action(page, 'Add Vocal tune')).toBeEnabled()
  await hard(page)
  const range = panel(page).getByRole('slider', { name: 'Breath protection' })
  await range.hover()
  await page.mouse.wheel(0, -100)
  await expect(range).toHaveValue('78')
  await action(page, 'Add Vocal tune').click()
  await expect(panel(page)).toHaveCount(0)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  const rendered = await mix(page)
  expect(rendered.frames).toBe(5 * 48000)
  expect(frequency(rendered.samples, 48000, 2)).toBeCloseTo(220, 0)
  await page.keyboard.press('Control+z')
  await studio(page)
  await expect(action(page, 'Add Vocal tune')).toBeEnabled()
  await action(page, 'Close').click()
  await page.keyboard.press('Control+y')
  await studio(page)
  await expect(action(page, 'Update Vocal tune')).toBeEnabled()
  await action(page, 'Close').click()
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await studio(page)
  await expect(action(page, 'Update Vocal tune')).toBeEnabled()
  await expect(range).toHaveValue('78')
  await expect(pick(page, 'Tuning scale')).toHaveValue('1')
  await expect(pick(page, 'Root note')).toHaveValue('9')
  await action(page, 'Gentle').click()
  await action(page, 'Update Vocal tune').click()
  await expect(panel(page)).toHaveCount(0)
  expect(errors).toEqual([])
})
test('Tuning the headphone signal changes the measured worklet output while the saved input remains dry', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'AudioWorklet unavailable in Windows Playwright WebKit')
  const errors = watch(page)
  await page.addInitScript((hz) => {
    const Original = window.AudioContext
    const contexts: AudioContext[] = []
    const sources = new WeakMap<MediaStream, AudioNode>()
    let meter: AnalyserNode
    class Observed extends Original {
      constructor(options?: AudioContextOptions) {
        super(options)
        contexts.push(this)
      }
      override createMediaStreamSource(stream: MediaStream) {
        return (sources.get(stream) as MediaStreamAudioSourceNode) ?? super.createMediaStreamSource(stream)
      }
    }
    window.AudioContext = Observed
    const Worklet = window.AudioWorkletNode
    window.AudioWorkletNode = class extends Worklet {
      constructor(ctx: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(ctx, name, options)
        meter = ctx.createAnalyser()
        meter.fftSize = 16384
        this.connect(meter)
      }
    }
    Object.assign(window, {
      monitorFrequency() {
        if (!meter) return 0
        const data = new Float32Array(meter.fftSize)
        meter.getFloatTimeDomainData(data)
        const edges: number[] = []
        for (let i = 1; i < data.length; i++) {
          if (data[i - 1] <= 0 && data[i] > 0) edges.push(i - data[i] / (data[i] - data[i - 1]))
        }
        if (edges.length < 60) return 0
        return ((edges.length - 1) * contexts.at(-1)!.sampleRate) / (edges.at(-1)! - edges[0])
      },
    })
    navigator.mediaDevices.enumerateDevices = async () => []
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = contexts.at(-1)!,
        node = ctx.createOscillator()
      node.frequency.value = hz
      const gain = ctx.createGain()
      gain.gain.value = 0.22
      node.connect(gain)
      node.start()
      const stream = ctx.createMediaStreamDestination().stream
      const track = stream.getAudioTracks()[0],
        stop = track.stop.bind(track)
      track.getSettings = () => ({ channelCount: 1, sampleRate: ctx.sampleRate })
      track.stop = () => {
        node.stop()
        node.disconnect()
        stop()
      }
      sources.set(stream, gain)
      return stream
    }
  }, carrier)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  if (info.project.name !== 'chrome') await button(page, 'Add audio track').click()
  await studio(page)
  await hard(page)
  await action(page, 'Arm and connect input').click()
  await expect(pick(page, 'Root note')).toHaveValue('9')
  await expect(action(page, 'Hard tune')).toHaveAttribute('aria-pressed', 'true')
  await expect(action(page, 'Monitor off')).toHaveAttribute('aria-pressed', 'true')
  const monitor = () =>
    page.evaluate(() => (window as unknown as { monitorFrequency(): number }).monitorFrequency())
  await action(page, 'Monitor tuned').click()
  await expect(panel(page).getByTestId('vocal-target')).toHaveText('A3')
  await expect.poll(monitor).toBeCloseTo(220, 0)
  await page.screenshot({ path: info.outputPath('monitor.png') })
  await action(page, 'Monitor dry').click()
  await expect.poll(monitor).toBeCloseTo(carrier, 0)
  await action(page, 'Monitor tuned').click()
  await expect.poll(monitor).toBeCloseTo(220, 0)
  await expect(action(page, 'Apply and record')).toBeEnabled()
  if (info.project.name === 'msedge') {
    await action(page, 'Add Vocal tune').click()
    await button(page, 'Input and count-in').click()
    await expect(page.getByLabel('Monitor through headphones · tuned')).toBeChecked()
    await button(page, 'Start recording').click()
  } else await action(page, 'Apply and record').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:0[1-9]/)
  await button(page, 'Stop').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await button(page, 'Input and count-in').click()
  await button(page, 'Disarm all').click()
  await button(page, 'Close').click()
  await button(page, 'Save portable project').click()
  const save = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const bytes = readFileSync(await (await save).path())
  const first = 48 + bytes.readUInt32LE(12)
  const { project } = JSON.parse(bytes.toString('utf8', 48, first)) as { project: Project }
  const [asset] = Object.values(project.assets)
  expect(asset.metadata?.gaps).toBe('0')
  expect(head(project).song.tracks.flatMap((t) => t.effects.map((f) => f.type))).toEqual(['vocalTune'])
  const file = info.outputPath('original.wav')
  writeFileSync(file, bytes.subarray(first))
  const source = decodeDownload(file, asset.channels)
  expect(frequency(source.samples, asset.rate, asset.channels)).toBeCloseTo(carrier, 1)
  await page.keyboard.press('Escape')
  const rendered = await mix(page)
  expect(rendered.frames).toBe(source.frames)
  expect(frequency(rendered.samples, 48000, 2)).toBeCloseTo(220, 0)
  expect(errors).toEqual([])
})
test('Vocal controls are keyboard-operable at desktop and compact widths and never request a device on open', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    // Windows WebKit does not expose mediaDevices. Leave that actual
    // capability absent and count attempts only where the API exists.
    let requests = 0
    Object.defineProperty(window, 'vocalInputRequests', { get: () => requests })
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = async () => {
        requests++
        throw Error('Unexpected microphone request')
      }
    }
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await studio(page)
  for (const [width, height] of [
    [1366, 768],
    [1024, 672],
    [660, 600],
    [375, 640],
  ]) {
    await page.setViewportSize({ width, height })
    await page.screenshot({ path: info.outputPath('vocal-' + width + '.png') })
    const overflow = await panel(page).evaluate((el) =>
      [el, el.querySelector('.dialog-content')!, el.querySelector('.dialog-footer')!].map(
        (a) => a.scrollWidth - a.clientWidth,
      ),
    )
    expect(Math.max(...overflow)).toBeLessThan(2)
  }
  await page.setViewportSize({ width: 1366, height: 768 })
  const audit = await new AxeBuilder({ page }).include('dialog[open]').analyze()
  expect(
    audit.violations
      .filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))
      .map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
  ).toEqual([])
  await action(page, 'New audio track').press('Enter')
  await expect(action(page, 'Add Vocal tune')).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'vocalInputRequests'))).toBe(0)
  expect(errors).toEqual([])
})

test('a reload with a deliberately held Redo publication reopens the already saved insert on the same tab', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (StructuredSerializeOptions | Transferable[])?]
    ) {
      const msg = args[0] as { op?: string }
      if (msg?.op === 'commit' && sessionStorage.getItem('hold-nav') === '1') {
        sessionStorage.removeItem('hold-nav')
        document.documentElement.dataset.heldNavigation = 'yes'
        return
      }
      Reflect.apply(post, this, args)
    }
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles(tone(48000, 1))
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await studio(page)
  await hard(page)
  await action(page, 'Add Vocal tune').click()
  await expect(panel(page)).toHaveCount(0)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.keyboard.press('Control+z')
  await expect(button(page, 'Redo')).toBeEnabled()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.evaluate(() => sessionStorage.setItem('hold-nav', '1'))
  await page.keyboard.press('Control+y')
  await expect(page.locator('html')).toHaveAttribute('data-held-navigation', 'yes')
  const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem('mixelry:pending') ?? 'null'))
  expect(pending?.move?.count).toBeGreaterThan(1)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await studio(page)
  await expect(action(page, 'Update Vocal tune')).toBeEnabled()
  await expect(pick(page, 'Root note')).toHaveValue('9')
  expect(await page.evaluate(() => sessionStorage.getItem('mixelry:pending'))).toBeNull()
  expect(errors).toEqual([])
})
