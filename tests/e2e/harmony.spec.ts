import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { head, midiClip, newProject, newTrack, songTemplate } from '../../src/domain'
import { readMidi } from '../../src/smf'
import { packProject, unpackProject } from '../../src/storage'
import type { Song, MidiClip } from '../../src/model'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const panel = (p: Page) => p.getByRole('dialog', { name: 'Chords and harmony' })
const control = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true })
const menu = (p: Page, name: string) => panel(p).getByRole('combobox', { name, exact: true })
const field = (p: Page, name: string) => panel(p).getByRole('spinbutton', { name, exact: true })
const follow = (p: Page, name: string) =>
  panel(p).getByRole('combobox', { name: new RegExp('^Follow ' + name + ' ·') })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const lane = (p: Page) => p.getByRole('group', { name: 'Arrangement chords' })
const part = (s: Song, t: number, c = 0) => s.tracks[t].clips[c] as MidiClip
const pitches = (s: Song, t: number) => part(s, t).notes.map((n) => n.pitch)

function fixture() {
  const s = songTemplate('Harmony test')
  s.tempo = [
    { tick: 0, bpm: 95, ramp: true, endBpm: 161 },
    { tick: 3840, bpm: 120 },
  ]
  s.meters.push({ tick: 3840, beats: 3, unit: 4 }, { tick: 6720, beats: 5, unit: 8 })
  for (const [i, name] of ['Bass', 'Keys', 'Melody', 'Drums'].entries()) {
    const t = newTrack('instrument', name, i)
    if (i === 3) t.instrument = { type: 'drums', params: {} }
    const c = midiClip(s, 0, 'Events', 3)
    const add = (pitch: number, tick: number, duration = 320.75) => {
      c.notes.push({
        id: 'event-' + c.notes.length,
        pitch,
        tick,
        duration,
        channel: i,
        velocity: 78,
        releaseVelocity: 56,
      })
    }
    add([40, 65, 74, 36][i], 140.25)
    if (i === 1) for (const [j, p] of [60, 64, 67].entries()) add(p, 960.125 + j * 3, 3112.875)
    else add([36, 0, 77, 42][i], 960.125, 3240.25)
    add([44, 61, 72, 38][i], 4431.625)
    add([39, 68, 67, 46][i], 6800)
    c.controllers = [{ tick: 964.25, channel: i, cc: 11, value: 83 }]
    t.clips = [c]
    s.tracks.push(t)
  }
  return s
}

async function open(p: Page) {
  const errors = watch(p)
  const file = await packProject(newProject(fixture()), new Map(), true)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'H.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await file.arrayBuffer()),
  })
  await expect(p.locator('.clip')).toHaveCount(4)
  await saved(p)
  await button(p, 'Fit song').click()
  await p
    .locator('.clip')
    .nth(1)
    .click({ position: { x: 19, y: 14 } })
  await button(p, 'Piano roll').click()
  await expect(lane(p)).toHaveCount(0)
  await button(p, 'Chords and harmony').click()
  await expect(panel(p)).toBeVisible()
  return errors
}
async function add(p: Page) {
  const tick = field(p, 'Chord tick')
  await tick.fill('960')
  await tick.press('Enter')
  await menu(p, 'Chord root').selectOption('2')
  await menu(p, 'Chord quality').selectOption('minor')
  await menu(p, 'Chord inversion').selectOption('1')
  await control(p, 'Add chord').click()
  await expect(control(p, 'Edit Dm/F 1.2')).toBeVisible()
  await follow(p, 'Bass').selectOption('bass')
  await follow(p, 'Keys').selectOption('voicing')
  await expect(follow(p, 'Melody')).toHaveValue('fixed')
  await expect(follow(p, 'Drums')).toBeDisabled()
}
async function archive(p: Page) {
  await saved(p)
  await button(p, 'Save portable project').click()
  const file = p.waitForEvent('download')
  await button(p, 'Download full history').click()
  return (await unpackProject(new Blob([new Uint8Array(readFileSync(await (await file).path()))]))).project
}
async function smf(p: Page) {
  const file = p.waitForEvent('download')
  await button(p, 'Export MIDI').click()
  return readFileSync(await (await file).path())
}

test('A manual chord updates only followers. Compare, change inversion, undo, reload, then export heard notes through the meter change', async ({
  page,
  browserName,
}, info) => {
  const errors = await open(page)
  await add(page)
  await control(page, 'Next bar').click()
  await expect(field(page, 'Chord tick')).toHaveValue('3840')
  await menu(page, 'Chord root').selectOption('7')
  await menu(page, 'Chord quality').selectOption('major')
  await control(page, 'Add chord').click()
  await control(page, 'Next bar').click()
  await expect(field(page, 'Chord tick')).toHaveValue('6720')
  await menu(page, 'Chord quality').selectOption('none')
  await control(page, 'Add chord').click()
  await control(page, 'Edit Dm/F 1.2').click()
  await page.screenshot({ path: info.outputPath('chords.png') })
  const axe = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  if (browserName !== 'webkit') {
    await control(page, 'Audition written').click()
    await control(page, 'Audition harmony').click()
    await control(page, 'Stop harmony preview').click()
  }
  await control(page, 'Close').click()
  await expect(lane(page)).toBeVisible()
  await expect(page.getByRole('group', { name: 'Piano chords' })).toBeVisible()
  await saved(page)
  const first = readMidi(await smf(page))
  expect(pitches(first, 0).slice(0, 2)).toEqual([40, 38])
  expect(pitches(first, 1).slice(0, 4)).toEqual([65, 65, 69, 74])
  expect(pitches(first, 2)).toEqual(pitches(fixture(), 2))
  expect(pitches(first, 3)).toEqual(pitches(fixture(), 3))
  const root = lane(page).getByRole('button', { name: 'Dm/F · 1.2', exact: true })
  await root.dblclick()
  await expect(menu(page, 'Chord inversion')).toHaveValue('1')
  await menu(page, 'Chord root').selectOption('5')
  await control(page, 'Update chord').click()
  await control(page, 'Close').click()
  await expect(lane(page).getByRole('button', { name: 'Fm/A♭ · 1.2' })).toBeVisible()
  await saved(page)
  const changed = readMidi(await smf(page))
  expect(pitches(changed, 0)[1]).not.toEqual(pitches(first, 0)[1])
  expect(pitches(changed, 1)[1]).not.toEqual(pitches(first, 1)[1])
  expect(pitches(changed, 2)).toEqual(pitches(first, 2))
  await button(page, 'Undo').click()
  await expect(root).toBeVisible()
  await saved(page)
  await page.reload()
  await expect(root).toBeVisible()
  const doc = await archive(page)
  const s = head(doc).song
  expect(s.chords?.map((c) => [c.tick, c.quality, c.inversion])).toEqual([
    [960, 'minor', 1],
    [3840, 'major', 0],
    [6720, 'none', 0],
  ])
  expect(s.meters).toEqual(fixture().meters)
  expect(part(s, 1).notes).toEqual(part(fixture(), 1).notes)
  expect(errors).toEqual([])
})

test('Local overrides keep a written pitch, set another and print once. A hidden chord lane frees the row and can be restored.', async ({
  page,
}, info) => {
  const errors = await open(page)
  await add(page)
  await menu(page, 'Override note 2').selectOption('fixed')
  await menu(page, 'Override note 3').selectOption('pitch')
  const custom = field(page, 'Pitch for note 3')
  await custom.fill('83')
  await custom.press('Enter')
  await page.setViewportSize({ width: 390, height: 730 })
  await expect.poll(() => panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await panel(page).screenshot({ path: info.outputPath('harmony-mobile.png') })
  await panel(page).getByRole('checkbox', { name: 'Show on timeline and piano roll' }).uncheck()
  await control(page, 'Close').click()
  await page.setViewportSize({ width: 1366, height: 768 })
  await expect(lane(page)).toHaveCount(0)
  const before = await smf(page)
  expect(pitches(readMidi(before), 1).slice(0, 4)).toEqual([65, 60, 83, 74])
  await page.keyboard.press('Control+k')
  const search = page.getByRole('searchbox', { name: 'Search commands' })
  await search.fill('Chords and harmony')
  await search.press('Enter')
  await panel(page).getByRole('checkbox', { name: 'Show on timeline and piano roll' }).check()
  await control(page, 'Print harmony').click()
  await expect(page.locator('.clip')).toHaveCount(5)
  await saved(page)
  expect((await smf(page)).equals(before)).toBe(true)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(4)
  await button(page, 'Redo').click()
  const doc = await archive(page)
  expect(part(head(doc).song, 1).muted).toBe(true)
  expect(part(head(doc).song, 1, 1).harmony).toBeUndefined()
  expect(part(head(doc).song, 1, 1).notes.some((n) => n.harmonyPitch !== undefined)).toBe(false)
  expect(errors).toEqual([])
})
