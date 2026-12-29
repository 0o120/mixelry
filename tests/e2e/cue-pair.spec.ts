import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { audioClip, head, newProject, newTrack, songTemplate } from '../../src/domain'
import { recordingWave, decodePcm } from '../../src/media/pcm'
import { pack, unpack } from '../../src/storage/archive'
import type { Asset } from '../../src/model'
import { watch } from './support'
import { accessibleMedia } from '../../scripts/media-a11y'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const choice = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const check = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true })
const a = 'test-output-131a',
  b = 'test-output-132b'
const sourceIds = ['Kick', 'Snare']
type DeviceProbe = { muted: boolean; stopped: boolean; attached: boolean; level: number }
type VirtualRouting = {
  query: (id: string) => DeviceProbe
  unplug: (id: string) => boolean
  change: (id: string) => boolean
  hold: boolean
  release: () => void
  starts: string[]
}
declare global {
  interface Window {
    cuePairProbe: VirtualRouting
  }
}

// Only the HTML sink is simulated. Both browser streams are real and
// measured in the running studio context with zero-gain local returns.
async function virtual(page: Page) {
  await page.addInitScript(
    ({ a, b }) => {
      const gone = new Set<string>()
      const sinks = new WeakMap<HTMLMediaElement, string>()
      const elements = new Map<string, HTMLMediaElement>()
      const nodes = new WeakMap<MediaStream, AnalyserNode>()
      const tracks = new Map<string, MediaStreamTrack[]>()
      const devices = [
        ['default', 'desk'],
        ['test-default-alias', 'desk'],
        [a, 'drum'],
        [b, 'keys'],
      ].map(
        ([deviceId, groupId]) =>
          ({
            kind: 'audiooutput',
            deviceId,
            groupId,
            label: 'Virtual endpoint ' + deviceId,
          }) as MediaDeviceInfo,
      )
      navigator.mediaDevices.enumerateDevices = async () => devices.filter((v) => !gone.has(v.deviceId))
      const data: VirtualRouting = (window.cuePairProbe = {
        hold: false,
        release: () => {},
        starts: [],
        query(id) {
          const el = elements.get(id)
          const node = el?.srcObject && nodes.get(el.srcObject as MediaStream)
          const samples = new Float32Array(2048)
          node?.getFloatTimeDomainData(samples)
          const level = samples.reduce((v, x) => v + x, 0) / samples.length
          return {
            level,
            muted: el?.muted ?? true,
            attached: !!el?.srcObject,
            stopped: tracks.get(id)?.every((t) => t.readyState === 'ended') ?? false,
          }
        },
        unplug(id) {
          gone.add(id)
          navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
          return !!elements.get(id)?.muted
        },
        change(id) {
          const el = elements.get(id)!
          sinks.set(el, 'default')
          navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
          return el.muted
        },
      })
      const create = AudioContext.prototype.createMediaStreamDestination
      AudioContext.prototype.createMediaStreamDestination = function () {
        const output = create.call(this),
          analyzer = this.createAnalyser(),
          silent = this.createGain()
        silent.gain.value = 0
        analyzer.fftSize = 2048
        this.createMediaStreamSource(output.stream)
          .connect(analyzer)
          .connect(silent)
          .connect(this.destination)
        nodes.set(output.stream, analyzer)
        return output
      }
      Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
        configurable: true,
        value: async function (this: HTMLMediaElement, id: string) {
          if (!this.muted || ![a, b].includes(id)) throw Error('Unverified route.')
          sinks.set(this, id)
          elements.set(id, this)
          if (data.hold)
            await new Promise<void>((resolve) => {
              data.release = resolve
            })
        },
      })
      Object.defineProperty(HTMLMediaElement.prototype, 'sinkId', {
        configurable: true,
        get() {
          return sinks.get(this) ?? ''
        },
      })
      const play = HTMLMediaElement.prototype.play,
        pause = HTMLMediaElement.prototype.pause
      HTMLMediaElement.prototype.play = async function () {
        const id = sinks.get(this)
        if (!id) return play.call(this)
        if (!this.muted || !(this.srcObject instanceof MediaStream))
          throw Error('The route began before it was muted.')
        tracks.set(id, this.srcObject.getTracks())
        data.starts.push(id)
        Object.defineProperty(this, 'paused', { configurable: true, value: false })
      }
      HTMLMediaElement.prototype.pause = function () {
        if (!sinks.has(this)) return pause.call(this)
        Object.defineProperty(this, 'paused', { configurable: true, value: true })
      }
    },
    { a, b },
  )
}
async function setup(page: Page, mixes = true) {
  const errors = watch(page)
  const song = songTemplate('Cue proof')
  const assets: Record<string, Asset> = {},
    blobs = new Map<string, Blob>()
  for (const [i, name] of sourceIds.entries()) {
    const x = new Float32Array(48000 * 12).fill(i ? -0.0625 : 0.125)
    const blob = recordingWave({ rate: 48000, channels: [x, x.slice()] })
    const id = createHash('sha256')
      .update(new Uint8Array(await blob.arrayBuffer()))
      .digest('hex')
    const asset = {
      id,
      name: name + '.wav',
      rate: 48000,
      frames: x.length,
      channels: 2,
      size: blob.size,
      bits: 32,
      codec: 'WAV float',
    }
    assets[id] = asset
    blobs.set(id, blob)
    const track = newTrack('audio', name, i)
    track.clips = [audioClip(asset)]
    song.tracks.push(track)
  }
  if (mixes) {
    song.cue = { gainDb: 0, tracks: { [song.tracks[0].id]: { pre: true, db: 0 } } }
    song.cueB = { gainDb: 0, tracks: { [song.tracks[1].id]: { pre: false, db: 0 } } }
  }
  const file = await pack({ ...newProject(song), assets }, blobs, true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Monitor.mixelry',
    mimeType: 'application/x-mixelry',
    buffer: Buffer.from(await file.arrayBuffer()),
  })
  await expect(page.locator('.clip')).toHaveCount(2)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await button(page, 'Mixer').click()
  await button(page, 'Cue mix').click()
  return { song, assets, errors }
}
async function exportProject(page: Page) {
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await button(page, 'Save portable project').click()
  const done = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const file = new Blob([new Uint8Array(readFileSync(await (await done).path()))])
  const result = await unpack(file)
  const metadata = JSON.stringify(result.project)
  for (const id of [a, b, 'test-default-alias', 'Virtual endpoint']) expect(metadata).not.toContain(id)
  return result
}
async function route(page: Page, id: string) {
  const suffix = id === a ? '' : ' B'
  await button(page, id === a ? 'Cue A' : 'Cue B').click()
  await page.locator('.separate-output summary').click()
  const select = choice(page, 'Separate output device' + suffix)
  await select.selectOption(id)
  await expect(select.locator('option[value="test-default-alias"]')).toHaveCount(0)
  if (id === b) await expect(select.locator('option[value="' + a + '"]')).toHaveCount(0)
  await button(page, 'Start separate cue' + suffix).click()
  await expect(button(page, 'Disconnect cue' + suffix + ' output')).toBeVisible()
}
function state(page: Page, id: string) {
  return page.evaluate((id) => window.cuePairProbe.query(id), id)
}

test('independent cue creation, copy, post-fader balance, clicks, labels, undo and portable reload', async ({
  page,
}, info) => {
  const { song, errors } = await setup(page, false)
  await button(page, 'Create cue').click()
  await page.getByLabel('Performer name A').fill('Drummer')
  await page.getByLabel('Performer name A').press('Enter')
  await button(page, 'Copy channel balance').click()
  await expect(check(page, 'Master')).not.toBeChecked()
  await expect(check(page, 'Kick')).toBeChecked()
  await expect(button(page, 'Pre-fader · Kick')).toHaveAttribute('aria-pressed', 'false')
  await check(page, 'Snare').uncheck()
  await button(page, 'Cue B').click()
  await button(page, 'Copy cue A to B').click()
  await check(page, 'Kick').uncheck()
  await check(page, 'Snare').check()
  await check(page, 'Cue B click').check()
  await page.getByLabel('Performer name B').fill('Keyboard')
  await page.getByLabel('Performer name B').press('Enter')
  await accessibleMedia(page, info)
  await page.screenshot({ path: info.outputPath('second-mix.png') })
  await button(page, 'Cue A').click()
  await expect(check(page, 'Cue click')).not.toBeChecked()
  await expect(check(page, 'Kick')).toBeChecked()
  await expect(check(page, 'Snare')).not.toBeChecked()
  await button(page, 'Done').click()
  await button(page, 'Undo').click()
  await button(page, 'Redo').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip').first()).toBeVisible()
  const p = head((await exportProject(page)).project).song
  expect(p.cue).toMatchObject({ name: 'Drummer', gainDb: -12 })
  expect(Object.keys(p.cue!.tracks)).toEqual([song.tracks[0].id])
  expect(p.cueB).toMatchObject({ name: 'Keyboard', gainDb: -12, click: true })
  expect(Object.keys(p.cueB!.tracks)).toEqual([song.tracks[1].id])
  expect(errors).toEqual([])
})
test('digital delay probe uses no input permission and can be cancelled and repeated', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'Windows WebKit does not expose AudioContext.')
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw Error('A bridge measurement cannot request an input.')
    }
  })
  const { errors } = await setup(page)
  await page.locator('.cue-delay summary').click()
  const measure = button(page, 'Measure internal delay')
  await measure.click()
  await button(page, 'Cancel measurement').click()
  await measure.click()
  await expect(page.locator('.cue-delay output')).toContainText(/Median [0-9.]+ ms · [0-9]+–[0-9]+ frames/)
  console.log('Internal bridge', await page.locator('.cue-delay output').textContent())
  await button(page, 'Done').click()
  const { project } = await exportProject(page)
  expect(project.revisions).toHaveLength(1)
  expect(errors).toEqual([])
})
test('both virtual outputs carry distinct real PCM, a loss mutes only that cue during recording and the printed master remains exact', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Simulated Chromium sink routing.')
  await virtual(page)
  const { assets, errors } = await setup(page)
  await route(page, a)
  await route(page, b)
  await expect(button(page, 'Listen to cue B')).toBeDisabled()
  await button(page, 'Done').click()
  await expect(button(page, 'Separate cue on')).toBeVisible()
  await expect(button(page, 'Separate cue B on')).toBeVisible()
  await button(page, 'Studio settings').click()
  await expect(choice(page, 'Audio mode')).toBeDisabled()
  await expect(button(page, 'Disconnect cue B output')).toBeVisible()
  await button(page, 'Close').click()
  await button(page, 'Input and count-in').click()
  await choice(page, 'Record from').selectOption('master')
  await button(page, 'Start recording').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await expect.poll(async () => (await state(page, a)).level).toBeCloseTo(0.125, 4)
  await expect.poll(async () => (await state(page, b)).level).toBeCloseTo(-0.0625, 4)
  expect(await page.evaluate((id) => window.cuePairProbe.unplug(id), a)).toBe(true)
  await expect.poll(() => state(page, a)).toMatchObject({ stopped: true, attached: false, muted: true })
  await expect.poll(() => state(page, b)).toMatchObject({ stopped: false, attached: true, muted: false })
  await expect(page.getByRole('alert')).toContainText('Separate cue output disconnected')
  await expect(button(page, 'Separate cue B on')).toBeVisible()
  expect(await page.evaluate((id) => window.cuePairProbe.change(id), b)).toBe(true)
  await expect.poll(() => state(page, b)).toMatchObject({ stopped: true, attached: false, muted: true })
  await expect(page.getByRole('alert')).toContainText('Separate cue B output disconnected')
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await button(page, 'Stop').click()
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await expect(page.locator('.clip')).toHaveCount(3)
  const { project, blobs } = await exportProject(page)
  const added = Object.keys(project.assets).filter((id) => !assets[id])
  expect(added).toHaveLength(1)
  const pcm = (await decodePcm(blobs.get(added[0])!)).pcm
  expect(pcm.channels).toHaveLength(2)
  expect(pcm.channels[0].length).toBeGreaterThan(2400)
  for (const x of pcm.channels) expect(x.every((v) => v === 0.0625)).toBeTruthy()
  expect(await page.evaluate(() => window.cuePairProbe.starts)).toEqual([a, b])
  expect(errors).toEqual([])
})
test('private B audition remains selected when A is unplugged and a cancelled pending connection never starts', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Simulated Chromium sink routing.')
  await virtual(page)
  const { errors } = await setup(page)
  await page.locator('.separate-output summary').click()
  await choice(page, 'Separate output device').selectOption(a)
  await page.evaluate(() => {
    window.cuePairProbe.hold = true
  })
  await button(page, 'Start separate cue').click()
  await button(page, 'Cancel cue output').click()
  await page.evaluate(() => {
    window.cuePairProbe.hold = false
    window.cuePairProbe.release()
  })
  expect(await page.evaluate(() => window.cuePairProbe.starts)).toEqual([])
  await button(page, 'Start separate cue').click()
  await expect(button(page, 'Disconnect cue output')).toBeVisible()
  await button(page, 'Cue B').click()
  await button(page, 'Listen to cue B').click()
  await button(page, 'Play cue source').click()
  await expect.poll(async () => (await state(page, a)).level).toBeCloseTo(0.125, 4)
  expect(await page.evaluate((id) => window.cuePairProbe.unplug(id), a)).toBe(true)
  await expect.poll(() => state(page, a)).toMatchObject({ stopped: true, attached: false, muted: true })
  await expect(button(page, 'Listen to cue B')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Return to main').click()
  await expect(button(page, 'Listen to cue B')).toHaveAttribute('aria-pressed', 'false')
  await button(page, 'Play cue source').click()
  await button(page, 'Done').click()
  await expect(button(page, 'Separate cue on')).toHaveCount(0)
  expect(errors).toEqual([])
})
