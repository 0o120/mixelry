import { send, simulatedPorts, unplug } from './virtual-midi'
import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { watch } from './support'
import { readMidi } from '../../src/smf'
import type { MidiClip } from '../../src/model'
import AxeBuilder from '@axe-core/playwright'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const field = (p: Page, name: string) => p.getByLabel(name, { exact: true })
async function write(p: Page, name: string, value: number) {
  const input = field(p, name)
  await input.fill(String(value))
  await input.press('Enter')
}
async function exportPart(p: Page) {
  const event = p.waitForEvent('download')
  await btn(p, 'Export MIDI').click()
  const bytes = readFileSync(await (await event).path())
  expect(bytes.toString('ascii', 0, 4)).toBe('MThd')
  return readMidi(bytes).tracks[0].clips[0] as MidiClip
}
test('controller drawing writes adjacent ticks as one edit and supports exact per-note pressure, bend and release', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  await btn(page, 'Add note at cursor').click()
  const expression = field(page, 'Note expression')
  await expression.selectOption('-98')
  const lane = page.locator('.cc-lane')
  await lane.click({ position: { x: 3, y: 13 } })
  const first = await exportPart(page)
  expect(first.notes[0].releaseVelocity).toBeGreaterThan(20)
  await expression.selectOption('74')
  const r = (await lane.boundingBox())!
  async function draw(cancel: boolean) {
    await page.mouse.move(r.x + 6, r.y + r.height * 0.84)
    await page.mouse.down()
    await page.mouse.move(r.x + r.width * 0.3, r.y + r.height * 0.2, { steps: 9 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await draw(true)
  await expect(lane.locator('i')).toHaveCount(0)
  await draw(false)
  expect(await lane.locator('i').count()).toBeGreaterThan(7)
  await btn(page, 'Undo').click()
  await expect(lane.locator('i')).toHaveCount(0)
  await btn(page, 'Redo').click()
  await btn(page, 'Expression settings').click()
  await write(page, 'Expression channel', 3)
  await expression.selectOption('-1')
  await write(page, 'Expression tick', 331)
  await write(page, 'Expression value', -1034)
  await expression.selectOption('188')
  await write(page, 'Expression tick', 362)
  await write(page, 'Expression value', 92)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-expression.png' })
  const out = await exportPart(page)
  expect(out.notes[0].releaseVelocity).toBe(first.notes[0].releaseVelocity)
  expect(out.controllers.find((e) => e.cc === -1)).toMatchObject({ channel: 2, tick: 331, value: -1034 })
  expect(out.controllers.find((e) => e.cc === 188)).toMatchObject({ channel: 2, tick: 362, value: 92 })
  const sweep = out.controllers.filter((v) => v.cc === 74)
  expect(sweep.length).toBeGreaterThan(7)
  expect(sweep.every((v, i) => v.tick === 240 * i && v.channel === 0)).toBeTruthy()
  expect(sweep.at(-1)!.value).toBeGreaterThan(sweep[0].value)
  await btn(page, 'Delete controller at tick').click()
  expect((await exportPart(page)).controllers.some((e) => e.cc === 188)).toBe(false)
  if (info.project.name === 'chrome') {
    const report = await new AxeBuilder({ page })
      .include('.piano')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
  expect(errors).toEqual([])
})

test('simulated Web MIDI ports filter channels, learn, reconnect, forward, clock, preserve releases and panic', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet in this Windows WebKit build.')
  const errors = watch(page)
  await simulatedPorts(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  await btn(page, 'MIDI devices').click()
  await btn(page, 'Enable MIDI').click()
  await field(page, 'MIDI input').selectOption('test-input')
  await field(page, 'MIDI output').selectOption('test-output')
  await field(page, 'Input channel').selectOption({ value: '2' })
  await expect(field(page, 'Input channel')).toHaveValue('2')
  await page.getByLabel('Forward live notes and controls').check()
  await page.getByLabel('Send transport clock').check()
  await page.getByLabel('Studio Eight adapter').check()
  await page.getByLabel('Send volume and pad-color feedback').check()
  await field(page, 'Learn a CC').selectOption('pan')
  await btn(page, 'MIDI learn').click()
  await send(page, [0xb2, 12, 63])
  await expect(page.getByText('Ch 3 CC 12 · Track pan')).toBeVisible()
  await unplug(page, 'disconnected')
  await expect(page.getByText(/Input disconnected/)).toBeVisible()
  await unplug(page, 'connected')
  await expect(page.getByText(/Input disconnected/)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.virtualDevice.opens)).toBe(2)
  await btn(page, 'Start MIDI take').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording MIDI')
  await send(page, [0x91, 51, 110])
  await send(page, [0x92, 56, 88])
  await send(page, [0xb2, 74, 43])
  await send(page, [0xd2, 78])
  await send(page, [0xa2, 56, 78])
  await send(page, [0xe2, 0, 48])
  await expect
    .poll(() =>
      page
        .locator('.master-meter .meter')
        .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a'))),
    )
    .toBeGreaterThan(0.1)
  await send(page, [0x82, 56, 72])
  await send(page, [0x92, 61, 75])
  await page.waitForTimeout(70)
  await unplug(page, 'disconnected')
  await send(page, [0x92, 65, 93])
  await unplug(page, 'connected')
  await page.waitForTimeout(70)
  await btn(page, 'Stop').click()
  const part = await exportPart(page)
  expect(part.notes.map((n) => n.pitch)).toEqual([56, 61])
  expect(part.notes[0]).toMatchObject({ channel: 2, velocity: 88, releaseVelocity: 72 })
  expect(part.notes[1].duration).toBeGreaterThan(0)
  expect(part.controllers.map((e) => [e.cc, e.value])).toEqual([
    [74, 43],
    [-3, 78],
    [184, 78],
    [-1, -2048],
  ])
  const log = await page.evaluate(() => window.virtualDevice)
  expect(log.config.sysex).toBe(false)
  const sent = log.sent.map((s) => s.data.join(','))
  for (const message of [
    '144,36,21',
    '146,56,88',
    '130,56,72',
    '178,74,43',
    '210,78',
    '162,56,78',
    '226,0,48',
    '250',
    '248',
    '252',
    '178,123,0',
  ])
    expect(sent).toContain(message)
  expect(sent).not.toContain('145,51,110')
  expect(log.clears).toBeGreaterThan(0)
  await btn(page, 'MIDI devices').click()
  await btn(page, 'Disconnect MIDI').click()
  await expect(btn(page, 'Enable MIDI')).toBeVisible()
  expect(errors).toEqual([])
})

// Keep delivering a deterministic 125 BPM clock until the action is
// complete. Test clock loss by stopping pulses, independent of test-host load.
async function steadyClock(p: Page) {
  await p.waitForFunction(() => performance.now() > 1100)
  await p.evaluate(() => {
    let timestamp = performance.now() - 960
    function sendDue() {
      const now = performance.now()
      while (timestamp <= now) {
        window.dispatchEvent(new CustomEvent('test-midi-at', { detail: { bytes: [0xf8], timestamp } }))
        timestamp += 20
      }
    }
    sendDue()
    const timer = window.setInterval(sendDue, 20)
    window.addEventListener('end-reference-clock', () => window.clearInterval(timer), { once: true })
  })
  return () => p.evaluate(() => window.dispatchEvent(new Event('end-reference-clock')))
}

test('losing the MIDI clock does not move the transport checkbox during a click', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on Windows WebKit')
  const errors = watch(page)
  await simulatedPorts(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  await btn(page, 'MIDI devices').click()
  await btn(page, 'Enable MIDI').click()
  await field(page, 'MIDI input').selectOption('test-input')
  await page.getByText('Incoming MIDI clock', { exact: true }).click()
  const follow = page.getByLabel('Follow MIDI transport')
  const value = page.getByRole('group', { name: 'Clock measurement' })
  const end = await steadyClock(page)
  await expect(value).toContainText('125.00 BPM')
  await expect(value).toContainText('Timing deviation')
  const before = (await follow.boundingBox())!
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
  await page.mouse.down()
  await end()
  await expect(value).toContainText('Clock lost')
  const after = (await follow.boundingBox())!
  await page.mouse.up()
  expect(after).toEqual(before)
  await expect(follow).toBeChecked()
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  expect(errors).toEqual([])
})

test('a measured input clock can match tempo and cue transport without taking over a local take', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on Windows WebKit')
  const errors = watch(page)
  await simulatedPorts(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  await btn(page, 'MIDI devices').click()
  await btn(page, 'Enable MIDI').click()
  await field(page, 'MIDI input').selectOption('test-input')
  await field(page, 'MIDI output').selectOption('test-output')
  await page.getByText('Incoming MIDI clock', { exact: true }).click()
  const follow = page.getByLabel('Follow MIDI transport')
  const transmit = page.getByLabel('Send transport clock')
  const match = btn(page, 'Match project tempo to MIDI clock')
  const value = page.getByRole('group', { name: 'Clock measurement' })
  await expect(follow).not.toBeChecked()
  await expect(match).toBeDisabled()
  await send(page, [0xfa])
  await send(page, [0xf8])
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await send(page, [0xfc])
  // A stop and port change reset timing history without enabling new permissions.
  await unplug(page, 'disconnected')
  await expect(page.getByText(/Input disconnected/)).toBeVisible()
  await unplug(page, 'connected')
  await expect(page.getByText(/Input disconnected/)).toHaveCount(0)
  const details = page.locator('details').filter({ hasText: 'Incoming MIDI clock' })
  if (!(await details.evaluate((e) => (e as HTMLDetailsElement).open)))
    await details.locator('summary').click()
  const stopMeasurement = await steadyClock(page)
  await expect(value).toContainText('125.00 BPM')
  await match.click()
  await stopMeasurement()
  await expect(page.locator('input[aria-label="Tempo BPM"]')).toHaveValue(/^125(\.0+)?$/)
  await follow.check()
  await expect(transmit).toBeDisabled()
  await send(page, [0xf2, 12, 0])
  await send(page, [0xfb])
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  const run = () =>
    page.evaluate(() => {
      const pulse = () => window.dispatchEvent(new CustomEvent('test-midi', { detail: [0xf8] }))
      pulse()
      const timer = window.setInterval(pulse, 20)
      window.addEventListener('end-clock', () => window.clearInterval(timer), { once: true })
    })
  const halt = () => page.evaluate(() => window.dispatchEvent(new Event('end-clock')))
  await run()
  await expect(page.locator('#transport-state')).toHaveText('Playing')
  await expect(page.locator('#clock')).toHaveText(/^00:0[12]\./)
  await halt()
  await send(page, [0xfc])
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await send(page, [0xfa])
  await run()
  await expect(page.locator('#transport-state')).toHaveText('Playing')
  await expect(page.locator('#clock')).toHaveText(/^00:00\./)
  await halt()
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await expect(page.getByText(/MIDI clock lost/)).toBeVisible()
  await btn(page, 'Start MIDI take').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording MIDI')
  await send(page, [0x90, 62, 78])
  await send(page, [0xfa])
  await send(page, [0xf8])
  await send(page, [0xfc])
  await expect(page.locator('#transport-state')).toHaveText('Recording MIDI')
  await send(page, [0x80, 62, 60])
  await btn(page, 'Stop').click()
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await unplug(page, 'disconnected')
  await unplug(page, 'connected')
  await btn(page, 'MIDI devices').click()
  await expect(follow).not.toBeChecked()
  await expect(transmit).toBeEnabled()
  await btn(page, 'Disconnect MIDI').click()
  expect(errors).toEqual([])
})

test('abandoned Web MIDI permission cannot attach a delayed input', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'No live worklet on Windows WebKit')
  const errors = watch(page)
  await simulatedPorts(page)
  await page.addInitScript(() => {
    // The simulated access is held until the user has dismissed this attempt.
    window.addEventListener('hold-access', () => {
      const request = navigator.requestMIDIAccess
      Object.defineProperty(navigator, 'requestMIDIAccess', {
        configurable: true,
        value: () =>
          new Promise((resolve) => {
            document.documentElement.dataset.midiRequested = 'true'
            window.addEventListener(
              'complete-access',
              () => void request.call(navigator, { sysex: false }).then(resolve),
              { once: true },
            )
          }),
      })
    })
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  await page.evaluate(() => window.dispatchEvent(new Event('hold-access')))
  await btn(page, 'MIDI devices').click()
  await btn(page, 'Enable MIDI').click()
  await page.waitForFunction(() => document.documentElement.dataset.midiRequested === 'true')
  await btn(page, 'Cancel MIDI connection').click()
  await page.evaluate(() => window.dispatchEvent(new Event('complete-access')))
  await expect(btn(page, 'Enable MIDI')).toBeVisible()
  await expect(field(page, 'MIDI input')).toHaveCount(0)
  expect(await page.evaluate(() => window.virtualDevice.opens)).toBe(0)
  expect(errors).toEqual([])
})

test('outgoing clock cues a nonzero position before Continue, then stops once when disabled', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on Windows WebKit')
  const errors = watch(page)
  await simulatedPorts(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  await btn(page, 'MIDI devices').click()
  await btn(page, 'Enable MIDI').click()
  await field(page, 'MIDI output').selectOption('test-output')
  await page.getByLabel('Send transport clock').check()
  await btn(page, 'Close').click()
  await page.locator('.position').click()
  await write(page, 'Playhead frame', 12001)
  await btn(page, 'Close').click()
  await btn(page, 'Play').click()
  const log = () => page.evaluate(() => window.virtualDevice.sent.filter((m) => m.data[0] >= 0xf0))
  await expect.poll(async () => (await log()).length).toBeGreaterThan(8)
  const messages = await log()
  expect(messages.slice(0, 3).map((m) => m.data)).toEqual([[0xf2, 2, 0], [0xfb], [0xf8]])
  const pulses = messages.filter((m) => m.data[0] === 0xf8)
  expect(pulses[2].at - pulses[0].at).toBeCloseTo(1000 / 24, 3)
  await btn(page, 'MIDI devices').click()
  await page.getByLabel('Send transport clock').uncheck()
  await btn(page, 'Close').click()
  await btn(page, 'Stop').click()
  const end = await log()
  expect(end.at(-1)?.data).toEqual([0xfc])
  expect(end.filter((m) => m.data[0] === 0xfc)).toHaveLength(1)
  expect(errors).toEqual([])
})
