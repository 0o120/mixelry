import { expect, test, type Page, type Locator } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { unpack } from '../../src/storage/archive'
import { head } from '../../src/domain'
import { validateProject } from '../../src/storage/validate'
import type { Project } from '../../src/model'
import { watch } from './support'
import { wave, decodeDownload } from './signals'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
function calibration(name: string, seconds: number, rate = 48000) {
  const buffer = wave(rate, seconds)
  for (let i = 0; i < rate * seconds; i++) {
    const sample = Math.round(5200 * Math.sin((2 * Math.PI * 440 * i) / rate))
    buffer.writeInt16LE(2 * sample, 44 + 4 * i)
    buffer.writeInt16LE(-sample, 46 + 4 * i)
  }
  return { name: name + '.wav', mimeType: 'audio/wav', buffer }
}
async function start(p: Page, count = 1) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles([calibration('A', 2), calibration('B', 1, 44100), calibration('C', 2)].slice(0, count))
  await expect(p.locator('.clip')).toHaveCount(count)
  await saved(p)
  await p.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await button(p, 'Zoom out').click()
  return errors
}
async function archive(p: Page) {
  await saved(p)
  await button(p, 'Save portable project').click()
  const event = p.waitForEvent('download')
  await button(p, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const project = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
  validateProject(project)
  return project
}
async function drag(
  p: Page,
  clip: Locator,
  side: 'left' | 'right',
  fraction: number,
  count = 1,
  cancel = false,
) {
  const rect = (await clip.boundingBox())!
  const x = side === 'left' ? rect.x + 1 : rect.x + rect.width - 2,
    y = rect.y + rect.height * 0.65
  await p.keyboard.down('Control')
  if (count > 1) await p.keyboard.down('Shift')
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + rect.width * fraction, y, { steps: 6 })
  await expect(p.locator('.stretch-hint')).toContainText(count + (count === 1 ? ' clip' : ' clips'))
  await expect(p.locator('.clip.stretching')).toHaveCount(count)
  if (cancel) await p.keyboard.press('Escape')
  await p.mouse.up()
  if (count > 1) await p.keyboard.up('Shift')
  await p.keyboard.up('Control')
  await expect(p.locator('.clip.stretching')).toHaveCount(0)
  await expect(p.locator('.busy')).toHaveCount(0)
  await saved(p)
}
test('Ctrl on the right edge preserves pitch and stereo, reload retains the root, reversing the edit restores the exact recording', async ({
  page,
}, info) => {
  const errors = await start(page)
  const clip = page.locator('.clip')
  await drag(page, clip, 'right', 0.49)
  await expect(clip).toHaveAccessibleName(/0 to 144000 frames/)
  await button(page, 'Export').click()
  const event = page.waitForEvent('download')
  await button(page, 'Render mix').click()
  const output = info.outputPath('stretched.wav')
  await (await event).saveAs(output)
  await button(page, 'Done').click()
  const { frames, samples } = decodeDownload(output)
  expect(frames).toBe(144000)
  const crossings: number[] = []
  let sum = 0,
    side = 0
  for (let i = 12000; i < frames - 12000; i++) {
    const a = samples[2 * i - 2],
      b = samples[i * 2]
    if (a < 0 && b >= 0) crossings.push(i - b / (b - a))
    sum += b * b
    side += (b + 2 * samples[2 * i + 1]) ** 2
  }
  const hz = ((crossings.length - 1) * 48000) / (crossings.at(-1)! - crossings[0])
  expect(Math.abs(hz - 440)).toBeLessThan(0.35)
  expect(sum).toBeGreaterThan(1500)
  expect(side / sum).toBeLessThan(1e-6)
  console.log('150% Ctrl edge', frames, 'frames', hz, 'Hz, stereo residual', side / sum)
  await page.reload()
  await expect(clip).toHaveAccessibleName(/0 to 144000 frames/)
  await button(page, 'Zoom out').click()
  await drag(page, clip, 'right', -1 / 3)
  await expect(clip).toHaveAccessibleName(/0 to 96000 frames/)
  const pr = await archive(page)
  const c = head(pr).song.tracks[0].clips[0]
  const original = pr.revisions.find((r) => r.label === 'Import audio')!.song.tracks[0].clips[0]
  expect(c).toEqual(original)
  expect(errors).toEqual([])
})
test('Ctrl selects across tracks, Ctrl alone affects one, Ctrl+Shift on either edge stretches the selection as one edit', async ({
  page,
}) => {
  const errors = await start(page, 3)
  const clips = page.locator('.clip')
  const selectB = () =>
    clips
      .nth(1)
      .locator('.clip-title')
      .click({ modifiers: ['Control'] })
  await selectB()
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await selectB()
  await expect(page.locator('.clip.selected')).toHaveCount(1)
  await selectB()
  await drag(page, clips.first(), 'left', 0.245)
  await expect(clips.first()).toHaveAccessibleName(/24000 to 96000 frames/)
  await expect(clips.nth(1)).toHaveAccessibleName(/0 to 48000 frames/)
  await button(page, 'Undo').click()
  await expect(clips.first()).toHaveAccessibleName(/0 to 96000 frames/)
  await clips.first().locator('.clip-title').click()
  if ((await page.locator('.clip.selected').count()) !== 2) await selectB()
  await drag(page, clips.first(), 'left', 0.245, 2, true)
  await expect(clips.first()).toHaveAccessibleName(/0 to 96000 frames/)
  await expect(clips.nth(1)).toHaveAccessibleName(/0 to 48000 frames/)
  await drag(page, clips.first(), 'left', 0.245, 2)
  await expect(clips.first()).toHaveAccessibleName(/24000 to 96000 frames/)
  await expect(clips.nth(1)).toHaveAccessibleName(/12000 to 48000 frames/)
  await expect(clips.nth(2)).toHaveAccessibleName(/0 to 96000 frames/)
  await drag(page, clips.first(), 'right', 0.66, 2)
  await expect(clips.first()).toHaveAccessibleName(/24000 to 144000 frames/)
  await expect(clips.nth(1)).toHaveAccessibleName(/12000 to 72000 frames/)
  await button(page, 'Undo').click()
  await expect(clips.first()).toHaveAccessibleName(/24000 to 96000 frames/)
  await expect(clips.nth(1)).toHaveAccessibleName(/12000 to 48000 frames/)
  await button(page, 'Redo').click()
  const pr = await archive(page)
  const [a, b, c] = head(pr).song.tracks.map((t) => t.clips[0])
  expect(a).toMatchObject({ length: 120000, stretchSource: { length: 96000, renderedLength: 120000 } })
  expect(b).toMatchObject({ length: 60000, stretchSource: { length: 48000, renderedLength: 60000 } })
  expect(c).toMatchObject({ start: 0, length: 96000 })
  if (c.kind !== 'audio' || a.kind !== 'audio') throw Error('Missing audio')
  expect(a.stretchSource?.assetId).toBe(c.assetId)
  expect(errors).toEqual([])
})

test('mixed audio and MIDI selection stretches notes and audio, an ordinary trim still edits the source boundary', async ({
  page,
}) => {
  const errors = await start(page)
  await button(page, 'Add instrument track').click()
  const row = page.locator('.key-row').filter({ has: button(page, 'Play C4') })
  const bounds = (await row.boundingBox())!
  await row.click({ position: { x: Math.floor(bounds.width * 0.25) + 6, y: 7 } })
  await expect(page.locator('.roll-grid .note')).toHaveCount(1)
  await button(page, 'Collapse lower panel').click()
  await button(page, 'Fit song').click()
  await button(page, 'Zoom out').click()
  const clips = page.locator('.clip')
  await clips
    .first()
    .locator('.clip-title')
    .click({ modifiers: ['Control'] })
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await drag(page, clips.last(), 'right', 0.25, 2)
  await expect(clips.first()).toHaveAccessibleName(/0 to 120000 frames/)
  await expect(clips.last()).toHaveAccessibleName(/0 to 240000 frames/)
  const pr = await archive(page)
  const base = pr.revisions.find((r) => r.id === head(pr).parent)!.song.tracks[1].clips[0]
  const next = head(pr).song.tracks[1].clips[0]
  if (base.kind !== 'midi' || next.kind !== 'midi') throw Error('Missing instrument clip')
  expect(next.notes[0]).toMatchObject({
    ...base.notes[0],
    tick: base.notes[0].tick * 1.25,
    duration: base.notes[0].duration * 1.25,
  })
  await button(page, 'Undo').click()
  await expect(clips.last()).toHaveAccessibleName(/0 to 192000 frames/)
  await expect(clips.first()).toHaveAccessibleName(/0 to 96000 frames/)
  const r = (await clips.first().boundingBox())!
  await page.mouse.move(r.x + 3, r.y + r.height * 0.56)
  await page.mouse.down()
  await page.mouse.move(r.x + 3 + r.width * 0.25, r.y + r.height * 0.56, { steps: 6 })
  await page.mouse.up()
  await expect(clips.first()).toHaveAccessibleName(/24000 to 96000 frames/)
  const trimmed = head(await archive(page)).song.tracks[0].clips[0]
  expect(trimmed).toMatchObject({ offset: 24000, speed: 1, length: 72000 })
  expect(trimmed).not.toHaveProperty('stretchSource')
  expect(errors).toEqual([])
})

test('linked mic pair keeps the recorded 13-sample delay in both new media files and in the current-only archive', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const mic = wave(48000, 2, 11, 1),
    delayed = wave(48000, 2, 15, 1)
  let seed = 2026,
    signal = 0
  const noise = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 0x80000000 - 1
  }
  for (let i = 0; i < 96000; i++) {
    signal = 0.47 * signal + 0.53 * noise()
    const x = Math.round(14336 * signal)
    mic.writeInt16LE(x, 44 + i * 2)
    const sample = i >= 13 ? mic.readInt16LE(44 + (i - 13) * 2) : 0
    delayed.writeInt16LE(Math.round(sample * 0.58 + noise() * 25), 44 + i * 2)
  }
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles(
    [mic, delayed].map((buffer, i) => ({
      buffer,
      mimeType: 'audio/wav',
      name: i ? 'Room.wav' : 'Close.wav',
    })),
  )
  await expect(page.locator('.clip')).toHaveCount(2)
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await button(page, 'Zoom out').click()
  await page.keyboard.press('Control+a')
  await drag(page, page.locator('.clip').first(), 'right', 0.25, 2)
  await expect(page.locator('.toast')).toContainText('linked timing')
  await button(page, 'Save portable project').click()
  const download = page.waitForEvent('download')
  await button(page, 'Download current revision only').click()
  const bytes = readFileSync(await (await download).path())
  const { project, blobs } = await unpack(new Blob([new Uint8Array(bytes)]))
  expect(blobs.size).toBe(4)
  const pcm: Float32Array[] = []
  for (const t of head(project).song.tracks) {
    const c = t.clips[0]
    if (c.kind !== 'audio' || !c.stretchSource) throw Error('Expected a printed clip')
    expect(blobs.has(c.stretchSource.assetId)).toBe(true)
    const output = info.outputPath(t.name + '.wav')
    writeFileSync(output, new Uint8Array(await blobs.get(c.assetId)!.arrayBuffer()))
    const data = decodeDownload(output, 1)
    expect(data.metadata.channels).toBe(1)
    expect(data.frames).toBe(120000)
    pcm.push(data.samples)
  }
  let best = 0,
    lag = 0
  for (let shift = -40; shift <= 40; shift++) {
    let lr = 0,
      ll = 0,
      rr = 0
    for (let i = 4800; i < 115200; i++) {
      const a = pcm[0][i],
        b = pcm[1][i + shift]
      lr += a * b
      ll += a * a
      rr += b * b
    }
    const r = lr / Math.sqrt(ll * rr)
    if (r > best) {
      best = r
      lag = shift
    }
  }
  console.log('Saved mic correlation', best, 'at lag', lag)
  expect(best).toBeGreaterThan(0.97)
  expect(lag).toBe(13)
  expect(errors).toEqual([])
})

test('Escape during the render and a locked member cannot create partial edits', async ({ page }) => {
  const errors = await start(page, 3)
  const before = await archive(page)
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  let blocked = false
  await page.route('**/stretch-groups-*.js', async (r) => {
    blocked = true
    await pending
    await r.continue()
  })
  await page.keyboard.press('Control+a')
  const clips = page.locator('.clip')
  const r = (await clips.first().boundingBox())!
  try {
    await page.keyboard.down('Control')
    await page.keyboard.down('Shift')
    await page.mouse.move(r.x + r.width - 3, r.y + r.height * 0.66)
    await page.mouse.down()
    await page.mouse.move(r.x + r.width * 1.25 - 3, r.y + r.height * 0.66, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await page.keyboard.up('Control')
    await expect.poll(() => blocked).toBe(true)
    await expect(page.locator('.busy')).toHaveCount(0)
    await expect(page.locator('.stretch-progress')).toContainText('Stretching')
    await page.keyboard.press('Escape')
  } finally {
    release()
  }
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(clips.first()).toHaveAccessibleName(/0 to 96000 frames/)
  const after = await archive(page)
  expect(after.head).toBe(before.head)
  expect(after.assets).toEqual(before.assets)
  await button(page, 'Track options · B').click()
  await page.getByRole('menuitem', { name: 'Lock track', exact: true }).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.down('Control')
  await page.keyboard.down('Shift')
  await page.mouse.move(r.x + r.width - 3, r.y + r.height * 0.66)
  await page.mouse.down()
  await page.mouse.move(r.x + r.width * 0.74, r.y + r.height * 0.66, { steps: 3 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await page.keyboard.up('Control')
  await expect(page.locator('.toast')).toContainText('Unlock or exclude B')
  await expect(clips.first()).toHaveAccessibleName(/0 to 96000 frames/)
  await expect(clips.nth(1)).toHaveAccessibleName(/0 to 48000 frames/)
  await expect(clips.last()).toHaveAccessibleName(/0 to 96000 frames/)
  expect(errors).toEqual([])
})

test('keyboard-only stretch accepts percentages, seconds and frames and offers lossless return to source duration', async ({
  page,
}, info) => {
  const errors = await start(page, 2)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Shift+e')
  const panel = page.getByRole('dialog', { name: 'Stretch selected clips' })
  const n = panel.getByRole('spinbutton', { name: 'New clip length' })
  await expect(n).toBeFocused()
  await n.fill('112.5')
  await expect(panel.locator('.stretch-summary')).toContainText('112.5%')
  await page.screenshot({ path: info.outputPath('stretch-dialog.png') })
  await n.press('Enter')
  await expect(panel).toHaveCount(0)
  await expect(page.locator('.busy')).toHaveCount(0)
  const clips = page.locator('.clip')
  await expect(clips.first()).toHaveAccessibleName(/0 to 108000 frames/)
  await expect(clips.last()).toHaveAccessibleName(/0 to 54000 frames/)
  await button(page, 'Stretch selected clips').click()
  await panel.getByLabel('Stretch units').selectOption('seconds')
  await expect(n).toHaveValue('2.25')
  await panel.getByLabel('Fixed clip edge').selectOption('start')
  await n.fill('6')
  await expect(panel.getByRole('alert')).toContainText('before the project')
  await expect(button(page, 'Apply stretch')).toBeDisabled()
  await n.fill('1.75')
  await button(page, 'Apply stretch').click()
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(clips.first()).toHaveAccessibleName(/24000 to 108000 frames/)
  await expect(clips.last()).toHaveAccessibleName(/12000 to 54000 frames/)
  await clips
    .last()
    .locator('.clip-title')
    .click({ modifiers: ['Control'] })
  await expect(page.locator('.clip.selected')).toHaveCount(1)
  await clips.first().focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Stretch selected clips' }).click()
  await panel.getByLabel('Stretch units').selectOption('frames')
  await n.fill('91321')
  await n.press('Enter')
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(clips.first()).toHaveAccessibleName(/24000 to 115321 frames/)
  await page.keyboard.press('Shift+e')
  await button(page, 'Original duration').click()
  await expect(n).toHaveValue('96000')
  await button(page, 'Apply stretch').click()
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(clips.first()).toHaveAccessibleName(/24000 to 120000 frames/)
  const pr = await archive(page)
  const root = pr.revisions.find((r) => r.label === 'Import audio')!.song.tracks[0].clips[0]
  expect(head(pr).song.tracks[0].clips[0]).toEqual({ ...root, start: 24000 })
  expect(errors).toEqual([])
})

test('plain edge drag trims selected clips by one common distance and a stretch scales unequal clips by one percentage', async ({
  page,
}) => {
  const errors = await start(page, 3)
  const all = page.locator('.clip')
  await all
    .nth(1)
    .locator('.clip-title')
    .click({ modifiers: ['Control'] })
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  const rect = (await all.first().boundingBox())!
  await page.mouse.move(rect.x + 3, rect.y + rect.height * 0.72)
  await page.mouse.down()
  await page.mouse.move(rect.x + 3 + rect.width * 0.25, rect.y + rect.height * 0.72, { steps: 5 })
  await page.mouse.up()
  await saved(page)
  await expect(all.first()).toHaveAccessibleName(/24000 to 96000 frames/)
  await expect(all.nth(1)).toHaveAccessibleName(/24000 to 48000 frames/)
  await expect(all.last()).toHaveAccessibleName(/0 to 96000 frames/)
  await drag(page, all.first(), 'right', 1 / 3, 2)
  await expect(all.first()).toHaveAccessibleName(/24000 to 120000 frames/)
  await expect(all.nth(1)).toHaveAccessibleName(/24000 to 56000 frames/)
  await expect(all.last()).toHaveAccessibleName(/0 to 96000 frames/)
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect(all.nth(1)).toHaveAccessibleName(/0 to 48000 frames/)
  expect(errors).toEqual([])
})

test('revisiting a duration recalls exact audio without another DSP pass, while a different source slice invalidates it', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    let runs = 0
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (Transferable[] | StructuredSerializeOptions)?]
    ) {
      const message = args[0] as { pcm?: unknown; options?: { quality?: string } }
      if (message?.pcm && message.options?.quality === 'studio')
        document.documentElement.dataset.stretchRuns = String(++runs)
      Reflect.apply(post, this, args)
    }
  })
  const errors = await start(page)
  const input = page.getByLabel('New clip length', { exact: true })
  const print = async (n: number) => {
    await button(page, 'Stretch selected clips').click()
    await page.getByLabel('Stretch units', { exact: true }).selectOption('frames')
    await input.fill(String(n))
    await button(page, 'Apply stretch').click()
    await saved(page)
    await expect(page.locator('.clip')).toHaveAccessibleName(new RegExp(' to ' + n + ' frames'))
  }
  const root = page.locator('html')
  await print(120000)
  await expect(root).toHaveAttribute('data-stretch-runs', '1')
  await print(97531)
  await expect(root).toHaveAttribute('data-stretch-runs', '2')
  await print(120000)
  await expect(page.locator('.toast')).toContainText('reused previous audio')
  await expect(root).toHaveAttribute('data-stretch-runs', '2')
  const firstThree = await archive(page)
  const renderAssets = firstThree.revisions
    .filter((v) => v.label === 'Stretch clip')
    .map((v) => v.song.tracks[0].clips[0])
    .map((c) => (c.kind === 'audio' ? c.assetId : ''))
  expect(renderAssets).toHaveLength(3)
  expect(renderAssets[0]).toBe(renderAssets[2])
  expect(renderAssets[1]).not.toBe(renderAssets[0])
  await button(page, 'Clip editor').click()
  const length = page.getByLabel('Clip length', { exact: true })
  await length.fill('90000')
  await length.press('Enter')
  await saved(page)
  await print(120000)
  await expect(root).toHaveAttribute('data-stretch-runs', '3')
  const last = head(await archive(page)).song.tracks[0].clips[0]
  expect(last.kind === 'audio' && last.assetId).not.toBe(renderAssets[0])
  expect(errors).toEqual([])
})
