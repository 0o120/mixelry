import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { watch } from './support'
import { wave, decodeDownload } from './signals'
import { pack } from '../../src/storage/archive'
import { audioClip, songTemplate, newTrack, newProject, commit, head } from '../../src/domain'
import type { Project } from '../../src/model'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function field(p: Page, name: string, v: number) {
  const control = p.getByRole('spinbutton', { name, exact: true })
  await control.fill(String(v))
  await control.press('Enter')
}

async function fixture(p: Page, impulses: boolean) {
  const errors = watch(p)
  const bytes = wave(48000, 4, 319)
  if (impulses) {
    bytes.fill(0, 44)
    // Two source impulses before the inspection start. A fully wet, no-feedback
    // delay must return them exactly 12,000 frames later.
    bytes.writeInt16LE(-16384, 44 + 337 * 4)
    bytes.writeInt16LE(8192, 44 + 441 * 4 + 2)
  }
  const id = createHash('sha256').update(bytes).digest('hex')
  const asset = {
    id,
    codec: 'WAV',
    bits: 16,
    rate: 48000,
    channels: 2,
    frames: 192000,
    size: bytes.length,
    name: 'Trace.wav',
  }
  const baseline = songTemplate('Check sections')
  baseline.tempo[0].bpm = 90
  const t = newTrack('audio', 'Impulse channel')
  t.effects.push({
    id: 'example-delay',
    type: 'delay',
    enabled: true,
    params: { time: 0.25, feedback: 0 },
    wet: 1,
  })
  t.clips = [audioClip(asset)]
  if (impulses) t.muted = true
  else t.gainDb = 20 * Math.log10(0.5)
  baseline.tracks.push(t)
  const project = { ...newProject(baseline), assets: { [id]: asset } }
  project.revisions[0].snapshot = 'Control version'
  const song = structuredClone(baseline)
  song.tracks[0].muted = false
  song.tracks[0].gainDb = 0
  song.tempo[0].bpm = 120
  const archive = commit(project, song, 'Direct test', { snapshot: 'Active version' })
  const file = await pack(archive, new Map([[id, new Blob([bytes])]]), true)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.locator('input[type=file]').setInputFiles({
    name: 'Compare.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await file.arrayBuffer()),
  })
  await expect(p.locator('.clip')).toHaveCount(1)
  await expect(p.locator('.save-status')).toHaveText('Saved in this browser')
  await btn(p, 'Versions').click()
  await p.getByText('Compare rendered audio', { exact: true }).click()
  await field(p, 'Comparison start frame', 12000)
  await field(p, 'Comparison length', 96000)
  return { errors, original: archive }
}

test('rendered versions include prior delay state, return exact stereo difference and keep the original branch', async ({
  page,
  browserName,
}, info) => {
  const { errors, original } = await fixture(page, true)
  await page.getByLabel('Comparison alignment').selectOption('beat')
  await expect(page.getByText(/B frame 16,000/)).toBeVisible()
  await page.getByLabel('Comparison alignment').selectOption('frame')
  await btn(page, 'Render both versions').click()
  const result = page.getByRole('group', { name: 'Difference measurement' })
  await expect(result).toContainText('2 differing frames')
  await expect(result).toContainText('First change at frame 12337')
  await expect(result).toContainText('largest at 12337')
  await expect(result).toContainText('Peak -6.02 dBFS')
  const event = page.waitForEvent('download')
  await btn(page, 'Download difference WAV').click()
  const difference = decodeDownload(await (await event).path())
  expect(difference.frames).toBe(96000)
  expect(difference.metadata.codec_name).toBe('pcm_f32le')
  expect(
    difference.samples.every((v, i) => v === (i === 337 * 2 ? -0.5 : i === 441 * 2 + 1 ? 0.25 : 0)),
  ).toBe(true)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-version-render.png' })
  if (browserName !== 'webkit') {
    await btn(page, 'Hear rendered A').click()
    await expect(btn(page, 'Hear rendered A')).toHaveAttribute('aria-pressed', 'true')
    await btn(page, 'Hear rendered B').click()
    await expect(btn(page, 'Hear rendered B')).toHaveAttribute('aria-pressed', 'true')
    await btn(page, 'Hear rendered A − B').click()
    await expect(btn(page, 'Hear rendered A − B')).toHaveAttribute('aria-pressed', 'true')
    await btn(page, 'Stop rendered comparison').click()
    await expect(page.locator('#transport-state')).toHaveText('Stopped')
  }
  if (info.project.name === 'chrome') {
    const report = await new AxeBuilder({ page })
      .include('.print-check')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
  await btn(page, 'Locate first change').click()
  await page.locator('.position').click()
  await expect(page.getByRole('spinbutton', { name: 'Playhead frame', exact: true })).toHaveValue('12337')
  await btn(page, 'Close').click()
  await btn(page, 'Save portable project').click()
  const download = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const data = readFileSync(await (await download).path())
  const restored = JSON.parse(data.toString('utf8', 48, 48 + data.readUInt32LE(12))).project as Project
  expect(restored.revisions).toEqual(original.revisions)
  expect(head(restored).song).toEqual(head(original).song)
  expect(Object.keys(restored.assets)).toEqual(Object.keys(original.assets))
  expect(errors).toEqual([])
})

test('measured LUFS trim cancels a half-level revision with no changed samples above the float floor', async ({
  page,
}) => {
  const { errors } = await fixture(page, false)
  await page.getByLabel('Match B to A in LUFS').check()
  await btn(page, 'Render both versions').click()
  const check = page.getByRole('group', { name: 'Difference measurement' })
  await expect(check).toContainText('Correlation 1.00000')
  await expect(page.getByText(/applied B trim 6.02 dB/)).toBeVisible()
  const event = page.waitForEvent('download')
  await btn(page, 'Download difference WAV').click()
  const audio = decodeDownload(await (await event).path())
  expect(audio.frames).toBe(96000)
  const peak = audio.samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0)
  expect(peak).toBeLessThan(1e-7)
  await page.locator('.revision').filter({ hasText: 'Active version' }).click()
  await page.getByText('Compare rendered audio', { exact: true }).click()
  await btn(page, 'Render both versions').click()
  await expect(check).toContainText('Exact null')
  await expect(check).toContainText('Peak −∞ dBFS')
  await btn(page, 'Close').click()
  expect(errors).toEqual([])
})

test('cancelled comparison worker cannot install a result and preview samples never replace the session', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const Native = window.Worker
    class Delayed extends Native {
      constructor(path: string | URL, options?: WorkerOptions) {
        super(path, options)
        if (options?.name !== 'mixelry version comparison' || document.documentElement.dataset.held) return
        const post = this.postMessage.bind(this)
        const close = this.terminate.bind(this)
        this.postMessage = (data) => {
          document.documentElement.dataset.held = 'yes'
          window.addEventListener('release-compare', () => post(data), { once: true })
        }
        this.terminate = () => {
          document.documentElement.dataset.terminated = 'yes'
          close()
        }
      }
    }
    window.Worker = Delayed
  })
  const { errors } = await fixture(page, true)
  await btn(page, 'Render both versions').click()
  await page.waitForFunction(() => document.documentElement.dataset.held === 'yes')
  await btn(page, 'Cancel render check').click()
  await page.waitForFunction(() => document.documentElement.dataset.terminated === 'yes')
  await page.evaluate(() => window.dispatchEvent(new Event('release-compare')))
  await expect(btn(page, 'Download difference WAV')).toHaveCount(0)
  await page.getByLabel('Match B to A in LUFS').check()
  await btn(page, 'Render both versions').click()
  await expect(page.locator('.print-check [role=alert]')).toContainText('measurable loudness')
  await page.getByLabel('Match B to A in LUFS').uncheck()
  await btn(page, 'Render both versions').click()
  await expect(page.getByRole('group', { name: 'Difference measurement' })).toContainText(
    '2 differing frames',
  )
  await btn(page, 'Close').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})
