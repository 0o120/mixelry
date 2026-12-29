import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { decodeDownload, wave } from './signals'
import { watch } from './support'
import { pack, unpack } from '../../src/storage/archive'
import { audioClip, newProject, newTrack, songTemplate, head } from '../../src/domain'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })

async function setup(page: Page, numbered = false) {
  const errors = watch(page)
  const data = wave(48000, 2, 197),
    id = createHash('sha256').update(data).digest('hex')
  const asset = {
    id,
    name: 'Paired.wav',
    frames: 96000,
    rate: 48000,
    channels: 2,
    codec: 'WAV',
    size: data.length,
    bits: 16,
  }
  const s = songTemplate('Hidden takes')
  const t = newTrack('audio', 'Take track')
  const active = {
    ...audioClip(asset, 24000),
    name: 'Active take',
    length: 48000,
    take: { group: 'group1', index: numbered ? 1 : 0, rating: 2 },
  }
  const other = {
    ...audioClip(asset, 24000),
    name: 'Other take',
    length: 48000,
    offset: 48000,
    muted: true,
    take: { group: 'group1', index: numbered ? 2 : 1, rating: 4 },
  }
  t.clips = [active, other]
  const muted = newTrack('audio', 'Muted track')
  muted.clips = [{ ...audioClip(asset, 24000), name: 'Visible muted clip', muted: true, length: 48000 }]
  s.tracks = [t, muted]
  const project = { ...newProject(s), assets: { [id]: asset } }
  const file = await pack(project, new Map([[id, new Blob([new Uint8Array(data)])]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Pair.mixelry',
    buffer: Buffer.from(await file.arrayBuffer()),
    mimeType: 'application/x-mixelry',
  })
  const clips = page.locator('.clip')
  await expect(clips).toHaveCount(2)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await button(page, 'Fit song').click()
  await button(page, 'Zoom out').click()
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  return { errors, clips, other, active, data }
}

async function cutPosition(page: Page) {
  await page.locator('.position').click()
  const field = page.getByLabel('Playhead frame', { exact: true })
  await field.fill('48000')
  await field.press('Enter')
  await button(page, 'Close').click()
}
async function fullCopy(page: Page) {
  await button(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  return (await unpack(new Blob([new Uint8Array(readFileSync(await (await event).path()))]))).project
}

test('row selection and Ctrl+A leave hidden alternate takes alone while ordinary muted clips remain editable', async ({
  page,
}) => {
  const { errors, clips, other } = await setup(page)
  const a = (await clips.first().boundingBox())!,
    b = (await clips.last().boundingBox())!
  await page.mouse.move(a.x - 24, a.y + a.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width + 20, b.y + b.height * 0.7, { steps: 5 })
  await page.mouse.up()
  await expect(page.locator('.statusbar .hint')).toContainText('2 selected tracks')
  await expect(page.locator('.lane-selection')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+a')
  await expect(page.locator('.statusbar .hint')).toContainText('2 selected')
  await page.keyboard.down('Control')
  await page.keyboard.down('Shift')
  await page.mouse.move(a.x + a.width - 3, a.y + a.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(a.x + a.width * 1.5 - 3, a.y + a.height * 0.5, { steps: 5 })
  await expect(page.locator('.stretch-hint')).toContainText('2 clips')
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await page.keyboard.up('Control')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await button(page, 'Save portable project').click()
  const wait = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const { project: out } = await unpack(new Blob([new Uint8Array(readFileSync(await (await wait).path()))]))
  const [first, second] = head(out).song.tracks
  expect(first.clips[0].length).toBe(72000)
  expect(second.clips[0].length).toBe(72000)
  expect(first.clips[1]).toEqual(other)
  expect(errors).toEqual([])
})

test('a split with no selection preserves both numbered takes, their ratings and the edited comp', async ({
  page,
}) => {
  const { errors, clips, active, other } = await setup(page, true)
  await clips.first().locator('.clip-title').click()
  await page.keyboard.press('x')
  await expect(page.locator('.toast')).toContainText('Overlap two clips')
  await page.keyboard.press('Escape')
  await cutPosition(page)
  await expect(page.locator('.clip.selected')).toHaveCount(0)
  await page.keyboard.press('s')
  await expect(clips).toHaveCount(4)
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await clips.nth(1).dblclick()
  await expect(page.locator('.take-row')).toHaveCount(2)
  const comp = button(page, 'Choose edited comp')
  await expect(comp).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Choose take 2').click()
  await expect(clips).toHaveCount(3)
  await expect(clips.first()).toHaveAccessibleName(/Other take .*24000 to 72000 frames/)
  await button(page, 'Choose take 1').click()
  await expect(clips.first()).toHaveAccessibleName(/Active take .*24000 to 72000 frames/)
  await comp.click()
  await expect(clips).toHaveCount(4)
  await expect(clips.nth(1)).toHaveAccessibleName(/Active take .*48000 to 72000 frames/)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(clips).toHaveCount(4)
  const project = await fullCopy(page)
  const [track, muted] = head(project).song.tracks
  const hidden = track.clips.filter((c) => c.muted)
  expect(hidden).toHaveLength(2)
  expect(hidden[0]).toEqual({ ...active, id: hidden[0].id, muted: true })
  expect(hidden[1]).toEqual(other)
  expect(
    track.clips
      .filter((c) => !c.muted)
      .map((c) => (c.kind === 'audio' ? [c.start, c.length, c.offset, c.take?.index] : [])),
  ).toEqual([
    [24000, 24000, 0, 0],
    [48000, 24000, 24000, 0],
  ])
  expect(muted.clips.map((c) => [c.length, c.muted])).toEqual([
    [24000, true],
    [24000, true],
  ])
  expect(errors).toEqual([])
})

test('a split during a stretch still leaves a single whole take per pass after the print', async ({
  page,
}) => {
  const { errors, clips, other } = await setup(page, true)
  let release!: () => void,
    blocked = false
  const hold = new Promise<void>((r) => {
    release = r
  })
  await page.route('**/stretch-groups-*.js', async (r) => {
    blocked = true
    await hold
    await r.continue()
  })
  try {
    const a = (await clips.first().boundingBox())!
    const x = a.x + a.width - 3,
      y = a.y + a.height / 2
    await page.keyboard.down('Control')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + a.width / 2, y, { steps: 5 })
    await page.mouse.up()
    await page.keyboard.up('Control')
    await expect.poll(() => blocked).toBe(true)
    await expect(clips.first()).toHaveAccessibleName(/24000 to 96000 frames/)
    await cutPosition(page)
    await page.keyboard.press('s')
    await expect(page.locator('.stretch-progress')).toContainText('2 edits')
    await expect(clips).toHaveCount(3)
    await expect(clips.nth(1)).toHaveAccessibleName(/48000 to 96000 frames/)
  } finally {
    release()
  }
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  const project = await fullCopy(page)
  const [t, m] = head(project).song.tracks
  expect(project.revisions.at(-1)?.label).toBe('Split clips')
  const original = t.clips.filter((c) => c.muted)
  expect(original).toHaveLength(2)
  expect(original[1]).toEqual(other)
  expect(original[0].length).toBe(72000)
  expect(
    t.clips.filter((c) => !c.muted).map((c) => (c.kind === 'audio' ? [c.length, c.assetId] : [])),
  ).toEqual([
    [24000, original[0].kind === 'audio' && original[0].assetId],
    [48000, original[0].kind === 'audio' && original[0].assetId],
  ])
  expect(m.clips).toHaveLength(1)
  await page.keyboard.press('Control+z')
  await expect(clips.first()).toHaveAccessibleName(/24000 to 96000 frames/)
  await page.keyboard.press('Control+z')
  await expect(clips.first()).toHaveAccessibleName(/24000 to 72000 frames/)
  expect(errors).toEqual([])
})

test('the first take, second take and reselected comp print the intended stereo samples across a split', async ({
  page,
}, info) => {
  const { errors, clips, data } = await setup(page, true)
  await clips.first().click()
  await cutPosition(page)
  await page.keyboard.press('s')
  await expect(clips).toHaveCount(3)
  await clips.first().dblclick()
  const comp = button(page, 'Choose edited comp')
  await expect(comp).toHaveAttribute('aria-pressed', 'true')

  async function check(mode: 'split' | 'second' | 'comp' | 'nested') {
    await button(page, 'Export').click()
    await page.getByRole('combobox', { name: 'Bit depth', exact: true }).selectOption('32')
    const event = page.waitForEvent('download')
    await button(page, 'Render mix').click()
    const path = info.outputPath(mode + '.wav')
    await (await event).saveAs(path)
    await button(page, 'Done').click()
    const { samples, frames } = decodeDownload(path)
    expect(frames).toBe(72000)
    let max = 0,
      worst = 0
    for (let n = 0; n < frames; n++) {
      const angle =
        mode === 'split'
          ? 0
          : mode === 'second'
            ? Math.PI / 2
            : (Math.PI / 2) * Math.max(0, Math.min(1, (n - 36000) / 240, (60000 - n) / 240))
      for (let ch = 0; ch < 2; ch++) {
        const source = (offset: number) =>
          n < 24000 ? 0 : data.readInt16LE(44 + 4 * (n - 24000 + offset) + 2 * ch) / 32768
        let target = source(0) * Math.cos(angle) + source(48000) * Math.sin(angle)
        if (mode === 'nested' && n >= 36120 && n < 59880) {
          // The 120 remaining frames in each earlier fade limit the next
          // transition. The mix exactly at either cut is an equal blend.
          const mix = (source(0) + source(48000)) * Math.SQRT1_2
          const next = (Math.PI / 2) * Math.min(1, (n - 36120) / 120, (59880 - n) / 120)
          target = mix * Math.cos(next) + source(0) * Math.sin(next)
        }
        const err = Math.abs(samples[2 * n + ch] - target)
        if (err > max || !Number.isFinite(err)) {
          max = err
          worst = n
        }
      }
    }
    console.log('Restored pass PCM', mode, frames, max, worst)
    expect(max).toBeLessThan(mode === 'comp' || mode === 'nested' ? 1e-7 : 1e-12)
  }
  async function replaceRange(take: number, start: number, end: number) {
    await page.locator('.position').click()
    for (const [label, value] of [
      ['Selection start', String(start)],
      ['Selection end', String(end)],
    ]) {
      const field = page.getByRole('spinbutton', { name: label, exact: true })
      await field.fill(value)
      await field.press('Enter')
    }
    await button(page, 'Close').click()
    await button(page, 'Comp from take ' + take).click()
  }
  await check('split')
  await replaceRange(2, 36000, 60000)
  await expect(clips).toHaveCount(4)
  await button(page, 'Choose take 2').click()
  await expect(clips).toHaveCount(2)
  await check('second')
  await comp.click()
  await expect(clips).toHaveCount(4)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(clips).toHaveCount(4)
  await check('comp')
  await clips.first().dblclick()
  await expect(comp).toHaveAttribute('aria-pressed', 'true')
  await replaceRange(1, 36120, 59880)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await check('nested')
  await page.keyboard.press('Control+z')
  await expect(clips).toHaveCount(4)
  await check('comp')
  expect(errors).toEqual([])
})
