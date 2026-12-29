import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import { head, midiClip, newProject, newTrack, songTemplate } from '../../src/domain'
import { readMidi } from '../../src/smf'
import { packProject, unpackProject } from '../../src/storage'
import type { MidiClip } from '../../src/model'
import { addLibrary, assignTechnique, updateRule } from '../../src/articulations/project'
import { simulatedPorts } from './virtual-midi'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const panel = (p: Page) => p.getByRole('dialog', { name: 'Articulations' })
const click = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true }).click()
const picker = (p: Page, name: string) => panel(p).getByRole('combobox', { name, exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
function project(mapped = false) {
  const song = songTemplate('Intent fixture')
  const track = newTrack('instrument', 'Instrument')
  const clip = midiClip(song, 0, 'Trip', 2)
  clip.notes = [
    { id: 'primary', tick: 0, duration: 5200, pitch: 66, velocity: 71, channel: 1, releaseVelocity: 81 },
    { id: 'second', tick: 5760, duration: 880, pitch: 77, velocity: 96, channel: 1 },
  ]
  track.clips = [clip]
  song.tracks = [track]
  if (mapped) {
    assignTechnique(song, clip.id, ['primary'], 'Short')
    addLibrary(song, track.id, 'Virtual')
    updateRule(song, track.id, {
      name: 'Short',
      type: 'key',
      pitch: 18,
      velocity: 103,
      channel: 6,
      leadTicks: 24,
      gateTicks: 900,
    })
    song.loopEnabled = true
    song.loop = { start: 9600, end: 31200 }
  }
  return newProject(song)
}
async function start(p: Page, mapped = false) {
  const errors = watch(p)
  const doc = await packProject(project(mapped), new Map(), true)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Intent.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await doc.arrayBuffer()),
  })
  await expect(p.locator('.clip')).toHaveCount(1)
  await saved(p)
  await p.locator('.clip').click({ position: { x: 17, y: 19 } })
  await button(p, 'Piano roll').click()
  return errors
}
async function number(p: Page, name: string, value: number) {
  const target = panel(p).getByRole('spinbutton', { name, exact: true })
  await target.fill(String(value))
  await target.press('Enter')
}
async function library(p: Page, name: string) {
  await panel(p).getByLabel('New library name', { exact: true }).fill(name)
  await click(p, 'Add library')
}
async function midi(p: Page, mapped: boolean) {
  if (mapped) {
    await click(p, 'Export mapped MIDI')
    await expect(panel(p)).toContainText('real switch notes')
  }
  const next = p.waitForEvent('download')
  await click(p, mapped ? 'Download mapped MIDI' : 'Export plain MIDI')
  const s = readMidi(readFileSync(await (await next).path()))
  return s.tracks
    .flatMap((t) => t.clips.flatMap((c) => (c.kind === 'midi' ? c.notes : [])))
    .map((n) => [n.pitch, n.channel])
}
async function command(p: Page, name: string) {
  await p.keyboard.press('Control+k')
  const input = p.getByRole('searchbox', { name: 'Search commands' })
  await input.fill(name)
  await input.press('Enter')
}

test('An articulation stays on its note across library changes, score ties, print and reload. Only a confirmed mapped export contains triggers', async ({
  page,
  browserName,
}, info) => {
  await page.addInitScript(() => {
    window.print = () => {
      document.body.dataset.printed = 'true'
    }
  })
  const errors = await start(page)
  await page.locator('.roll-grid .note').first().click()
  await button(page, 'Articulations').click()
  await panel(page).getByLabel('Technique name', { exact: true }).fill('Short')
  await click(page, 'Assign technique')
  await library(page, 'Key library')
  await picker(page, 'Trigger type').selectOption('key')
  await number(page, 'Switch key', 18)
  await picker(page, 'Mapping MIDI channel').selectOption({ value: '6' })
  await click(page, 'Add mapping')
  await saved(page)
  await page.screenshot({ path: info.outputPath('switches.png') })
  const a11y = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(a11y.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  const plain = [
    [66, 1],
    [77, 1],
  ]
  expect(await midi(page, false)).toEqual(plain)
  expect(await midi(page, true)).toEqual([[18, 6], ...plain])
  await library(page, 'Different library')
  await picker(page, 'Trigger type').selectOption('channel')
  await picker(page, 'Mapping MIDI channel').selectOption({ value: '4' })
  await click(page, 'Add mapping')
  expect(await midi(page, true)).toEqual([
    [66, 4],
    [77, 1],
  ])
  expect(await midi(page, false)).toEqual(plain)
  await picker(page, 'Active articulation library').selectOption('')
  expect(await midi(page, true)).toEqual(plain)
  await picker(page, 'Active articulation library').selectOption({ label: 'Key library' })
  if (browserName !== 'webkit') {
    await click(page, 'Audition written techniques')
    await click(page, 'Audition mapped techniques')
    await click(page, 'Stop technique preview')
  }
  await click(page, 'Close')
  await expect(page.locator('.roll-grid .note[data-technique="Short"]')).toHaveCount(1)
  await expect(page.locator('.roll-grid .note')).toHaveCount(2)
  await button(page, 'Score').click()
  await expect(page.locator('.score-technique')).toHaveText('Short')
  await expect(page.locator('.score-tie').first()).toBeVisible()
  await page.screenshot({ path: info.outputPath('notation.png') })
  await button(page, 'Print score').click()
  await expect(page.locator('body')).toHaveAttribute('data-printed', 'true')
  await expect(page.locator('.score-print .score-technique')).toHaveCount(1)
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  await page.locator('.score-hit').first().click()
  await button(page, 'Articulations').click()
  await click(page, 'Clear technique')
  await click(page, 'Close')
  await expect(page.locator('.score-technique')).toHaveCount(0)
  await button(page, 'Undo').click()
  await expect(page.locator('.score-technique')).toHaveText('Short')
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await command(page, 'Articulations')
  expect(await midi(page, true)).toEqual([[18, 6], ...plain])
  await page.setViewportSize({ width: 390, height: 730 })
  await expect.poll(() => panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await panel(page).screenshot({ path: info.outputPath('compact.png') })
  await click(page, 'Close')
  await page.setViewportSize({ width: 1366, height: 768 })
  await button(page, 'Save portable project').click()
  const download = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const p = (await unpackProject(new Blob([new Uint8Array(readFileSync(await (await download).path()))])))
    .project
  const s = head(p).song
  expect((s.tracks[0].clips[0] as MidiClip).notes.map((n) => [n.pitch, n.technique])).toEqual([
    [66, 'Short'],
    [77, undefined],
  ])
  expect(s.tracks[0].instrument!.techniques!.libraries).toHaveLength(2)
  expect(errors).toEqual([])
})

test('Virtual hardware messages require separate permission, restore the active key on seek and release it on each loop and panic', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on this host')
  await simulatedPorts(page)
  const errors = await start(page, true)
  await button(page, 'MIDI devices').click()
  await button(page, 'Enable MIDI').click()
  await page.getByLabel('MIDI output', { exact: true }).selectOption('test-output')
  const consent = page.getByRole('checkbox', { name: 'Send mapped articulation triggers' })
  await expect(consent).not.toBeChecked()
  await button(page, 'Close MIDI settings').click()
  await page.locator('.position').click()
  await page.getByLabel('Playhead frame', { exact: true }).fill('12000')
  await page.getByLabel('Playhead frame', { exact: true }).press('Enter')
  await button(page, 'Close').click()
  await button(page, 'Play').click()
  await expect
    .poll(() =>
      page.evaluate(() => window.virtualDevice.sent.some(({ data }) => data[0] === 0x91 && data[1] === 66)),
    )
    .toBe(true)
  await button(page, 'Stop').click()
  expect(await page.evaluate(() => window.virtualDevice.sent.some(({ data }) => data[0] === 0x96))).toBe(
    false,
  )
  await button(page, 'MIDI devices').click()
  await consent.check()
  await button(page, 'Close MIDI settings').click()
  await page.evaluate(() => (window.virtualDevice.sent.length = 0))
  await button(page, 'Play').click()
  await expect
    .poll(() =>
      page.evaluate(
        () => window.virtualDevice.sent.filter(({ data }) => data[0] === 0x96 && data[1] === 18).length,
      ),
    )
    .toBeGreaterThanOrEqual(2)
  await button(page, 'MIDI devices').click()
  await button(page, 'Panic · All notes off').click()
  await page.getByLabel('MIDI output', { exact: true }).selectOption('')
  await page.getByLabel('MIDI output', { exact: true }).selectOption('test-output')
  await expect(consent).not.toBeChecked()
  await button(page, 'Close MIDI settings').click()
  await button(page, 'Stop').click()
  const sent = await page.evaluate(() =>
    window.virtualDevice.sent.map((e) => e.data).filter((d) => d[0] === 0x96 || d[0] === 0x86),
  )
  expect(sent.length).toBeGreaterThanOrEqual(4)
  for (let i = 0; i < sent.length; i += 2)
    expect(sent.slice(i, i + 2)).toEqual([
      [0x96, 18, 103],
      [0x86, 18, 0],
    ])
  expect(errors).toEqual([])
})
