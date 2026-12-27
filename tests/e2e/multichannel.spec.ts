import { expect, test, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import type { Project } from '../../src/model'
import { head } from '../../src/domain'
import { decodeDownload } from './signals'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const pick = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })

// No physical device or test hooks in the editor. Provide the local device
// boundary only. A MediaStreamDestination by itself can downmix to two
// channels even when the track advertises six, so connect the discrete buffer
// directly at the MediaStreamSource boundary in this browser harness.
async function virtualInput(page: Page, delivered: number) {
  const errors = watch(page)
  await page.addInitScript((channels) => {
    const Native = window.AudioContext
    const contexts: AudioContext[] = []
    const sources = new WeakMap<MediaStream, AudioNode>()
    class Observed extends Native {
      constructor(options?: AudioContextOptions) {
        super(options)
        contexts.push(this)
      }
      override createMediaStreamSource(stream: MediaStream) {
        const source = sources.get(stream)
        return source ? (source as MediaStreamAudioSourceNode) : super.createMediaStreamSource(stream)
      }
    }
    window.AudioContext = Observed
    navigator.mediaDevices.enumerateDevices = async () => []
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const requests = constraints?.audio as MediaTrackConstraints
      const cc = requests.channelCount as ConstrainULongRange
      if (
        cc.ideal !== 6 ||
        requests.autoGainControl !== false ||
        requests.echoCancellation !== false ||
        requests.noiseSuppression !== false
      )
        throw Error('Incorrect input constraints')
      const ctx = contexts.at(-1)!
      const source = ctx.createBufferSource()
      const buffer = ctx.createBuffer(channels, 4096, ctx.sampleRate)
      for (let c = 0; c < channels; c++) {
        const plane = buffer.getChannelData(c)
        for (let i = 0; i < plane.length; i++) plane[i] = (c + 1) / 32 + (i % 256) / 16384
      }
      source.buffer = buffer
      source.loop = true
      source.start()
      const stream = ctx.createMediaStreamDestination().stream
      const track = stream.getAudioTracks()[0]
      const stop = track.stop.bind(track)
      track.stop = () => {
        source.stop()
        source.disconnect()
        stop()
      }
      track.getSettings = () => ({ sampleRate: ctx.sampleRate, channelCount: 6 })
      const gain = ctx.createGain()
      source.connect(gain)
      window.addEventListener(
        'mixer-test-level',
        (e) => (gain.gain.value = (e as CustomEvent<number>).detail),
      )
      sources.set(stream, gain)
      return stream
    }
  }, delivered)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Add audio track').click()
  await button(page, 'Input and count-in').click()
  await pick(page, 'Requested input channels').selectOption('6')
  await button(page, 'Connect input').click()
  await expect(page.getByLabel('Monitor through headphones')).not.toBeChecked()
  await page.getByText('Map multiple armed tracks').click()
  return errors
}
test('six input planes reach three armed tracks, a single portable source and a phase-aligned stereo print', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'Web Audio unavailable in Windows Playwright WebKit')
  const errors = await virtualInput(page, 6)
  await expect(page.locator('.input-meter-grid meter')).toHaveCount(6)
  await expect
    .poll(() => page.getByLabel('Input 6 dBFS').evaluate((e) => (e as HTMLMeterElement).value))
    .toBeGreaterThan(-16)
  await button(page, 'One track per pair').click()
  await expect(pick(page, 'Audio 1')).toHaveValue('pair')
  await expect(pick(page, 'Input 3–4')).toHaveValue('2-3')
  await expect(pick(page, 'Input 5–6')).toHaveValue('4-5')
  await pick(page, 'Input 5–6').selectOption('5')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-input-map.png' })
  await button(page, 'Start recording').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:0[1-9]/)
  await expect(page.locator('.recording-wave')).toHaveCount(3)
  await expect(page.locator('.armed-path')).toHaveText(['1+2', '3+4', '6'])
  const meters = page.locator('.track-head .meter[data-input-track]')
  const ideal = [1, 2, 3, 4, 6, 6].map((channel) => 1 + Math.log10(channel / 32 + 255 / 16384) / 3)
  await expect
    .poll(async () => {
      const read = await meters.evaluateAll((els) =>
        els.flatMap((el) =>
          ['--a', '--b'].map((name) => Number((el as HTMLElement).style.getPropertyValue(name))),
        ),
      )
      return read.length === ideal.length ? Math.max(...read.map((x, i) => Math.abs(x - ideal[i]))) : 1
    })
    .toBeLessThan(0.001)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-routed-inputs.png' })
  await button(page, 'Stop').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  await expect(page.locator('.toast')).toContainText('Take saved')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.getByTitle('Audio diagnostics', { exact: true }).click()
  const diagnostic = page.waitForEvent('download')
  await button(page, 'Export diagnostics').click()
  const summary = JSON.parse(readFileSync(await (await diagnostic).path(), 'utf8'))
  expect(summary.audio.capturePath).toBe(process.env.MX_ISOLATED === '1' ? 'shared' : 'transfer')
  expect(summary.recording.lastTake).toMatchObject({
    channels: 6,
    destinations: 3,
    gaps: 0,
    storageGaps: 0,
    source: 'device',
    writtenToBrowser: true,
    clipped: false,
  })
  await button(page, 'Close').click()
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(3)
  await button(page, 'Save portable project').click()
  const save = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const bytes = readFileSync(await (await save).path())
  const first = 48 + bytes.readUInt32LE(12)
  const { project } = JSON.parse(bytes.toString('utf8', 48, first)) as { project: Project }
  const assets = Object.values(project.assets)
  expect(assets).toHaveLength(1)
  const [asset] = assets
  expect(asset.channels).toBe(6)
  expect(asset.incomplete).toBeFalsy()
  expect(asset.metadata).toMatchObject({ deliveredChannels: '6', gaps: '0', storageGaps: '0' })
  const clips = head(project).song.tracks.flatMap((t) => t.clips)
  expect(
    clips.map((c) => c.kind === 'audio' && [c.assetId, c.channel, c.channelRight, c.start, c.offset]),
  ).toEqual([
    [asset.id, undefined, undefined, 0, 0],
    [asset.id, 2, 3, 0, 0],
    [asset.id, 5, undefined, 0, 0],
  ])
  const path = info.outputPath('six.wav')
  expect(bytes.length - first).toBe(asset.size)
  writeFileSync(path, bytes.subarray(first))
  const { frames, samples, metadata } = decodeDownload(path, 6)
  expect(frames).toBe(asset.frames)
  expect(frames).toBe(summary.recording.lastTake.frames)
  expect(frames).toBeGreaterThan(40000)
  expect(metadata.channels).toBe(6)
  const origin = (samples[0] - 1 / 32) * 16384
  expect(Number.isInteger(origin) && origin >= 0 && origin < 256).toBe(true)
  let loss = 0
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < 6; c++) if (samples[i * 6 + c] !== (c + 1) / 32 + ((i + origin) % 256) / 16384) loss++
  expect(loss).toBe(0)
  await page.keyboard.press('Escape')
  await button(page, 'Export').click()
  await pick(page, 'Bit depth').selectOption('32')
  const wav = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  const mix = decodeDownload(await (await wav).path())
  expect(mix.frames).toBe(frames)
  let peak = 0
  for (let i = 0; i < frames; i++)
    for (let side = 0; side < 2; side++) {
      const expected = samples[i * 6 + side] + samples[i * 6 + 2 + side] + samples[i * 6 + 5]
      peak = Math.max(peak, Math.abs(mix.samples[2 * i + side] - expected))
    }
  expect(peak).toBeLessThan(1e-6)
  console.log('six input channels', frames, 'frames per channel, print residual', peak)
  expect(errors).toEqual([])
})

test('reported six channels with actual stereo offers only the delivered routes', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'Web Audio unavailable in Windows Playwright WebKit')
  const errors = await virtualInput(page, 2)
  await expect(page.getByText(/Device reports 6.*audio engine received 2/)).toBeVisible()
  await expect(pick(page, 'Audio 1').locator('option')).toHaveText(['Stereo pair', 'Left mono', 'Right mono'])
  await button(page, 'One track per input').click()
  await expect(pick(page, 'Audio 1')).toHaveValue('0')
  await expect(pick(page, 'Input 2')).toHaveValue('1')
  await pick(page, 'Record from').selectOption('master')
  await expect(pick(page, 'Input 2')).toHaveValue('pair')
  await expect(page.getByLabel('Monitor through headphones')).toHaveCount(0)
  await button(page, 'Disarm all').click()
  await expect(pick(page, 'Audio 1')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('per-channel overload survives a short signal and clears without changing the source', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on this host')
  const errors = await virtualInput(page, 6)
  const peak = page.getByLabel('Input 6 peak', { exact: true })
  await expect(peak).toHaveText('-13.8')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('mixer-test-level', { detail: 5 })))
  await expect(peak).toHaveText('CLIP')
  await expect(page.getByLabel('Input 1 peak', { exact: true })).not.toHaveText('CLIP')
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('mixer-test-level', { detail: 1 })))
  await expect
    .poll(() => page.getByLabel('Input 6 dBFS').evaluate((el) => (el as HTMLMeterElement).value))
    .toBeLessThan(-13)
  await expect(peak).toHaveText('CLIP')
  await button(page, 'Reset input peaks').click()
  await expect(peak).toHaveText('-13.8')
  await expect(page.getByLabel('Monitor through headphones')).not.toBeChecked()
  await button(page, 'Disarm all').click()
  await expect(peak).toHaveCount(0)
  expect(errors).toEqual([])
})

test('connecting from a locked track creates a writable audio destination', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const errors = await virtualInput(page, 2)
  await button(page, 'Disarm all').click()
  await button(page, 'Close').click()
  await button(page, 'Track options · Audio 1').click()
  await page.getByRole('menuitem', { name: 'Track settings' }).click()
  await button(page, 'Lock track').click()
  await button(page, 'Done').click()
  await expect(button(page, 'Arm Audio 1')).toBeDisabled()
  await button(page, 'Input and count-in').click()
  await button(page, 'Connect input').click()
  await expect(pick(page, 'Audio 2')).toHaveValue('pair')
  await expect(pick(page, 'Audio 1')).toHaveCount(0)
  await button(page, 'Disarm all').click()
  expect(errors).toEqual([])
})
