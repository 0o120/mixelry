import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { head, midiClip, newProject, newTrack, songTemplate } from '../../src/domain'
import { packProject, unpackProject } from '../../src/storage'
import { readMidi } from '../../src/smf'
import { realizeNoteChains } from '../../src/groove/realize'
import type { MidiClip, Song } from '../../src/model'
import { watch } from './support'
import { wave } from './signals'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const panel = (p: Page) => p.getByRole('dialog', { name: 'Grooves and note chain' })
const step = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true })
const select = (p: Page, name: string) => panel(p).getByRole('combobox', { name, exact: true })
const spin = (p: Page, name: string) => panel(p).getByRole('spinbutton', { name, exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const part = (s: Song, t: number, c = 0) => s.tracks[t].clips[c] as MidiClip

function fixture() {
  const song = songTemplate('Groove probe')
  for (const [i, name] of ['Measurement', 'First target', 'Second target'].entries()) {
    const t = newTrack('instrument', name, i)
    const c = midiClip(song, 0, 'Events ' + i, 1)
    c.notes = Array.from({ length: 16 }, (_, j) => ({
      id: 'n' + j,
      tick: j * 240 + (i ? 0 : j % 2 ? 24 : 0),
      duration: 137.75,
      velocity: i ? 70 : j % 2 ? 112 : 84,
      pitch: 35 + 7 * i,
      channel: i,
      releaseVelocity: 99,
    }))
    c.controllers = [{ channel: i, tick: 0, cc: 7, value: 94 }]
    t.clips = [c]
    song.tracks.push(t)
  }
  return song
}

async function open(p: Page) {
  const errors = watch(p)
  const doc = await packProject(newProject(fixture()), new Map(), true)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Groove.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await doc.arrayBuffer()),
  })
  await expect(p.locator('.clip')).toHaveCount(3)
  await saved(p)
  await p
    .locator('.clip')
    .first()
    .click({ position: { x: 12, y: 23 } })
  await button(p, 'Piano roll').click()
  await button(p, 'Grooves and note chain').click()
  await expect(panel(p)).toBeVisible()
  return errors
}
async function number(page: Page, label: string, value: number) {
  const field = spin(page, label)
  await field.fill(String(value))
  await field.press('Enter')
  await expect(field).toHaveValue(String(value))
}
async function archive(page: Page) {
  await saved(page)
  await button(page, 'Save portable project').click()
  const next = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  return (await unpackProject(new Blob([new Uint8Array(readFileSync(await (await next).path()))]))).project
}
async function playFile(page: Page) {
  const next = page.waitForEvent('download')
  await button(page, 'Export MIDI').click()
  return readFileSync(await (await next).path())
}

test('Shared groove depth and independent strengths change playback and SMF without rewriting source notes', async ({
  page,
  browserName,
}, info) => {
  const errors = await open(page)
  await page.getByRole('textbox', { name: 'New groove name' }).fill('Alternating offsets')
  await step(page, 'Save MIDI groove').click()
  await expect(select(page, 'Project groove')).toContainText('Alternating offsets')
  await panel(page)
    .getByRole('checkbox', { name: /Assign to Measurement/ })
    .uncheck()
  await panel(page)
    .getByRole('checkbox', { name: /Assign to First target/ })
    .check()
  await panel(page)
    .getByRole('checkbox', { name: /Assign to Second target/ })
    .check()
  await step(page, 'Assign groove to parts').click()
  await expect(panel(page)).toContainText('2 assigned parts')
  await number(page, 'Groove timing', 50)
  await number(page, 'Groove velocity', 50)
  await number(page, 'Shared groove depth', 50)
  await page.screenshot({ path: info.outputPath('shared-depth.png') })
  await expect(step(page, 'Delete unused groove')).toBeDisabled()
  const axe = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  if (browserName !== 'webkit') {
    await step(page, 'Audition source notes').click()
    await expect(step(page, 'Stop note preview')).toBeVisible()
    await step(page, 'Audition note chain').click()
    await step(page, 'Stop note preview').click()
  }
  await step(page, 'Close').click()
  await saved(page)
  const output = readMidi(await playFile(page))
  expect(part(output, 1).notes[1]).toMatchObject({ tick: 246, velocity: 81, releaseVelocity: 99 })
  expect(part(output, 2).notes[1]).toMatchObject({ tick: 252, velocity: 91, releaseVelocity: 99 })
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(3)
  await page.keyboard.press('Control+k')
  const search = page.getByRole('searchbox', { name: 'Search commands' })
  await search.fill('Grooves and note chain')
  await search.press('Enter')
  await expect(spin(page, 'Shared groove depth')).toHaveValue('50')
  await number(page, 'Shared groove depth', 0)
  await step(page, 'Close').click()
  const p = await archive(page)
  const song = head(p).song
  expect(song.grooves![0].name).toBe('Alternating offsets')
  for (const i of [1, 2]) {
    expect(part(song, i).notes).toEqual(part(fixture(), i).notes)
    expect(part(realizeNoteChains(song), i).notes).toEqual(part(song, i).notes)
    expect(part(song, i).noteChain!.steps[0]).toMatchObject({
      timing: i === 1 ? 0.5 : 1,
      velocity: i === 1 ? 0.5 : 1,
    })
  }
  expect(errors).toEqual([])
})

test('Seeded ordered note effects, bypass and movable steps print once, retain their source on undo and reopen without doubling', async ({
  page,
}, info) => {
  const errors = await open(page)
  for (const type of ['quantize', 'humanize', 'chord', 'ratchet']) {
    await select(page, 'Note effect').selectOption(type)
    await step(page, 'Add note effect').click()
  }
  await number(page, 'Random seed', 73821)
  await step(page, 'Move step 3 up').click()
  await expect(step(page, 'Edit step 2 Chord')).toBeVisible()
  expect(
    await panel(page)
      .locator('.groove-step-name span')
      .evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth)),
  ).toBe(true)
  await step(page, 'Bypass step 4').click()
  await expect(panel(page)).toContainText('16 → 48 notes')
  await step(page, 'Bypass step 4').click()
  await expect(panel(page)).toContainText('16 → 96 notes')
  await step(page, 'Bypass note chain').click()
  await expect(panel(page)).toContainText('16 → 16 notes')
  await step(page, 'Bypass note chain').click()
  await page.screenshot({ path: info.outputPath('chain.png') })
  await step(page, 'Close').click()
  await saved(page)
  const before = await playFile(page)
  await button(page, 'Grooves and note chain').click()
  await step(page, 'Print to new part').click()
  await expect(page.locator('.clip')).toHaveCount(4)
  await saved(page)
  expect((await playFile(page)).equals(before)).toBe(true)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  await button(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(4)
  const doc = await archive(page)
  const original = part(head(doc).song, 0)
  const printed = part(head(doc).song, 0, 1)
  expect(original.noteChain!.seed).toBe(73821)
  expect(original.muted).toBe(true)
  expect(original.notes).toEqual(part(fixture(), 0).notes)
  expect(printed.notes).toHaveLength(96)
  expect(printed.noteChain).toBeUndefined()
  expect(printed.muted).toBe(false)
  expect(doc.revisions.filter((r) => r.label === 'Print note chain')).toHaveLength(1)
  expect(errors).toEqual([])
})

test('Analyzed audio supplies a named timing and velocity template even before adding a MIDI track', async ({
  page,
}, info) => {
  const errors = watch(page)
  const bytes = wave(48000, 6)
  bytes.fill(0, 44)
  for (let i = 0; i < 48; i++)
    bytes.writeInt16LE(i % 4 ? 6000 : 23000, 44 + 4 * (320 + i * 6000 + (i % 2 ? 700 : 0)))
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Impulse group.wav',
    mimeType: 'audio/wav',
    buffer: bytes,
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await button(page, 'Analysis').click()
  await button(page, 'Beats analysis').click()
  await page.getByRole('combobox', { name: 'Analysis channel' }).selectOption('0')
  await button(page, 'Detect beats').click()
  await expect(page.locator('.beat-tool')).toContainText('48 onsets')
  for (const [label, value] of [
    ['Suggested tempo', '120'],
    ['First beat', '320'],
  ]) {
    const field = page.getByRole('spinbutton', { name: label, exact: true })
    await field.fill(value)
    await field.press('Enter')
  }
  await button(page, 'Save detected groove').click()
  await expect(panel(page)).toContainText('Audio · 16 of 16 slots')
  await page.setViewportSize({ width: 390, height: 730 })
  await expect.poll(() => panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  const name = page.getByRole('textbox', { name: 'Groove name', exact: true })
  await name.fill('Impulse offsets')
  await name.press('Enter')
  await panel(page).screenshot({ path: info.outputPath('audio-mobile.png') })
  await step(page, 'Close').click()
  await page.setViewportSize({ width: 1366, height: 768 })
  const doc = await archive(page)
  const g = head(doc).song.grooves![0]
  expect(g.name).toBe('Impulse offsets')
  expect(g.source).toBe('audio')
  expect(g.slots[1].ticks).toBeCloseTo(28, 2)
  expect(g.slots[1].velocity).toBe(53)
  expect(errors).toEqual([])
})
