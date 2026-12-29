import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { audioClip, newProject, newTrack, songTemplate, head } from '../../src/domain'
import { recordingWave, decodePcm } from '../../src/media/pcm'
import { RATE, type AudioClip } from '../../src/model'
import { packProject, unpackProject } from '../../src/storage'
import { audio, synthetic, leadMs, takeMs, hz } from '../vocal-backing-probes'
import { watch } from './support'

const panel = (page: Page) => page.getByRole('dialog', { name: 'Backing vocals' })
const action = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true })
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const field = (p: Page, name: string) => panel(p).getByLabel(name, { exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
async function value(p: Page, label: string, n: number) {
  const input = field(p, label)
  await input.fill(String(n))
  await input.press('Enter')
}
async function open(p: Page) {
  await p.keyboard.press('Control+k')
  const search = p.getByRole('searchbox', { name: 'Search commands' })
  await search.fill('Backing vocals')
  await search.press('Enter')
  await expect(panel(p)).toBeVisible()
}
async function fixture(p: Page, repeated = false, empty = false) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  if (empty) {
    await open(p)
    await expect(action(p, 'Choose audio')).toBeVisible()
    await action(p, 'Close').click()
  }
  const s = songTemplate('Generated speech probes')
  const pr = newProject(s),
    blobs = new Map<string, Blob>()
  s.chords = [{ id: 'ref', tick: 0, root: 2, quality: 'major', inversion: 0 }]
  const repeat = Array.from({ length: 8 }, (_, i) => 230 + i * 435)
  for (const [i, name] of ['Lead', 'Alternate'].entries()) {
    const { samples } = synthetic(repeated ? repeat : i ? takeMs : leadMs, i, repeated)
    const blob = recordingWave(audio(samples))
    const id = createHash('sha256')
      .update(new Uint8Array(await blob.arrayBuffer()))
      .digest('hex')
    const asset = (pr.assets[id] = {
      id,
      rate: RATE,
      frames: samples.length,
      channels: 1,
      name: name + '.wav',
      size: blob.size,
      bits: 32,
      codec: 'WAV float',
    })
    blobs.set(id, blob)
    const t = newTrack('audio', name, i)
    t.clips = [{ ...audioClip(asset, i ? 8000 : 2700), id: i ? 'take' : 'lead' }]
    s.tracks.push(t)
  }
  const file = await packProject(pr, blobs, true)
  await p.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Vocals.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await file.arrayBuffer()),
  })
  await expect(p.locator('.clip')).toHaveCount(2)
  await saved(p)
  await open(p)
  await field(p, 'Lead clip').selectOption('lead')
  return { errors, original: s }
}
async function file(p: Page, name: string) {
  const waiting = p.waitForEvent('download')
  await button(p, name).click()
  return new Blob([new Uint8Array(readFileSync(await (await waiting).path()))])
}
async function archive(p: Page) {
  await saved(p)
  await button(p, 'Save portable project').click()
  return unpackProject(await file(p, 'Download full history'))
}
async function audit(page: Page) {
  const results = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(results.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
}
test('Harmony plus a double audition, publish together, undo, reload and reopen their source without pitch stacking', async ({
  page,
  browserName,
}, info) => {
  const { errors, original } = await fixture(page, false, true)
  await action(page, 'Analyze phrase').click()
  await expect(field(page, 'Target note 1')).toBeVisible()
  await field(page, 'Pitch rule').selectOption('interval')
  await value(page, 'Interval (st)', 4)
  await field(page, 'Target note 2').selectOption('skip')
  await page.screenshot({ path: info.outputPath('harmony.png') })
  await action(page, 'Add double').click()
  await value(page, 'Delay (ms)', 17.5)
  await value(page, 'Seed', 321)
  await action(page, 'Prepare preview').click()
  await expect(action(page, 'Download voice 2 WAV')).toBeVisible()
  await expect(page.locator('.clip')).toHaveCount(2)
  await audit(page)
  await page.screenshot({ path: info.outputPath('double.png') })
  if (browserName !== 'webkit') {
    await action(page, 'Original A').click()
    await expect(action(page, 'Original A')).toHaveAttribute('aria-pressed', 'true')
    await action(page, 'Result B').click()
    await expect(action(page, 'Result B')).toHaveAttribute('aria-pressed', 'true')
    await action(page, 'Difference').click()
    await expect(action(page, 'Difference')).toHaveAttribute('aria-pressed', 'true')
    await action(page, 'Stop preview').click()
  }
  const first = await file(page, 'Download voice 1 WAV')
  const printed = (await decodePcm(first)).pcm.channels[0]
  expect(Math.abs(hz(printed, 13500, 17500) - 178.3 * 2 ** (4 / 12))).toBeLessThan(1.5)
  expect(printed.slice(30500, 33200).every((x) => Math.abs(x) < 1e-5)).toBe(true)
  await action(page, 'Add tracks').click()
  await expect(panel(page)).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(4)
  await saved(page)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  await button(page, 'Redo').click()
  await expect(page.locator('.clip')).toHaveCount(4)
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(4)
  await open(page)
  await field(page, 'Lead clip').selectOption({ index: 2 })
  await action(page, 'Load original setup').click()
  await expect(field(page, 'Interval (st)')).toHaveValue('4')
  await action(page, 'Analyze phrase').click()
  await expect(field(page, 'Target note 2')).toHaveValue('skip')
  await action(page, 'Prepare preview').click()
  const replay = await file(page, 'Download voice 1 WAV')
  expect(Buffer.from(await replay.arrayBuffer()).equals(Buffer.from(await first.arrayBuffer()))).toBe(true)
  await action(page, 'Close').click()
  const { project } = await archive(page)
  const song = head(project).song
  expect(song.tracks.slice(0, 2)).toEqual(original.tracks)
  expect(project.revisions.filter((r) => r.label === 'Add backing vocals')).toHaveLength(1)
  expect(song.tracks[2].clips[0].start).toBe(2700)
  expect(song.tracks[3].clips[0].start).toBe(2700 + 840)
  expect((song.tracks[3].clips[0] as AudioClip).backing?.voice).toMatchObject({ kind: 'double', seed: 321 })
  expect(errors).toEqual([])
})

test('Review suggested anchors, reject crossing, correct manually, and commit to a new track with the lead untouched', async ({
  page,
}, info) => {
  const { errors, original } = await fixture(page)
  await action(page, 'Align performances').click()
  await field(page, 'Separate take').selectOption('take')
  await action(page, 'Analyze phrase').click()
  await action(page, 'Use matched anchors').click()
  await expect(panel(page)).toContainText('8 anchors')
  await value(page, 'Lead anchor 2 (ms)', 101)
  await expect(action(page, 'Prepare preview')).toBeDisabled()
  await action(page, 'Undo anchor edit').click()
  await expect(action(page, 'Prepare preview')).toBeEnabled()
  await action(page, 'Redo anchor edit').click()
  await expect(action(page, 'Prepare preview')).toBeDisabled()
  await value(page, 'Lead anchor 2 (ms)', 586)
  await expect(panel(page)).toContainText('Manual')
  await field(page, 'Mute original take when adding the aligned track').check()
  await audit(page)
  await page.screenshot({ path: info.outputPath('alignment.png') })
  await action(page, 'Prepare preview').click()
  await expect(action(page, 'Add tracks')).toBeEnabled()
  await action(page, 'Add tracks').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  const { project, blobs } = await archive(page)
  const song = head(project).song
  expect(song.tracks[0]).toEqual(original.tracks[0])
  expect(song.tracks[1].clips[0].muted).toBe(true)
  const added = song.tracks[2].clips[0] as AudioClip
  expect(added.backing?.voice.kind).toBe('align')
  if (added.backing?.voice.kind === 'align') expect(added.backing.voice.anchors[1].lead).toBe(586 * 48)
  const samples = (await decodePcm(blobs.get(added.assetId)!)).pcm.channels[0]
  const at = leadMs[0] * 48 + 2700 - added.start
  expect(samples.slice(at - 200, at + 200).some((x) => Math.abs(x) > 0.06)).toBe(true)
  expect(errors).toEqual([])
})

test('Repeated syllables require hand placement, a cancelled worker preserves anchors and retry can publish', async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const Native = window.Worker
    let waiting = true
    window.Worker = class extends Native {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (options?.name !== 'mixelry backing vocals') return
        const send = this.postMessage.bind(this)
        Object.defineProperty(this, 'postMessage', {
          value: (message: { op?: string }, opts: StructuredSerializeOptions) => {
            if (waiting && message.op === 'build') {
              waiting = false
              return
            }
            send(message, opts)
          },
        })
      }
    }
  })
  const { errors } = await fixture(page, true)
  await action(page, 'Align performances').click()
  await action(page, 'Analyze phrase').click()
  await expect(panel(page)).toContainText('too repetitive')
  await expect(panel(page)).not.toContainText('% match score')
  await expect(action(page, 'Use matched anchors')).toHaveCount(0)
  await expect(action(page, 'Prepare preview')).toBeDisabled()
  await action(page, 'Add anchor').click()
  await action(page, 'Add anchor').click()
  await expect(action(page, 'Prepare preview')).toBeEnabled()
  await action(page, 'Prepare preview').click()
  await action(page, 'Cancel processing').click()
  await expect(panel(page)).toContainText('Cancelled')
  await expect(panel(page)).toContainText('2 anchors')
  await expect(action(page, 'Add tracks')).toBeDisabled()
  await expect(page.locator('.clip')).toHaveCount(2)
  await page.setViewportSize({ width: 390, height: 730 })
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(
    await panel(page)
      .locator('.dialog-content')
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await action(page, 'Prepare preview').click()
  await expect(action(page, 'Add tracks')).toBeEnabled()
  await action(page, 'Add tracks').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  const { project } = await archive(page)
  expect(project.revisions.filter((r) => r.label === 'Align backing performance')).toHaveLength(1)
  expect(head(project).song.tracks[1].clips[0].muted).toBeFalsy()
  expect(errors).toEqual([])
})
