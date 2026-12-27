import { expect, test, type Page } from '@playwright/test'
import { watch } from './support'
import { signalFile } from './signals'
import { readFileSync } from 'node:fs'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
type Device = {
  deny: boolean
  hidden: boolean
  id: string
  sample: () => number
  tracks: () => string[]
  alive: boolean
}
declare global {
  interface Window {
    cueFixture: Device
  }
}

/** The destination sink is simulated. A real MediaStream source in the
 * studio AudioContext observes its PCM with a zero-gain downstream route. */
test('isolated speaker permission, cue signal, device removal and no persistent route identifiers', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'HTML sink shim in the Chromium projects')
  const errors = watch(page)
  await page.addInitScript(() => {
    const data: Device = (window.cueFixture = {
      deny: true,
      hidden: false,
      id: '',
      alive: false,
      sample: () => 0,
      tracks: () => [],
    })
    const device = {
      deviceId: 'test-headphones-992',
      label: 'Proof headphones',
      kind: 'audiooutput',
      groupId: 'virtual-proof',
    }
    navigator.mediaDevices.enumerateDevices = async () => (data.hidden ? [] : [device as MediaDeviceInfo])
    const selected = new WeakMap<HTMLMediaElement, string>()
    Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
      configurable: true,
      value: async function (this: HTMLMediaElement, id: string) {
        if (data.deny) throw new DOMException('Test denial', 'NotAllowedError')
        if (id !== device.deviceId) throw new DOMException('Incorrect destination', 'NotFoundError')
        selected.set(this, id)
        data.id = id
      },
    })
    Object.defineProperty(HTMLMediaElement.prototype, 'sinkId', {
      configurable: true,
      get() {
        return selected.get(this) ?? ''
      },
    })
    const actual = AudioContext.prototype.createMediaStreamDestination
    AudioContext.prototype.createMediaStreamDestination = function () {
      const output = actual.call(this)
      const analyser = this.createAnalyser()
      analyser.fftSize = 2048
      const muted = this.createGain()
      muted.gain.value = 0
      this.createMediaStreamSource(output.stream).connect(analyser).connect(muted).connect(this.destination)
      const x = new Float32Array(analyser.fftSize)
      data.sample = () => {
        analyser.getFloatTimeDomainData(x)
        return Math.max(...x)
      }
      data.tracks = () => output.stream.getTracks().map((t) => t.readyState)
      return output
    }
    const play = HTMLMediaElement.prototype.play,
      pause = HTMLMediaElement.prototype.pause
    HTMLMediaElement.prototype.play = async function () {
      if (!selected.has(this)) return play.call(this)
      if (!this.muted || !this.srcObject) throw Error('Cue attempted to play before verifying the output.')
      data.alive = true
      Object.defineProperty(this, 'paused', { configurable: true, get: () => !data.alive })
    }
    HTMLMediaElement.prototype.pause = function () {
      if (!selected.has(this)) return pause.call(this)
      data.alive = false
    }
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Mixer').click()
  await btn(page, 'Cue mix').click()
  await btn(page, 'Create cue').click()
  await page.locator('summary').filter({ hasText: 'Separate cue output' }).click()
  await page.getByLabel('Separate output device').selectOption('test-headphones-992')
  await btn(page, 'Start separate cue').click()
  await expect(page.getByRole('alert')).toContainText('denied speaker access')
  expect(await page.evaluate(() => window.cueFixture.alive)).toBe(false)
  await page.evaluate(() => {
    window.cueFixture.deny = false
  })
  await btn(page, 'Start separate cue').click()
  await expect(btn(page, 'Disconnect cue output')).toBeVisible()
  await expect(btn(page, 'Listen to cue')).toBeDisabled()
  await btn(page, 'Play cue source').click()
  await expect.poll(() => page.evaluate(() => window.cueFixture.sample())).toBeGreaterThan(0.01)
  await btn(page, 'Done').click()
  await expect(btn(page, 'Separate cue on')).toBeVisible()
  await btn(page, 'Stop').click()
  await page.getByTitle('Audio diagnostics', { exact: true }).click()
  const diagnostics = page.waitForEvent('download')
  await btn(page, 'Export diagnostics').click()
  const report = readFileSync(await (await diagnostics).path(), 'utf8')
  expect(report).not.toContain('test-headphones-992')
  expect(report).not.toContain('Proof headphones')
  await btn(page, 'Close').click()
  await page.evaluate(() => {
    window.cueFixture.hidden = true
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
  })
  await expect(page.getByRole('alert')).toContainText('Separate cue output disconnected')
  await expect(btn(page, 'Separate cue on')).toHaveCount(0)
  expect(await page.evaluate(() => window.cueFixture.tracks())).toEqual(['ended'])
  expect(await page.evaluate(() => window.cueFixture.alive)).toBe(false)
  await btn(page, 'Save portable project').click()
  const wait = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const bytes = readFileSync(await (await wait).path())
  const manifest = bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))
  expect(manifest).not.toContain('test-headphones-992')
  expect(manifest).not.toContain('Proof headphones')
  expect(JSON.parse(manifest).project.revisions.at(-1).song.cue.gainDb).toBe(-12)
  expect(errors).toEqual([])
})
