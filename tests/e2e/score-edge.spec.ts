import { expect, test, type Page, type Locator } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head, midiClip, newProject, newTrack, songTemplate } from '../../src/domain'
import { TempoMap } from '../../src/engine/time'
import type { MidiClip } from '../../src/model'
import { packProject, unpackProject } from '../../src/storage'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const number = (p: Page, name: string) => p.getByRole('spinbutton', { name, exact: true })
const tick = (p: Page) => number(p, 'Score note tick')
const length = (p: Page) => number(p, 'Score note length')
const pitch = (p: Page) => number(p, 'Score pitch')
const hit = (p: Page, label: string) => button(p, label).first().locator('.score-hit')
const status = (p: Page) => p.locator('.score-details [role=status]')
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')

async function open(page: Page) {
  const errors = watch(page)
  const song = songTemplate('Score ramp timing')
  song.tempo = [
    { tick: 0, bpm: 93, ramp: true, endBpm: 182 },
    { tick: 9900, bpm: 109 },
  ]
  const track = newTrack('instrument', 'Events')
  const clip = midiClip(song, 0, 'Generated timing probes', 2)
  clip.notes = [
    {
      id: 'start',
      pitch: 60,
      velocity: 73,
      channel: 3,
      tick: 791.125,
      duration: 923.875,
      releaseVelocity: 33,
    },
    {
      id: 'hold',
      pitch: 69,
      velocity: 90,
      channel: 1,
      tick: 2903.75,
      duration: 3271.5,
      releaseVelocity: 89,
      probability: 0.77,
    },
    {
      id: 'end',
      pitch: 60,
      velocity: 57,
      channel: 3,
      tick: 6518.375,
      duration: 409.875,
      releaseVelocity: 71,
    },
  ]
  clip.controllers = [{ tick: 3918.75, cc: 64, value: 113, channel: 1 }]
  track.clips = [clip]
  song.tracks = [track]
  const file = await packProject(newProject(song), new Map(), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Score ramp.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await file.arrayBuffer()),
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await button(page, 'Fit song').click()
  await button(page, 'Zoom out').click()
  await page.locator('.clip').click({ position: { x: 25, y: 20 } })
  await button(page, 'Score').click()
  await expect(page.getByRole('region', { name: 'Editable score' })).toBeVisible()
  await button(page, 'Preview score notes').click()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  return { clip, map: new TempoMap(song.tempo), errors }
}

async function archive(p: Page) {
  await saved(p)
  await button(p, 'Save portable project').click()
  const download = p.waitForEvent('download')
  await button(p, 'Download full history').click()
  const bytes = readFileSync(await (await download).path())
  const { project } = await unpackProject(new Blob([new Uint8Array(bytes)]))
  return {
    clip: head(project).song.tracks[0].clips[0] as MidiClip,
    labels: project.revisions.map((r) => r.label),
  }
}

async function shiftDrag(p: Page, head: Locator, dx: number, dy: number, cancel = false) {
  const box = (await head.boundingBox())!
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await p.keyboard.down('Shift')
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + dx, y + dy, { steps: 6 })
  if (cancel) await p.keyboard.press('Escape')
  await p.mouse.up()
  await p.keyboard.up('Shift')
}

test('active score follows Ctrl-edge preview, cancel, commit and undo through a tempo ramp without retiming a Shift-drag', async ({
  page,
}) => {
  const { clip, map, errors } = await open(page)
  const tied = hit(page, 'A4, measure 2, tied continuation')
  await tied.click()
  await expect(tick(page)).toHaveValue('2903.75')
  await expect(length(page)).toHaveValue('3271.5')
  const block = page.locator('.clip')
  const before = (await block.boundingBox())!
  const x = before.x + before.width - 2,
    y = before.y + before.height * 0.63
  let preview = ''
  for (const cancel of [true, false]) {
    await page.keyboard.down('Control')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + before.width * 0.137, y, { steps: 6 })
    await expect(status(page)).toHaveText('Stretch preview')
    await expect(tick(page)).not.toHaveValue('2903.75')
    preview = await tick(page).inputValue()
    await expect(page.locator('.score-head.chosen').first()).toHaveAccessibleName(/A4/)
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
    await page.keyboard.up('Control')
    await expect(status(page)).toContainText('1 selected')
    await expect(tick(page)).toHaveValue(cancel ? '2903.75' : preview)
  }
  await saved(page)
  const frames = Number((await block.getAttribute('aria-label'))!.match(/to (\d+) frames/)![1])
  const mapped = (tick: number) =>
    map.frameToTick((frames * map.exactFrame(tick)) / map.exactFrame(clip.lengthTicks))
  const stored = clip.notes[1]
  const expected = mapped(stored.tick),
    duration = mapped(stored.tick + stored.duration) - expected
  expect(Number(preview)).toBeCloseTo(expected, 4)
  expect(Number(await length(page).inputValue())).toBeCloseTo(duration, 4)
  await button(page, 'Undo').click()
  await expect(tick(page)).toHaveValue('2903.75')
  await button(page, 'Redo').click()
  await expect(tick(page)).toHaveValue(preview)
  await shiftDrag(page, tied, -125, -10, true)
  await expect(pitch(page)).toHaveValue('69')
  await shiftDrag(page, tied, -125, -10)
  await expect(pitch(page)).toHaveValue('72')
  await expect(tick(page)).toHaveValue(preview)
  await expect(page.locator('.score-head.chosen').first()).toHaveAccessibleName(/C5/)
  await button(page, 'Piano roll').click()
  await expect(page.locator('.roll-grid .note.chosen')).toHaveAccessibleName(
    'C5 note, tick ' + Math.round(expected) + ', velocity 90',
  )
  await button(page, 'Score').click()
  await expect(tick(page)).toHaveValue(preview)
  const out = await archive(page)
  expect(out.labels.filter((v) => v === 'Stretch clip')).toHaveLength(1)
  expect(out.labels.filter((v) => v === 'Move score notes')).toHaveLength(1)
  const actual = out.clip.notes.find((n) => n.id === stored.id)!
  expect(actual).toMatchObject({ ...stored, pitch: 72, tick: actual.tick, duration: actual.duration })
  expect(actual.tick).toBeCloseTo(expected, 9)
  expect(actual.duration).toBeCloseTo(duration, 9)
  expect(out.clip.controllers[0].tick).toBeCloseTo(mapped(3918.75), 9)
  expect(errors).toEqual([])
})

test('Ctrl and Shift toggle note IDs, Shift-drag keeps the group in time, keyboard selection and accidentals still work', async ({
  page,
}) => {
  const { clip, errors } = await open(page)
  const one = hit(page, 'C4, measure 1')
  const two = hit(page, 'C4, measure 2')
  await one.click()
  await two.click({ modifiers: ['Control'] })
  await expect(status(page)).toContainText('2 selected')
  await two.click({ modifiers: ['Control'] })
  await expect(status(page)).toContainText('1 selected')
  await two.click({ modifiers: ['Shift'] })
  await expect(status(page)).toContainText('2 selected')
  await two.click({ modifiers: ['Shift'] })
  await expect(status(page)).toContainText('1 selected')
  await button(page, 'C4, measure 2').first().press('Control+Enter')
  await expect(status(page)).toContainText('2 selected')
  await expect(button(page, 'Tie matching score pitches')).toBeEnabled()
  await shiftDrag(page, one, 102, 0)
  await expect(status(page)).toContainText('2 selected')
  await shiftDrag(page, one, 107, -10)
  await expect(pitch(page)).toHaveValue('64')
  await expect(tick(page)).toHaveValue('6518.375')
  await expect(button(page, 'E4, measure 1').first()).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'E4, measure 2').first()).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Tie matching score pitches').click()
  await expect(status(page)).toContainText('1 selected')
  await expect(length(page)).toHaveValue('6137.125')
  await expect(button(page, 'E4, measure 2, tied continuation').first()).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await button(page, 'Draw score notes').click()
  const bar = page.locator('.score-bar').first()
  const top = (await bar.locator('.score-lines').first().boundingBox())!
  const anchor = (await bar.boundingBox())!
  await page.keyboard.down('Control')
  await page.mouse.click(anchor.x + 28, top.y + 35)
  await page.keyboard.up('Control')
  await expect(pitch(page)).toHaveValue('66')
  await page.keyboard.down('Alt')
  await page.mouse.click(anchor.x + anchor.width * 0.48, top.y + 35)
  await page.keyboard.up('Alt')
  await expect(pitch(page)).toHaveValue('64')
  const out = await archive(page)
  expect(out.clip.notes.find((n) => n.id === 'start')).toEqual({
    ...clip.notes[0],
    duration: 6137.125,
    releaseVelocity: 71,
    pitch: 64,
  })
  expect(out.clip.notes.find((n) => n.id === 'end')).toBeUndefined()
  expect(out.clip.notes.find((n) => n.id === 'hold')).toEqual(clip.notes[1])
  expect(errors).toEqual([])
})
