import { test, expect, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { audioClip, newTrack, newProject, songTemplate, head } from '../../src/domain'
import { pack } from '../../src/storage/archive'
import { validateProject } from '../../src/storage/validate'
import type { Project } from '../../src/model'
import { wave, decodeDownload } from './signals'
import { watch } from './support'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const seconds = Number(process.env.MX_WRITE_SECONDS || 0)
const report = (values: number[]) => {
  const list = [...values].sort((a, b) => a - b)
  const p = (t: number) => Math.round((list[Math.ceil(list.length * t) - 1] ?? 0) * 100) / 100
  return { count: list.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) }
}
type Profile = {
  enabled: boolean
  ui: number[]
  long: number[]
  input: number[]
  levels: number[]
  last: number
}
type Target = Window & { motion: Profile }
if (seconds > 0)
  test('sustained automation on 16 active channels changes live sound and preserves the exact recorded curve', async ({
    page,
    browserName,
  }, info) => {
    test.skip(browserName === 'webkit', 'No audio worklet in this WebKit')
    test.setTimeout((seconds + 150) * 1000)
    expect(Number.isInteger(seconds) && seconds >= 5 && seconds <= 120).toBe(true)
    const errors = watch(page)
    const duration = seconds + 8
    const bytes = wave(48000, duration)
    for (let i = 44; i < bytes.length; i += 4) {
      bytes.writeInt16LE(4096, i)
      bytes.writeInt16LE(-2048, i + 2)
    }
    const id = createHash('sha256').update(bytes).digest('hex')
    const asset = {
      id,
      name: 'Generated level probe.wav',
      codec: 'WAV',
      channels: 2,
      rate: 48000,
      bits: 16,
      frames: 48000 * duration,
      size: bytes.length,
    }
    const song = songTemplate('Sustained control movement')
    for (let i = 0; i < 16; i++) {
      const t = newTrack('audio', 'Channel ' + (i + 1), i)
      t.clips = [audioClip(asset)]
      t.gainDb = i ? -48 : 0
      song.tracks.push(t)
    }
    const project = { ...newProject(song), assets: { [id]: asset } }
    const file = await pack(project, new Map([[id, new Blob([bytes])]]), true)
    await page.goto('./')
    await expect(page.locator('.busy')).toHaveCount(0)
    await page.locator('input[type=file]').setInputFiles({
      name: 'Run.mixelry',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await file.arrayBuffer()),
    })
    await expect(page.locator('.clip').first()).toBeVisible()
    await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
    await btn(page, 'Automation · Channel 1').click()
    await page.getByRole('combobox', { name: 'Automation mode' }).selectOption('latch')
    await btn(page, 'Play').click()
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    const fader = page.getByRole('slider', { name: 'Write value' })
    const r = (await fader.boundingBox())!
    await page.evaluate(() => {
      const record = ((window as unknown as Target).motion = {
        enabled: true,
        ui: [],
        long: [],
        input: [],
        levels: [],
        last: 0,
      } as Profile)
      const meter = document.querySelector<HTMLElement>('.master-meter .meter')!
      const field = document.querySelector<HTMLInputElement>('input[aria-label="Write value"]')!
      requestAnimationFrame(function paint(t) {
        if (!record.enabled) return
        if (record.last) record.ui.push(t - record.last)
        record.last = t
        record.levels.push(Number(meter.style.getPropertyValue('--a')))
        requestAnimationFrame(paint)
      })
      field.addEventListener(
        'input',
        (e) => {
          if (record.enabled) requestAnimationFrame(() => record.input.push(performance.now() - e.timeStamp))
        },
        { capture: true },
      )
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        new PerformanceObserver((observe) => {
          if (record.enabled) record.long.push(...observe.getEntries().map((v) => v.duration))
        }).observe({ entryTypes: ['longtask'] })
      }
    })
    const y = r.y + r.height * 0.5
    await page.mouse.move(r.x + r.width * 0.45, y)
    await page.mouse.down()
    let events = 0
    const start = performance.now()
    while (performance.now() - start < seconds * 1000) {
      const t = (performance.now() - start) / 1000
      const x = 0.53 + 0.21 * Math.sin(t * 3.9) + 0.07 * Math.cos(t * 11.7)
      await page.mouse.move(r.x + r.width * x, y)
      events++
      const wait = start + events * 40 - performance.now()
      if (wait > 0) await page.waitForTimeout(wait)
    }
    await page.mouse.up()
    await expect(page.locator('.writing-envelope')).toHaveCount(1)
    const data = await page.evaluate(() => {
      const state = (window as unknown as Target).motion
      state.enabled = false
      return state
    })
    const stop = performance.now()
    await btn(page, 'Stop').click()
    await expect(page.locator('#transport-state')).toHaveText('Stopped')
    const stopMs = performance.now() - stop
    await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
    const publishedMs = performance.now() - stop
    await page.getByTitle('Audio diagnostics', { exact: true }).click()
    const log = page.waitForEvent('download')
    await btn(page, 'Export diagnostics').click()
    const diagnostics = JSON.parse(readFileSync(await (await log).path(), 'utf8')).audio
    await btn(page, 'Close').click()
    await btn(page, 'Save portable project').click()
    const copy = page.waitForEvent('download')
    await btn(page, 'Download full history').click()
    const saved = readFileSync(await (await copy).path())
    const p = JSON.parse(saved.toString('utf8', 48, 48 + saved.readUInt32LE(12))).project as Project
    validateProject(p)
    expect(p.revisions).toHaveLength(2)
    const points = head(p).song.tracks[0].automation[0].points
    expect(points.length).toBeGreaterThan(seconds * 6)
    expect(points.at(-1)!.frame - points[0].frame).toBeGreaterThan((seconds - 0.5) * 48000)
    const levels = data.levels.slice(45)
    const range = Math.max(...levels) - Math.min(...levels)
    expect(range).toBeGreaterThan(0.12)
    await page.reload()
    await expect(page.locator('.clip').first()).toBeVisible()
    await btn(page, 'Export').click()
    await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
    const event = page.waitForEvent('download', { timeout: 90000 })
    await btn(page, 'Render mix').click()
    const path = info.outputPath('written-live.wav')
    await (await event).saveAs(path)
    const { samples, frames } = decodeDownload(path)
    expect(frames).toBe(duration * 48000)
    let k = 0,
      worst = 0
    for (let i = 0; i < frames; i++) {
      while (k + 1 < points.length && points[k + 1].frame <= i) k++
      const a = points[k],
        b = points[k + 1]
      const db =
        b && i > a.frame ? a.value + ((b.value - a.value) * (i - a.frame)) / (b.frame - a.frame) : a.value
      const gain = 10 ** (db / 20) + 15 * 10 ** (-48 / 20)
      worst = Math.max(
        worst,
        Math.abs(0.125 * gain - samples[i * 2]),
        Math.abs(-0.0625 * gain - samples[i * 2 + 1]),
      )
    }
    const payload = {
      time: new Date().toISOString(),
      version: page.context().browser()?.version(),
      seconds,
      events,
      points: points.length,
      revisions: p.revisions.length,
      range,
      frames,
      worst,
      stopMs,
      publishedMs,
      display: report(data.ui),
      input: report(data.input),
      tasks: report(data.long),
      diagnostics,
      errors,
    }
    const summary = JSON.stringify(payload, null, 2)
    writeFileSync('artifacts/' + info.project.name + '-write-' + seconds + '.json', summary)
    console.log(
      'Wrote',
      events,
      'events,',
      points.length,
      'points. Graph plans',
      diagnostics.plans,
      'max error',
      worst,
      'p95 UI / input',
      payload.display.p95,
      payload.input.p95,
    )
    expect(worst).toBeLessThan(2e-7)
    expect(diagnostics.faults).toBe(0)
    expect(diagnostics.gaps).toBe(0)
    expect(diagnostics.underruns).toBe(0)
    expect(diagnostics.processorFailures).toBe(0)
    expect(diagnostics.plans).toBeLessThan(10)
    expect(errors).toEqual([])
  })
