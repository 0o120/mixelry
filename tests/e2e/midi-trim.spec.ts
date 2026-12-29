import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head, midiClip, newProject, newTrack, songTemplate } from '../../src/domain'
import { pack, unpack } from '../../src/storage/archive'
import { readMidi } from '../../src/smf'
import { watch } from './support'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
async function portable(p: Page) {
  await saved(p)
  await button(p, 'Save portable project').click()
  const file = p.waitForEvent('download')
  await button(p, 'Download current revision only').click()
  const buffer = readFileSync(await (await file).path())
  const { project } = await unpack(new Blob([new Uint8Array(buffer)]))
  const c = head(project).song.tracks[0].clips[0]
  if (c.kind !== 'midi') throw Error('Missing instrument part')
  return { buffer, c }
}
async function initial(p: Page) {
  const errors = watch(p)
  const s = songTemplate('Window test')
  const t = newTrack('instrument', 'Velocity check')
  const c = midiClip(s, 48000, 'Time check', 2)
  c.notes = [
    { id: 'a', tick: 460.25, duration: 220, pitch: 61, velocity: 81, channel: 2 },
    { id: 'b', tick: 3480, duration: 780, pitch: 62, velocity: 80, channel: 2, releaseVelocity: 11 },
    { id: 'c', tick: 4320, duration: 260, pitch: 63, velocity: 67, channel: 3 },
    { id: 'd', tick: 7370, duration: 200, pitch: 64, velocity: 79, channel: 3 },
  ]
  c.controllers = [
    { tick: 120, channel: 2, cc: 7, value: 90 },
    { tick: 4480, channel: 3, cc: 11, value: 76 },
  ]
  c.variations = [
    { name: 'Alternate', notes: [{ ...c.notes[2], id: 'v1' }], controllers: [{ ...c.controllers[1] }] },
  ]
  t.clips = [c]
  s.tracks = [t]
  const buffer = Buffer.from(await (await pack(newProject(s), new Map(), true)).arrayBuffer())
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Window.mixelry', mimeType: 'application/x-mixelry', buffer })
  const clips = p.locator('.clip')
  await expect(clips).toHaveCount(1)
  await saved(p)
  await p.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await button(p, 'Fit song').click()
  await button(p, 'Zoom out').click()
  await clips.first().locator('.clip-title').click()
  await p.locator('.position').click()
  const field = p.getByLabel('Playhead frame', { exact: true })
  await field.fill('144000')
  await field.press('Enter')
  await button(p, 'Close').click()
  await p.keyboard.press('s')
  await expect(clips).toHaveCount(2)
  return { errors, clips }
}
async function edge(p: Page, side: 'left' | 'right', fraction: number, ctrl = false) {
  const r = (await p.locator('.clip').first().boundingBox())!
  const x = side === 'left' ? r.x + 3 : r.x + r.width - 3,
    y = r.y + r.height * 0.57
  if (ctrl) await p.keyboard.down('Control')
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + r.width * fraction, y, { steps: 5 })
  await p.mouse.up()
  if (ctrl) await p.keyboard.up('Control')
  await saved(p)
}

test('MIDI split, stretch, current-only transfer and extension recover hidden note events, controller and variations before repeating', async ({
  page,
  context,
}) => {
  const { errors, clips } = await initial(page)
  await page.keyboard.press('Delete')
  await expect(clips).toHaveAccessibleName(/48000 to 144000 frames/)
  await edge(page, 'right', 0.25, true)
  await expect(clips).toHaveAccessibleName(/48000 to 168000 frames/)
  const trimmed = await portable(page)
  expect(trimmed.c.notes.map((n) => n.id)).toEqual(['a', 'b'])
  expect(trimmed.c.notes[1].duration).toBeCloseTo(450, 5)
  expect(trimmed.c.variations![0].notes).toHaveLength(0)
  await button(page, 'Piano roll').click()
  const midi = page.waitForEvent('download')
  await button(page, 'Export MIDI').click()
  const visible = readMidi(readFileSync(await (await midi).path()))
  const pitches = visible.tracks.flatMap((t) =>
    t.clips.flatMap((k) => (k.kind === 'midi' ? k.notes.map((n) => n.pitch) : [])),
  )
  expect(pitches.sort()).toEqual([61, 62])
  const other = await context.newPage()
  const more = watch(other)
  try {
    const url = new URL(page.url())
    url.port = String(Number(url.port) + 1)
    await other.goto(url.href)
    await expect(other.locator('.busy')).toHaveCount(0)
    await other
      .getByLabel('Choose audio or project files', { exact: true })
      .setInputFiles({ name: 'Piece.mixelry', mimeType: 'application/x-mixelry', buffer: trimmed.buffer })
    await expect(other.locator('.clip')).toHaveCount(1)
    await saved(other)
    await other.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
    await button(other, 'Fit song').click()
    await button(other, 'Zoom out').click()
    await edge(other, 'right', 0.6)
    await expect(other.locator('.clip')).toHaveAccessibleName(/48000 to 240000 frames/)
    const { c } = await portable(other)
    expect(c.notes.map((n) => n.id)).toEqual(['a', 'b', 'c'])
    expect(c.notes[1]).toMatchObject({ tick: 4350, duration: 975, releaseVelocity: 11 })
    expect(c.notes[2]).toMatchObject({ tick: 5400, duration: 325, velocity: 67 })
    expect(c.controllers[1]).toMatchObject({ tick: 5600, cc: 11, value: 76 })
    expect(c.variations![0].notes[0]).toMatchObject({ tick: 5400, pitch: 63 })
    await button(other, 'Undo').click()
    await expect(other.locator('.clip')).toHaveAccessibleName(/48000 to 168000 frames/)
    await edge(other, 'right', 1.2)
    await expect(other.locator('.clip')).toHaveCount(2)
    await expect(other.locator('.clip').first()).toHaveAccessibleName(/48000 to 288000 frames/)
    await expect(other.locator('.clip').last()).toHaveAccessibleName(/288000 to 312000 frames/)
    expect(more).toEqual([])
  } finally {
    await other.close()
  }
  expect(errors).toEqual([])
})

test('a left stretch followed by an outward trim restores the earlier notes beside their fixed end', async ({
  page,
}) => {
  const { errors, clips } = await initial(page)
  await clips.first().locator('.clip-title').click()
  await page.keyboard.press('Delete')
  await expect(clips).toHaveAccessibleName(/144000 to 240000 frames/)
  await edge(page, 'left', 0.25, true)
  await expect(clips).toHaveAccessibleName(/168000 to 240000 frames/)
  await edge(page, 'left', -1)
  await expect(clips).toHaveAccessibleName(/96000 to 240000 frames/)
  const { c } = await portable(page)
  expect(c.notes.map((n) => n.id)).toEqual(['a', 'b', 'c', 'd'])
  expect(c.notes[0].tick).toBeCloseTo(345.1875, 6)
  expect(c.notes[1]).toMatchObject({ tick: 2610, duration: 585, pitch: 62 })
  expect(c.controllers[0]).toMatchObject({ tick: 90, cc: 7 })
  expect(errors).toEqual([])
})
