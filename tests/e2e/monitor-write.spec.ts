import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { decodeDownload, wave } from './signals'
import { holdWorklet, watch } from './support'
import { simulatedPorts, send } from './virtual-midi'
import type { Project } from '../../src/model'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const mode = (p: Page) => p.getByRole('combobox', { name: 'Automation mode' })
const peak = (p: Page) =>
  p
    .locator('.master-meter .meter')
    .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a')))
async function start(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  const bytes = wave(48000, 8)
  for (let i = 44; i < bytes.length; i += 4) {
    bytes.writeInt16LE(4096, i)
    bytes.writeInt16LE(-2048, i + 2)
  }
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: 'Hold.wav', mimeType: 'audio/wav', buffer: bytes })
  await expect(p.locator('.clip')).toHaveCount(1)
  await btn(p, 'Automation · Hold').click()
  return errors
}
test('latch must affect audible samples while held, commit only through stop and replay the written value', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const errors = await start(page)
  await mode(page).selectOption('latch')
  await btn(page, 'Play').click()
  await expect.poll(() => peak(page)).toBeCloseTo(1 + Math.log10(0.125) / 3, 3)
  const write = page.getByRole('slider', { name: 'Write value' })
  await write.press('Home')
  await expect(write).toHaveValue('-60')
  await page.waitForTimeout(1100)
  const during = await peak(page)
  console.log('Hold monitor', during, 'at', await page.locator('#clock').textContent())
  expect(during).toBeLessThan(0.001)
  await btn(page, 'Stop').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await btn(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const file = readFileSync(await (await event).path())
  const p = JSON.parse(file.toString('utf8', 48, 48 + file.readUInt32LE(12))).project as Project
  expect(p.revisions.filter((r) => r.label.startsWith('Write '))).toHaveLength(1)
  const points = head(p).song.tracks[0].automation[0].points
  const startFrame = points.find((p) => p.value === -60)!.frame
  const lastFrame = points.findLast((p) => p.value === -60)!.frame
  expect(lastFrame - startFrame).toBeGreaterThan(44000)
  expect(points.at(-1)?.value).toBe(0)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const render = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const path = info.outputPath('latch.wav')
  await (await render).saveAs(path)
  const { samples, frames } = decodeDownload(path)
  expect(frames).toBe(384000)
  expect(samples[2 * (startFrame + 24000)]).toBe(Math.fround(0.125 * 0.001))
  expect(samples[2 * (lastFrame + 1)]).toBe(0.125)
  expect(errors).toEqual([])
})

test('cancelling an audible touch pass restores the old sound without a revision', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on this host')
  const errors = await start(page)
  await mode(page).selectOption('touch')
  await btn(page, 'Play').click()
  await expect.poll(() => peak(page)).toBeCloseTo(1 + Math.log10(0.125) / 3, 3)
  const fader = page.getByRole('slider', { name: 'Write value' })
  const trace = await page.evaluateHandle(() => {
    const events: string[] = []
    for (const name of [
      'pointerdown',
      'pointerup',
      'pointercancel',
      'lostpointercapture',
      'input',
      'change',
      'keydown',
      'keyup',
      'blur',
      'focusout',
    ]) {
      window.addEventListener(
        name,
        (event) => {
          const t = event.target as HTMLInputElement
          if (t.getAttribute?.('aria-label') === 'Write value' || name === 'keydown' || name === 'keyup')
            events.push(
              name +
                ' ' +
                ((event as KeyboardEvent).key ?? '') +
                ' ' +
                (t.value ?? '') +
                ' ' +
                String(event.defaultPrevented),
            )
        },
        true,
      )
    }
    return events
  })
  const rect = (await fader.boundingBox())!
  await page.mouse.move(rect.x + 2, rect.y + rect.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(1100)
  expect(await peak(page)).toBeLessThan(0.001)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  console.log('Touch cancellation', await trace.jsonValue())
  await trace.dispose()
  await expect.poll(() => peak(page)).toBeCloseTo(1 + Math.log10(0.125) / 3, 3)
  await btn(page, 'Stop').click()
  await expect(page.locator('.auto-point')).toHaveCount(0)
  expect(errors).toEqual([])
})

async function savedPass(p: Page) {
  await expect(p.locator('.save-status')).toHaveText('Saved in this browser')
  await btn(p, 'Save portable project').click()
  const next = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const raw = readFileSync(await (await next).path())
  return JSON.parse(raw.toString('utf8', 48, 48 + raw.readUInt32LE(12))).project as Project
}
test('a latched wheel ride crosses from the track to the mixer in one audible undoable edit', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet in Windows WebKit')
  const errors = await start(page)
  await mode(page).selectOption('latch')
  const track = page.getByRole('slider', { name: 'Volume Hold', exact: true })
  await btn(page, 'Play').click()
  await expect(track).toHaveAttribute('data-write', 'surface')
  await track.hover()
  for (let i = 1; i <= 4; i++) {
    await page.mouse.wheel(0, 100)
    await expect(track).toHaveValue(String(-i))
  }
  await expect.poll(() => peak(page)).toBeCloseTo(1 + Math.log10(0.125) / 3 - 4 / 60, 3)
  await expect(page.locator('.writing-envelope')).toHaveCount(1)
  await btn(page, 'Mixer').click()
  const fader = page.getByRole('slider', { name: 'Fader Hold', exact: true })
  await expect(fader).toHaveValue('-4')
  await fader.hover()
  await page.mouse.wheel(0, -100)
  await expect(fader).toHaveValue('-3')
  await expect(track).toHaveValue('-3')
  await expect.poll(() => peak(page)).toBeCloseTo(1 + Math.log10(0.125) / 3 - 3 / 60, 3)
  await btn(page, 'Stop').click()
  await expect(track).toHaveValue('0')
  await btn(page, 'Undo').click()
  await btn(page, 'Automation · Hold').click()
  await expect(page.locator('.auto-point')).toHaveCount(0)
  await btn(page, 'Redo').click()
  await expect(page.locator('.auto-point').first()).toBeAttached()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(1)
  const p = await savedPass(page)
  const channel = head(p).song.tracks[0]
  expect(p.revisions.filter((r) => r.label.startsWith('Write '))).toHaveLength(1)
  expect(channel.gainDb).toBe(0)
  expect(channel.automation[0].points.some((v) => v.value === -4)).toBe(true)
  expect(channel.automation[0].points.some((v) => v.value === -3)).toBe(true)
  expect(errors).toEqual([])
})
test('a learned MIDI fader writes Touch in one pass and returns without changing static gain', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'No live worklet on Windows WebKit')
  await simulatedPorts(page)
  const errors = await start(page)
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('MIDI devices and mapping')
  await page.keyboard.press('Enter')
  await btn(page, 'Enable MIDI').click()
  await page.getByLabel('MIDI input', { exact: true }).selectOption('test-input')
  await page.getByLabel('Learn a CC', { exact: true }).selectOption('gain')
  await btn(page, 'MIDI learn').click()
  await send(page, [0xb3, 7, 100])
  await expect(page.getByText('Ch 4 CC 7 · Track volume')).toBeVisible()
  await btn(page, 'Close').click()
  await mode(page).selectOption('touch')
  await btn(page, 'Play').click()
  await expect.poll(() => peak(page)).toBeGreaterThan(0.6)
  // The controller releases 240 ms after the last movement. Sampling
  // only after the gesture can miss the dip and read end-of-song silence.
  const reading = await page.locator('.master-meter .meter').evaluateHandle((el) => {
    const transport = document.querySelector('#transport-state')!
    const status = document.querySelector('.save-status')!
    const levels: number[] = []
    const observer = new MutationObserver(() => {
      if (transport.textContent !== 'Playing' || status.textContent !== 'Writing automation…') return
      const value = (el as HTMLElement).style.getPropertyValue('--a')
      if (value) levels.push(Number(value))
    })
    observer.observe(el, { attributes: true, attributeFilter: ['style'] })
    return { levels, observer }
  })
  try {
    // Drive the same virtual port at the requested cadence, independent
    // of round-trip time for individual Playwright protocol calls.
    const status = await page.evaluate(async () => {
      for (let i = 0; i < 12; i++) {
        window.dispatchEvent(new CustomEvent('test-midi', { detail: [0xb3, 7, 70 - i] }))
        await new Promise((r) => setTimeout(r, 34))
      }
      return document.querySelector('.save-status')?.textContent
    })
    expect(status).toBe('Writing automation…')
    await expect.poll(() => reading.evaluate(({ levels }) => Math.min(...levels))).toBeLessThan(0.42)
    const during = await reading.evaluate(({ levels }) => Math.min(...levels))
    expect(during).toBeGreaterThan(0)
    await expect(page.locator('.auto-point').first()).toBeAttached()
    await expect.poll(() => peak(page)).toBeCloseTo(1 + Math.log10(0.125) / 3, 3)
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    console.log('Touch meter minimum while writing', during)
  } finally {
    await reading.evaluate(({ observer }) => observer.disconnect())
    await reading.dispose()
  }
  await btn(page, 'Stop').click()
  const p = await savedPass(page)
  expect(head(p).song.tracks[0].gainDb).toBe(0)
  const lane = head(p).song.tracks[0].automation[0]
  expect(lane.points.some((v) => v.value < -25)).toBe(true)
  expect(p.revisions.filter((r) => r.label.startsWith('Write '))).toHaveLength(1)
  const quiet = lane.points.find((v) => v.value === -26.55)!
  const returned = lane.points.at(-1)!
  expect(returned.value).toBe(0)
  expect(returned.frame).toBeGreaterThan(quiet.frame)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const download = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const output = info.outputPath('touch.wav')
  await (await download).saveAs(output)
  const { samples, frames } = decodeDownload(output)
  expect(frames).toBe(384000)
  expect(samples[quiet.frame * 2]).toBeCloseTo(0.125 * 10 ** (-26.55 / 20), 7)
  expect(samples[returned.frame * 2]).toBe(0.125)
  expect(errors).toEqual([])
})

test('a corrected speaker timestamp during a wheel ride keeps latch active and records one ordered curve', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on Windows WebKit')
  await page.addInitScript(() => {
    // The rendered clock continues to advance. Only the estimated output
    // position regresses, as can happen while the browser refines latency.
    let late = false
    window.addEventListener('speaker-late', () => {
      late = true
    })
    window.addEventListener('speaker-current', () => {
      late = false
    })
    Object.defineProperty(AudioContext.prototype, 'getOutputTimestamp', {
      configurable: true,
      value(this: AudioContext) {
        const contextTime = Math.max(0, this.currentTime - (late ? 0.24 : 0))
        if (late) document.documentElement.dataset.corrected = 'yes'
        return { contextTime, performanceTime: performance.now() }
      },
    })
  })
  const errors = await start(page)
  await mode(page).selectOption('latch')
  const track = page.getByRole('slider', { name: 'Volume Hold', exact: true })
  await btn(page, 'Play').click()
  await expect(page.locator('#clock')).toHaveText(/^00:00\.[4-9]|^00:0[1-4]\./)
  await track.hover()
  await page.mouse.wheel(0, 100)
  await expect(track).toHaveValue('-1')
  await expect(page.locator('.writing-envelope')).toHaveCount(1)
  await page.evaluate(() => window.dispatchEvent(new Event('speaker-late')))
  await expect(page.locator('html')).toHaveAttribute('data-corrected', 'yes')
  await page.mouse.wheel(0, 100)
  await expect(track).toHaveValue('-2')
  await expect(mode(page)).toHaveValue('latch')
  await expect(page.locator('.save-status')).toHaveText('Writing automation…')
  await page.evaluate(() => window.dispatchEvent(new Event('speaker-current')))
  await page.mouse.wheel(0, 100)
  await expect(track).toHaveValue('-3')
  await expect.poll(() => peak(page)).toBeCloseTo(1 + Math.log10(0.125) / 3 - 3 / 60, 3)
  await btn(page, 'Stop').click()
  const p = await savedPass(page)
  expect(p.revisions.filter((r) => r.label.startsWith('Write '))).toHaveLength(1)
  const points = head(p).song.tracks[0].automation[0].points
  expect(points.some((p) => p.value === -3)).toBe(true)
  expect(points.every((p, i) => !i || p.frame > points[i - 1].frame)).toBe(true)
  expect(head(p).song.tracks[0].gainDb).toBe(0)
  expect(errors).toEqual([])
})

test('fader wheel input during a delayed Play keeps the complete latch setting without changing static gain', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on Windows WebKit')
  const release = await holdWorklet(page)
  const errors = await start(page)
  await mode(page).selectOption('latch')
  const fader = page.getByRole('slider', { name: 'Volume Hold', exact: true })
  await btn(page, 'Play').click()
  try {
    await expect(page.locator('html')).toHaveAttribute('data-engine-waiting', 'true')
    await expect(fader).toHaveAttribute('data-write', 'surface')
    await fader.hover()
    for (let i = 1; i <= 4; i++) {
      await page.mouse.wheel(0, 100)
      await expect(fader).toHaveValue(String(-i))
    }
    await expect(page.locator('.writing-envelope')).toHaveCount(0)
  } finally {
    await release()
  }
  await expect(page.locator('.writing-envelope')).toHaveCount(1)
  await expect(fader).toHaveValue('-4')
  await expect.poll(() => peak(page)).toBeCloseTo(1 + Math.log10(0.125) / 3 - 4 / 60, 3)
  await btn(page, 'Stop').click()
  const project = await savedPass(page)
  expect(project.revisions.filter((r) => r.label.startsWith('Write '))).toHaveLength(1)
  const track = head(project).song.tracks[0]
  expect(track.gainDb).toBe(0)
  expect(track.automation[0].points.some((p) => p.value === -4)).toBe(true)
  expect(errors).toEqual([])
})
