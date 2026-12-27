import { test, expect, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { watch } from './support'
import type { Project } from '../../src/model'
import { head } from '../../src/domain'
import { decodeDownload } from './signals'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const advance = (p: Page) => p.getByRole('spinbutton', { name: 'Placement advance', exact: true })

/** An in-memory Web Audio cable for the isolated test browser only.
 * The probe goes through a real channel merger, delay and inverting gain.
 * The physical destination only receives a muted connection. */
async function cable(page: Page) {
  const errors = watch(page)
  await page.addInitScript(() => {
    const Native = window.AudioContext
    let sink = ''
    const contexts: AudioContext[] = []
    let delayFrames = 1234
    window.addEventListener('change-delay', (e) => {
      delayFrames = (e as CustomEvent<number>).detail
    })
    let feed: GainNode
    let tone: ConstantSourceNode
    class Virtual extends Native {
      constructor(options?: AudioContextOptions) {
        super(options)
        contexts.push(this)
        Object.defineProperty(this, 'sinkId', { get: () => sink })
      }
      override createMediaStreamSource(stream: MediaStream) {
        if (!stream.active) throw Error('The virtual input is unavailable')
        const input = this.createGain()
        feed.connect(input)
        return input as unknown as MediaStreamAudioSourceNode
      }
      override createChannelMerger(inputs?: number) {
        const merger = super.createChannelMerger(inputs)
        const connect = merger.connect.bind(merger)
        const delay = this.createDelay()
        delay.delayTime.value = delayFrames / this.sampleRate
        const attenuate = this.createGain()
        attenuate.gain.value = -0.38
        const silence = this.createGain()
        silence.gain.value = 0
        const left = this.createChannelSplitter(2)
        Object.defineProperty(merger, 'connect', {
          value: (destination: AudioNode) => {
            if (destination !== this.destination) throw Error('Unexpected cable route')
            connect(left)
            left.connect(delay, 0)
            delay.connect(attenuate)
            attenuate.connect(feed)
            connect(silence)
            silence.connect(destination)
            return destination
          },
        })
        return merger
      }
    }
    Object.defineProperty(Virtual.prototype, 'setSinkId', {
      value: async (id: string) => {
        sink = id
      },
    })
    window.AudioContext = Virtual
    navigator.mediaDevices.enumerateDevices = async () =>
      [
        { kind: 'audiooutput', label: 'Virtual second device', deviceId: 'other-out' },
        { kind: 'audioinput', label: 'Virtual second input', deviceId: 'second-in' },
      ] as MediaDeviceInfo[]
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const context = contexts.at(-1)!
      feed = context.createGain()
      tone = context.createConstantSource()
      tone.offset.value = 0
      tone.connect(feed)
      tone.start()
      const stream = context.createMediaStreamDestination().stream
      const track = stream.getAudioTracks()[0]
      const device = (constraints?.audio as MediaTrackConstraints)?.deviceId as ConstrainDOMStringParameters
      const stop = track.stop.bind(track)
      track.stop = () => {
        stop()
        tone.stop()
        feed.disconnect()
      }
      track.getSettings = () => ({
        deviceId: String(device?.exact || 'cable-default'),
        groupId: 'never-export-me',
        channelCount: 1,
        sampleRate: context.sampleRate,
      })
      return stream
    }
    window.addEventListener('use-test-input', () => (tone.offset.value = 0.125))
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add audio track').click()
  await btn(page, 'Input and count-in').click()
  await btn(page, 'Connect input').click()
  await expect(page.getByLabel('Monitor through headphones')).toBeVisible()
  await page.getByText('Measure wired round trip', { exact: true }).click()
  return errors
}

test('muted virtual cable verifies two return pulses, cancellation, isolated routing profiles and dry take placement', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No live worklet in this Windows WebKit build')
  const errors = await cable(page)
  const measure = btn(page, 'Measure wired latency')
  const monitor = page.getByLabel('Monitor through headphones')
  const wired = page.getByLabel(/Wired loop connected/)
  await expect(measure).toBeDisabled()
  await monitor.check()
  await expect(wired).toBeDisabled()
  await monitor.uncheck()
  await wired.check()
  await expect(monitor).toBeDisabled()
  await measure.click()
  await expect(btn(page, 'Start recording')).toBeDisabled()
  await expect(page.getByLabel('Input device', { exact: true })).toBeDisabled()
  await btn(page, 'Cancel loopback').click()
  await expect(page.getByText('Loopback cancelled.')).toBeVisible()
  await expect(advance(page)).toHaveValue('0')
  await measure.click()
  const reading = page.getByText(
    /Measured [0-9]+ device frames.*inverted.*repeat difference 0.*correlation 1\.000/,
  )
  await expect(reading).toBeVisible()
  const first = Number((await reading.textContent())!.split(' ')[1])
  // A feedback graph can add one whole render quantum to the delay node.
  // Change only the cable delay and independently check its increment.
  expect([0, 128]).toContain(first - 1234)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('change-delay', { detail: 2065 })))
  await measure.click()
  await expect(reading).toBeVisible()
  const measured = Number((await reading.textContent())!.split(' ')[1])
  expect(measured - first).toBe(831)
  console.log('virtual cable', first, measured, 'extra graph frames', first - 1234)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-loopback.png' })
  await expect(advance(page)).toHaveValue('0')
  await btn(page, 'Apply measured offset').click()
  await expect(advance(page)).toHaveValue(String(measured))
  await wired.uncheck()
  await expect(monitor).toBeEnabled()
  await btn(page, 'Close').click()
  await page.getByTitle('Audio diagnostics', { exact: true }).click()
  await expect(page.getByText(/Measured wired round trip/)).toBeVisible()
  const reportEvent = page.waitForEvent('download')
  await btn(page, 'Export diagnostics').click()
  const reportText = readFileSync(await (await reportEvent).path(), 'utf8')
  expect(reportText).not.toMatch(/never-export-me|cable-default|other-out|second-in|deviceId|groupId/i)
  expect(JSON.parse(reportText).recording.roundTrip).toMatchObject({
    inverted: true,
    difference: 0,
    deviceFrames: measured,
  })
  await btn(page, 'Close').click()
  await btn(page, 'Input and count-in').click()
  await page.getByLabel('Input device', { exact: true }).selectOption('second-in')
  await expect(advance(page)).toHaveValue('0')
  await advance(page).fill('-73')
  await advance(page).press('Enter')
  await page.getByLabel('Input device', { exact: true }).selectOption('')
  await expect(advance(page)).toHaveValue(String(measured))
  await btn(page, 'Close').click()
  await btn(page, 'Studio settings').click()
  await page.getByRole('combobox', { name: 'Output device', exact: true }).selectOption('other-out')
  await expect(page.getByText(/Output changed for this session/)).toBeVisible()
  await btn(page, 'Close').click()
  await btn(page, 'Input and count-in').click()
  await expect(advance(page)).toHaveValue('0')
  await btn(page, 'Close').click()
  await btn(page, 'Studio settings').click()
  await page.getByRole('combobox', { name: 'Output device', exact: true }).selectOption('')
  await expect(page.getByText(/Output changed for this session/)).toBeVisible()
  await btn(page, 'Close').click()
  await btn(page, 'Input and count-in').click()
  await expect(advance(page)).toHaveValue(String(measured))
  await page.evaluate(() => window.dispatchEvent(new Event('use-test-input')))
  await btn(page, 'Start recording').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await expect(page.locator('#clock')).toHaveText(/^00:0[1-9]/)
  await btn(page, 'Stop').click()
  await expect(page.locator('.toast')).toContainText('Take saved')
  await page.getByTitle('Audio diagnostics', { exact: true }).click()
  await expect(page.getByText('Last take · device')).toBeVisible()
  const takeEvent = page.waitForEvent('download')
  await btn(page, 'Export diagnostics').click()
  const takeText = readFileSync(await (await takeEvent).path(), 'utf8')
  expect(takeText).not.toMatch(/never-export-me|cable-default|other-out|second-in|deviceId|groupId/i)
  const recent = JSON.parse(takeText).recording
  expect(recent.roundTrip).toBeUndefined()
  expect(recent.lastTake).toMatchObject({
    channels: 1,
    source: 'device',
    destinations: 1,
    gaps: 0,
    storageGaps: 0,
    clipped: false,
    incomplete: false,
    writtenToBrowser: true,
    offset: measured,
  })
  await btn(page, 'Close').click()
  await btn(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const end = 48 + bytes.readUInt32LE(12)
  const text = bytes.toString('utf8', 48, end)
  expect(text).not.toMatch(/never-export-me|cable-default|other-out|second-in/)
  const project = JSON.parse(text).project as Project
  const clip = head(project).song.tracks[0].clips[0]
  const asset = Object.values(project.assets)[0]
  expect(asset.metadata?.placementOffset).toBe(String(measured))
  expect(clip).toMatchObject({ start: 0, offset: measured, length: asset.frames - measured })
  const path = info.outputPath('uncut.wav')
  writeFileSync(path, bytes.subarray(end))
  const { samples, frames } = decodeDownload(path, 1)
  expect(frames).toBe(asset.frames)
  expect(frames).toBe(recent.lastTake.frames)
  expect(samples.every((x) => x === 0.125)).toBe(true)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Input and count-in').click()
  await btn(page, 'Connect input').click()
  await expect(advance(page)).toHaveValue(String(measured))
  expect(errors).toEqual([])
})

test('closing calibration or a device change cancels the probe and never suggests an offset', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet in this Windows WebKit build')
  const errors = await cable(page)
  await page.getByLabel(/Wired loop connected/).check()
  await btn(page, 'Measure wired latency').click()
  await expect(btn(page, 'Cancel loopback')).toBeVisible()
  await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')))
  await expect(page.getByText('Loopback cancelled.')).toBeVisible()
  await btn(page, 'Measure wired latency').click()
  await btn(page, 'Close').click()
  await btn(page, 'Input and count-in').click()
  await expect(btn(page, 'Start recording')).toBeEnabled()
  await expect(page.getByLabel('Monitor through headphones')).toBeDisabled()
  await page.getByText('Measure wired round trip', { exact: true }).click()
  await expect(advance(page)).toHaveValue('0')
  await expect(btn(page, 'Apply measured offset')).toHaveCount(0)
  await page.getByLabel(/Wired loop connected/).uncheck()
  await btn(page, 'Disarm all').click()
  await expect(btn(page, 'Connect input')).toBeVisible()
  expect(errors).toEqual([])
})
