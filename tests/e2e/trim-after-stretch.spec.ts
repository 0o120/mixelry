import { expect, test, type Page } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { unpack } from '../../src/storage/archive'
import { watch } from './support'
import { decodeDownload, wave } from './signals'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const clip = (p: Page) => p.locator('.clip')
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
async function position(p: Page, frame: number) {
  await p.locator('.position').click()
  const field = p.getByLabel('Playhead frame', { exact: true })
  await field.fill(String(frame))
  await field.press('Enter')
  await button(p, 'Close').click()
}
async function setup(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  const buffer = wave(48000, 4, 440, 1)
  for (let i = 0; i < 192000; i++) {
    const hz = i < 48000 ? 330 : i < 144000 ? 440 : 660
    buffer.writeInt16LE(Math.round(7500 * Math.sin((Math.PI * 2 * hz * i) / 48000)), 44 + 2 * i)
  }
  await p
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Handle calibration.wav', mimeType: 'audio/wav', buffer })
  await expect(clip(p)).toHaveCount(1)
  await p.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await button(p, 'Zoom out').click()
  await position(p, 48000)
  await p.keyboard.press('s')
  await position(p, 144000)
  await p.keyboard.press('s')
  await expect(clip(p)).toHaveCount(3)
  await clip(p).last().locator('.clip-title').click()
  await p.keyboard.press('Delete')
  await clip(p).first().locator('.clip-title').click()
  await p.keyboard.press('Delete')
  await expect(clip(p)).toHaveAccessibleName(/48000 to 144000 frames/)
  await saved(p)
  return errors
}
async function edge(p: Page, left: boolean, fraction: number, stretch = false) {
  const b = (await clip(p).boundingBox())!
  const x = left ? b.x + 3 : b.x + b.width - 3,
    y = b.y + b.height * 0.66
  if (stretch) await p.keyboard.down('Control')
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + b.width * fraction, y, { steps: 6 })
  await p.mouse.up()
  if (stretch) await p.keyboard.up('Control')
  await expect(p.locator('.busy')).toHaveCount(0)
}
test('split, stretch and recover both hidden ends during an unfinished render, then Undo each edit and verify the unhidden samples', async ({
  page,
}, info) => {
  const errors = await setup(page)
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
    await edge(page, false, 0.25, true)
    await expect.poll(() => blocked).toBe(true)
    await expect(clip(page)).toHaveAccessibleName(/48000 to 168000 frames/)
    await edge(page, true, -0.2)
    await expect(clip(page)).toHaveAccessibleName(/24000 to 168000 frames/)
    await edge(page, false, 0.17)
    await expect(clip(page)).toHaveAccessibleName(/24000 to 192000 frames/)
    await expect(page.locator('.stretch-progress')).toContainText('3 edits')
    await page.keyboard.press('Control+z')
    await expect(clip(page)).toHaveAccessibleName(/24000 to 168000 frames/)
    await edge(page, false, 0.17)
    await expect(clip(page)).toHaveAccessibleName(/24000 to 192000 frames/)
    await expect(page.locator('.save-status')).toHaveText('Finishing stretch…')
    await button(page, 'Save portable project').click()
    await expect(button(page, 'Download full history')).toHaveCount(0)
  } finally {
    release()
  }
  const event = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const { project, blobs } = await unpack(
    new Blob([new Uint8Array(readFileSync(await (await event).path()))]),
  )
  const c = head(project).song.tracks[0].clips[0]
  if (c.kind !== 'audio' || !c.stretchSource) throw Error('Missing source window')
  expect(c).toMatchObject({
    start: 24000,
    length: 168000,
    stretchSource: { offset: 28800, length: 134400, renderedLength: 168000 },
  })
  const file = info.outputPath('handles.wav')
  writeFileSync(file, new Uint8Array(await blobs.get(c.assetId)!.arrayBuffer()))
  const { samples } = decodeDownload(file, 1)
  function hzAt(frame: number) {
    const crossings = []
    for (let i = frame; i < frame + 12000; i++)
      if (samples[i] < 0 && samples[i + 1] >= 0)
        crossings.push(i - samples[i] / (samples[i + 1] - samples[i]))
    return (48000 * (crossings.length - 1)) / (crossings.at(-1)! - crossings[0])
  }
  const observed = [hzAt(5000), hzAt(60000), hzAt(150000)]
  console.log('Revealed left, middle, right', observed)
  for (const [i, hz] of [330, 440, 660].entries()) expect(Math.abs(observed[i] - hz)).toBeLessThan(0.5)
  await button(page, 'Undo').click()
  await expect(clip(page)).toHaveAccessibleName(/24000 to 168000 frames/)
  await button(page, 'Undo').click()
  await expect(clip(page)).toHaveAccessibleName(/48000 to 168000 frames/)
  await button(page, 'Undo').click()
  await expect(clip(page)).toHaveAccessibleName(/48000 to 144000 frames/)
  await page.keyboard.press('Control+y')
  await saved(page)
  await page.reload()
  await expect(clip(page)).toHaveAccessibleName(/48000 to 168000 frames/)
  await edge(page, true, -0.2)
  await saved(page)
  await edge(page, false, 0.17)
  await saved(page)
  await expect(clip(page)).toHaveAccessibleName(/24000 to 192000 frames/)
  await edge(page, true, 0.1429)
  await edge(page, false, -0.17)
  await saved(page)
  await expect(clip(page)).toHaveAccessibleName(/48000 to 168000 frames/)
  await button(page, 'Clip editor').click()
  const length = page.getByLabel('Clip length', { exact: true })
  await length.fill('156000')
  await length.press('Enter')
  await expect(clip(page)).toHaveAccessibleName(/48000 to 204000 frames/)
  await saved(page)
  expect(errors).toEqual([])
})

test('monitor, move, split, nudge and Alt-copy all work while one HQ stretch is pending and replay in order', async ({
  page,
  browserName,
}) => {
  const errors = await setup(page)
  let open!: () => void,
    blocked = false
  const waiting = new Promise<void>((r) => {
    open = r
  })
  await page.route('**/stretch-groups-*.js', async (r) => {
    blocked = true
    await waiting
    await r.continue()
  })
  const list = clip(page)
  const move = async (index: number, amount: number, copy = false) => {
    const b = (await list.nth(index).boundingBox())!
    const x = b.x + b.width * 0.32,
      y = b.y + 9
    if (copy) await page.keyboard.down('Alt')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + b.width * amount, y, { steps: 4 })
    await page.mouse.up()
    if (copy) await page.keyboard.up('Alt')
  }
  try {
    await edge(page, false, 0.25, true)
    await expect.poll(() => blocked).toBe(true)
    await expect(list).toHaveAccessibleName(/48000 to 168000 frames/)
    await move(0, 0.2)
    await expect(list).toHaveAccessibleName(/72000 to 192000 frames/)
    await position(page, 120000)
    await page.keyboard.press('s')
    await expect(list).toHaveCount(2)
    await expect(list.last()).toHaveAccessibleName(/120000 to 192000 frames/)
    await page.keyboard.press('ArrowRight')
    await expect(list.last()).toHaveAccessibleName(/120001 to 192001 frames/)
    await move(1, 0.32, true)
    await expect(list).toHaveCount(3)
    await expect(list.last()).toHaveAccessibleName(/144000 to 216000 frames/)
    await expect(page.locator('.stretch-progress')).toContainText('5 edits')
    await expect(page.locator('.busy')).toHaveCount(0)
    if (browserName !== 'webkit') {
      await page.keyboard.press('Space')
      await expect(page.locator('#transport-state')).toHaveText('Playing')
      await expect
        .poll(() =>
          page
            .locator('.master-meter .meter')
            .evaluate((e) => Number((e as HTMLElement).style.getPropertyValue('--a'))),
        )
        .toBeGreaterThan(0.05)
      await page.keyboard.press('Space')
      await expect(page.locator('#transport-state')).toHaveText('Paused')
    }
  } finally {
    open()
  }
  await saved(page)
  await expect(list).toHaveCount(3)
  await expect(list.first()).toHaveAccessibleName(/72000 to 120000 frames/)
  await expect(list.nth(1)).toHaveAccessibleName(/120001 to 192001 frames/)
  await expect(list.last()).toHaveAccessibleName(/144000 to 216000 frames/)
  await button(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const { project } = await unpack(new Blob([new Uint8Array(readFileSync(await (await event).path()))]))
  const c = head(project).song.tracks[0].clips
  expect(new Set(c.map((o) => o.id)).size).toBe(3)
  expect(
    c.every(
      (o) =>
        o.kind === 'audio' &&
        o.speed === 1 &&
        o.assetId === o.stretchSource?.rendered &&
        o.assetId !== o.stretchSource?.assetId,
    ),
  ).toBe(true)
  expect(new Set(c.map((o) => o.kind === 'audio' && o.assetId)).size).toBe(1)
  expect(project.revisions.slice(-5).map((r) => r.label)).toEqual([
    'Stretch clip',
    'Move clips',
    'Split clips',
    'Nudge clips',
    'Copy clips',
  ])
  await button(page, 'Undo').click()
  await expect(list).toHaveCount(2)
  await button(page, 'Undo').click()
  await expect(list.last()).toHaveAccessibleName(/120000 to 192000 frames/)
  await button(page, 'Undo').click()
  await expect(list).toHaveAccessibleName(/72000 to 192000 frames/)
  await button(page, 'Undo').click()
  await expect(list).toHaveAccessibleName(/48000 to 168000 frames/)
  await button(page, 'Undo').click()
  await expect(list).toHaveAccessibleName(/48000 to 144000 frames/)
  expect(errors).toEqual([])
})

test('incremental extensions preserve all previously stretched samples including reversed 44.1 kHz source positions', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const rates = [44100, 48000, 96000]
  const files = rates.map((rate, i) => ({
    name: 'Source ' + i + '.wav',
    mimeType: 'audio/wav',
    buffer: wave(rate, 4, 400 + i),
  }))
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles(files)
  const all = clip(page)
  await expect(all).toHaveCount(3)
  await saved(page)
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('0')
  await button(page, 'Zoom out').click()
  await page.keyboard.press('Control+a')
  await position(page, 48000)
  await page.keyboard.press('s')
  await position(page, 144000)
  await page.keyboard.press('s')
  await expect(all).toHaveCount(9)
  await page.keyboard.press('Delete')
  await expect(all).toHaveCount(6)
  await all.nth(0).locator('.clip-title').click()
  await all
    .nth(2)
    .locator('.clip-title')
    .click({ modifiers: ['Control'] })
  await all
    .nth(4)
    .locator('.clip-title')
    .click({ modifiers: ['Control'] })
  await page.keyboard.press('Delete')
  await expect(all).toHaveCount(3)
  await all.first().click()
  await button(page, 'Clip editor').click()
  await button(page, 'Reverse').click()
  await button(page, 'Collapse lower panel').click()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Shift+e')
  const units = page.getByLabel('Stretch units', { exact: true })
  await units.selectOption('frames')
  await page.getByLabel('New clip length', { exact: true }).fill('120011')
  await button(page, 'Apply stretch').click()
  await saved(page)
  for (let i = 0; i < 3; i++) await expect(all.nth(i)).toHaveAccessibleName(/48000 to 168011 frames/)
  const pull = async (left: boolean, dx: number) => {
    const b = (await all.nth(0).boundingBox())!
    const x = left ? b.x + 2 : b.x + b.width - 3,
      y = b.y + b.height * 0.66
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y, { steps: 5 })
    await page.mouse.up()
    await saved(page)
  }
  await pull(true, -51)
  await pull(false, 47)
  await button(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const { project, blobs } = await unpack(
    new Blob([new Uint8Array(readFileSync(await (await event).path()))]),
  )
  const print = project.revisions.find((r) => r.label === 'Stretch selected clips')!.song,
    now = head(project).song
  for (const [i, rate] of rates.entries()) {
    const initial = print.tracks[i].clips[0],
      last = now.tracks[i].clips[0]
    if (initial.kind !== 'audio' || last.kind !== 'audio' || !last.stretchSource)
      throw Error('A stretched source is missing.')
    expect(!!initial.reverse).toBe(i === 0)
    expect(last.start).toBeLessThan(initial.start)
    expect(last.start + last.length).toBeGreaterThan(initial.start + initial.length)
    expect(project.assets[last.assetId].rate).toBe(rate)
    const read = async (id: string) => {
      const file = info.outputPath(id + '.wav')
      writeFileSync(file, new Uint8Array(await blobs.get(id)!.arrayBuffer()))
      return decodeDownload(file).samples
    }
    const a = await read(initial.assetId),
      b = await read(last.assetId)
    const delta = initial.reverse
      ? last.start + last.length - initial.start - initial.length
      : initial.start - last.start
    const phase = last.offset + (delta * rate) / 48000 - initial.offset
    expect(phase).toBeCloseTo(Math.round(phase), 6)
    expect(a.every((v, j) => v === b[j + Math.round(phase) * 2])).toBe(true)
    expect(last.stretchSource.assetId).toBe(initial.stretchSource!.assetId)
    console.log('Exact retained interval', rate, a.length / 2, phase, last.offset)
  }
  await page.reload()
  await expect(all).toHaveCount(3)
  await saved(page)
  expect(errors).toEqual([])
})

test('a tool stays requested through a pending stretch and the last choice wins', async ({ page }) => {
  const errors = await setup(page)
  let release!: () => void,
    blocked = false
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/stretch-groups-*.js', async (route) => {
    blocked = true
    await hold
    await route.continue()
  })
  try {
    await edge(page, false, 0.25, true)
    await expect.poll(() => blocked).toBe(true)
    await button(page, 'Studio tools').click()
    const search = page.getByLabel('Find a tool', { exact: true })
    await search.fill('Batch export')
    await search.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Studio tools' })).toBeVisible()
    await search.fill('Separate source')
    await search.press('Enter')
  } finally {
    release()
  }
  await expect(page.getByRole('dialog', { name: 'Separate source' })).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Batch export' })).toHaveCount(0)
  await button(page, 'Close').click()
  await saved(page)
  await expect(clip(page)).toHaveAccessibleName(/48000 to 168000 frames/)
  expect(errors).toEqual([])
})

test('closing a tools request before the background print completes cancels the pending navigation', async ({
  page,
}) => {
  const errors = await setup(page)
  let release!: () => void,
    blocked = false
  const hold = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/stretch-groups-*.js', async (route) => {
    blocked = true
    await hold
    await route.continue()
  })
  try {
    await edge(page, false, 0.25, true)
    await expect.poll(() => blocked).toBe(true)
    await button(page, 'Studio tools').click()
    const search = page.getByLabel('Find a tool', { exact: true })
    await search.fill('Batch export')
    await search.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Studio tools' })).toBeVisible()
    await button(page, 'Close').click()
  } finally {
    release()
  }
  await saved(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(clip(page)).toHaveAccessibleName(/48000 to 168000 frames/)
  expect(errors).toEqual([])
})
