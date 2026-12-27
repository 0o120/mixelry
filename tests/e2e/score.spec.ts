import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { midiClip, newProject, newTrack, songTemplate } from '../../src/domain'
import type { MidiClip, Project } from '../../src/model'
import { packProject } from '../../src/storage'
import { watch } from './support'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const number = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true })
const grid = (page: Page) => page.getByRole('region', { name: 'Editable score' })
const select = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })

async function rawFixture(bars = 0) {
  const song = songTemplate(bars ? 'Long score fixture' : 'Notation fixture')
  const track = newTrack('instrument', 'Timing probe')
  const clip = midiClip(song, 0, 'Generated notes', bars || 4)
  let sequence = 0
  function note(pitch: number, tick: number, duration: number) {
    clip.notes.push({ id: 'probe-' + ++sequence, pitch, tick, duration, velocity: 83 })
  }
  if (bars) {
    for (let i = 0; i < bars; i++) {
      note(60 + (i % 2), i * 3840 + 0.25, 960.125)
      note(48, i * 3840 + 1924.125, 1200)
    }
  } else {
    song.meters = [
      { tick: 0, beats: 4, unit: 4 },
      { tick: 7680, beats: 6, unit: 8 },
      { tick: 10560, beats: 3, unit: 4 },
    ]
    song.keys = [
      { tick: 0, minor: false, fifths: 1 },
      { tick: 7680, minor: true, fifths: -3 },
    ]
    note(66, 11.125, 422.875)
    note(65, 482.125, 455.25)
    note(67, 960, 240)
    note(67, 1200, 240)
    note(67, 1440, 480)
    note(60, 1920, 960)
    note(64, 1920, 960)
    note(66, 1920, 960)
    note(67, 3360, 1440)
    note(48, 0, 5760)
    note(48, 5760, 1920)
    note(61, 7800, 1100)
    note(61, 9120, 480)
    note(60, 10620, 1920)
  }
  track.clips.push(clip)
  song.tracks.push(track)
  const file = await packProject(newProject(song), new Map(), true)
  return {
    name: 'Fixture.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await file.arrayBuffer()),
  }
}

async function open(page: Page, bars = 0) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles(await rawFixture(bars))
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page
    .locator('.clip')
    .first()
    .click({ position: { x: 16, y: 20 } })
  await button(page, 'Score').click()
  await expect(grid(page)).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => true))
}
async function change(page: Page, name: string, value: string) {
  const input = number(page, name)
  await input.fill(value)
  await input.press('Enter')
}

async function savedNotes(page: Page) {
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await button(page, 'Save portable project').click()
  const download = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const file = readFileSync(await (await download).path())
  const project: Project = JSON.parse(file.toString('utf8', 48, 48 + file.readUInt32LE(12))).project
  const song = project.revisions.find((r) => r.id === project.head)!.song
  return { song, notes: (song.tracks[0].clips[0] as MidiClip).notes }
}

test('score and piano roll share selection while displayed rhythm preserves performance nuance', async ({
  page,
}, info) => {
  const errors = watch(page)
  await open(page)
  await expect(page.locator('.score-clef')).toHaveCount(2)
  await expect(page.locator('.score-rest').first()).toBeVisible()
  await expect(page.locator('.score-accidental').first()).toBeVisible()
  await expect(page.locator('.score-tie').first()).toBeVisible()
  await expect(page.locator('.score-beam').first()).toBeVisible()
  await expect(select(page, 'Score key signature')).toHaveValue('8')
  const first = page.getByRole('button', { name: 'F♯4, measure 1', exact: true }).first()
  await first.locator('.score-hit').click()
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await expect(number(page, 'Score note tick')).toHaveValue('11.125')
  await expect(number(page, 'Score note length')).toHaveValue('422.875')
  const a11y = await new AxeBuilder({ page })
    .include('.score-editor')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze()
  expect(a11y.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  await page.screenshot({ path: 'artifacts/score-' + info.project.name + '-staff.png' })
  await select(page, 'Score display grid').selectOption('120')
  await button(page, 'Zoom score in').click()
  await button(page, 'Piano roll').click()
  await expect(page.locator('.roll-grid .note.chosen')).toHaveAccessibleName(/F♯4 note, tick 11, velocity 83/)
  await page.locator('.roll-grid .note').filter({ hasText: 'F4' }).first().click()
  await button(page, 'Score').click()
  await expect(number(page, 'Score note tick')).toHaveValue('482.125')
  await button(page, 'Previous score note').click()
  await grid(page).focus()
  await page.keyboard.press('ArrowUp')
  await expect(number(page, 'Score pitch')).toHaveValue('67')
  await page.keyboard.press('ArrowRight')
  await expect(number(page, 'Score note tick')).toHaveValue('131.125')
  await change(page, 'Score note velocity', '71')
  await select(page, 'Score key signature').selectOption('5')
  const state = await savedNotes(page)
  const changed = state.notes.find((n) => n.id === 'probe-1')!
  expect(changed).toMatchObject({ tick: 131.125, duration: 422.875, pitch: 67, velocity: 71 })
  expect(state.song.keys?.[0]).toEqual({ tick: 0, fifths: -2, minor: false })
  expect(state.notes.find((n) => n.id === 'probe-2')!.duration).toBe(455.25)
  expect(errors).toEqual([])
})

test('direct entry, drag, rests, undo and live position stay synchronized', async ({ page, browserName }) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await button(page, 'Add instrument track').click()
  await button(page, 'Score').click()
  await expect(page.locator('.score-rest')).toHaveCount(2)
  await button(page, 'Draw score notes').click()
  const top = (await page.locator('.score-bar').first().boundingBox())!
  await page.mouse.click(top.x + 25, top.y + 86)
  await expect(page.locator('.score-head')).toHaveCount(1)
  await expect(number(page, 'Score pitch')).toHaveValue('65')
  const hit = (await page.locator('.score-hit').first().boundingBox())!
  await page.mouse.move(hit.x + 9, hit.y + 7)
  await page.mouse.down()
  await page.mouse.move(hit.x + 9 + (top.width - 40) / 4, hit.y - 3, { steps: 5 })
  await page.mouse.up()
  await expect(number(page, 'Score pitch')).toHaveValue('69')
  await expect(number(page, 'Score note tick')).toHaveValue('960')
  await button(page, 'Turn selected notes into rests').click()
  await expect(page.locator('.score-head')).toHaveCount(0)
  await button(page, 'Undo').click()
  await expect(page.locator('.score-head')).toHaveCount(1)
  await grid(page).focus()
  await page.keyboard.press('Control+a')
  await change(page, 'Score note length', '3600')
  await expect(page.locator('.score-tie').first()).toBeVisible()
  if (browserName !== 'webkit') {
    const transform = await page.locator('.score-playhead').evaluate((el) => el.getAttribute('style'))
    await button(page, 'Play').click()
    await expect
      .poll(() => page.locator('.score-playhead').evaluate((el) => el.getAttribute('style')))
      .not.toEqual(transform)
    await button(page, 'Stop').click()
  }
  expect(errors).toEqual([])
})

test('printing renders the requested measure range using the same engraving', async ({
  page,
  browserName,
}, info) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    window.print = () => {
      document.body.dataset.printOpened = 'yes'
    }
  })
  await open(page)
  await button(page, 'Choose score print range').click()
  await change(page, 'First printed measure', '2')
  await change(page, 'Last printed measure', '4')
  await button(page, 'Print score').click()
  await expect(page.locator('body')).toHaveAttribute('data-print-opened', 'yes')
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('#root')).not.toBeVisible()
  await expect(page.locator('.score-print')).toBeVisible()
  await expect(page.locator('.score-print .score-bar-number')).toHaveText(['2', '3', '4'])
  await expect(page.locator('.score-print .score-hit')).toHaveCount(0)
  await page.screenshot({ path: 'artifacts/score-' + info.project.name + '-print.png' })
  if (browserName === 'chromium') {
    const pdf = await page.pdf({
      path: 'artifacts/score-' + info.project.name + '.pdf',
      format: 'A4',
      printBackground: false,
    })
    expect(pdf.subarray(0, 4).toString('ascii')).toBe('%PDF')
    expect(pdf.byteLength).toBeGreaterThan(5000)
  }
  await page.emulateMedia({ media: 'screen' })
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  await expect(page.locator('.score-print')).toHaveCount(0)
  await expect(grid(page)).toBeVisible()
  expect(errors).toEqual([])
})

test('long scores render only visible measures with a direct jump to the last page', async ({ page }) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    window.print = () => {
      document.body.dataset.printOpened = 'yes'
    }
  })
  await open(page, 9000)
  expect(await page.locator('.score-bar').count()).toBeLessThan(12)
  await change(page, 'Score measure', '8999')
  await expect(page.locator('.score-measure[aria-label="Measure 8999"]')).toBeVisible()
  expect(await page.locator('.score-head').count()).toBeLessThan(40)
  await grid(page).focus()
  await page.keyboard.press('End')
  await expect(page.locator('.score-measure[aria-label="Measure 9000"]')).toBeVisible()
  await page.keyboard.press('Home')
  await expect(page.locator('.score-measure[aria-label="Measure 1"]')).toBeVisible()
  await button(page, 'Print score').click()
  await expect(page.locator('.score-print .score-line').first()).toBeAttached()
  await button(page, 'Cancel score printing').click()
  await expect(page.locator('.score-print')).toHaveCount(0)
  await expect(page.locator('body')).not.toHaveAttribute('data-print-opened', 'yes')
  expect(errors).toEqual([])
})

test('dense chromatic voices reserve local space, allow each coincident attack to be edited and print separately', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    window.print = () => {
      document.body.dataset.printOpened = 'yes'
    }
  })
  const song = songTemplate('Dense display fixture'),
    track = newTrack('instrument', 'Input channels')
  const part = midiClip(song, 0, 'Simultaneous triggers', 4)
  song.keys = [
    { tick: 1440, fifths: 4, minor: false },
    { tick: 2640, fifths: -5, minor: true },
  ]
  const add = (pitch: number, tick: number, duration: number, channel = 0, velocity = 64) => {
    part.notes.push({ id: 'hit-' + part.notes.length, pitch, tick, duration, channel, velocity })
  }
  for (let i = 0; i < 16; i++) {
    const pitches = i % 2 ? [60, 62, 64, 65, 67, 69, 71] : [60, 61, 62, 63, 64, 65, 66, 67, 68]
    for (const pitch of pitches) add(pitch, 240 * i, 240)
  }
  add(60, 1.125, 237.875, 4, 92)
  add(72, 0, 960)
  add(67, 0, 480)
  add(70, 0, 1440)
  add(63, 1920, 720)
  track.clips.push(part)
  song.tracks.push(track)
  const doc = await packProject(newProject(song), new Map(), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Dense.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await doc.arrayBuffer()),
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page
    .locator('.clip')
    .first()
    .click({ position: { x: 16, y: 20 } })
  await button(page, 'Score').click()
  await expect(grid(page)).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  if (await button(page, 'Preview score notes').count()) await button(page, 'Preview score notes').click()
  const bars = page.locator('.score-bar')
  const first = bars.first()
  const firstWidth = (await first.boundingBox())!.width
  const secondWidth = (await bars.nth(1).boundingBox())!.width
  expect(firstWidth).toBeGreaterThan(secondWidth * 3)
  await expect(first.locator('.score-head')).toHaveCount(132)
  const collisions = await first.locator('.score-hit').evaluateAll((els) => {
    const centers = els.map((el) => {
      const b = el.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    })
    const collisions: number[][] = []
    for (let i = 0; i < centers.length; i++)
      for (let j = i + 1; j < centers.length; j++) {
        const a = centers[i],
          b = centers[j]
        if (Math.abs(a.x - b.x) < 10.4 && Math.abs(a.y - b.y) < 8.9) collisions.push([i, j])
      }
    return collisions
  })
  expect(collisions).toEqual([])
  const owner = page.getByRole('button', { name: /C4, measure 1, 2 unison notes/ })
  await owner.locator('.score-hit').click()
  await expect(number(page, 'Score note tick')).toHaveValue('0')
  await expect(button(page, 'Select next unison')).toContainText('Unison 1/2')
  await button(page, 'Select next unison').click()
  await expect(button(page, 'Select next unison')).toContainText('Ch 5')
  await expect(number(page, 'Score note tick')).toHaveValue('1.125')
  await expect(number(page, 'Score note length')).toHaveValue('237.875')
  await change(page, 'Score note velocity', '108')
  await expect(number(page, 'Score note velocity')).toHaveValue('108')
  await page.screenshot({ path: 'artifacts/score-' + info.project.name + '-dense.png' })
  const prefix = page.locator('.score-prefix [data-score-key]')
  await expect(prefix).toHaveAttribute('data-score-key', '0')
  await grid(page).evaluate((el, x) => (el.scrollLeft = x), firstWidth * 0.54)
  await expect(prefix).toHaveAttribute('data-score-key', '4')
  await grid(page).evaluate((el, x) => (el.scrollLeft = x), firstWidth * 0.85)
  await expect(prefix).toHaveAttribute('data-score-key', '-5')
  await grid(page).focus()
  await page.keyboard.press('End')
  await expect(page.locator('.score-measure[aria-label="Measure 4"]')).toBeInViewport()
  await page.keyboard.press('Home')
  await expect(owner).toBeInViewport()
  await button(page, 'Print score').click()
  await expect(page.locator('body')).toHaveAttribute('data-print-opened', 'yes')
  await page.emulateMedia({ media: 'print' })
  const systems = page.locator('.score-print .score-line')
  expect(await systems.count()).toBeGreaterThanOrEqual(3)
  await expect(systems.nth(1).locator('.score-bar-number').first()).toHaveText('1 continued')
  expect(
    await systems.evaluateAll((nodes) =>
      nodes.every((node) => (node as SVGSVGElement).viewBox.baseVal.width === 1340),
    ),
  ).toBe(true)
  await expect(page.locator('.score-print .score-line').first().locator('.score-measure')).toHaveCount(1)
  await expect(page.locator('.score-print .score-hit')).toHaveCount(0)
  await page.screenshot({ path: 'artifacts/score-' + info.project.name + '-dense-print.png' })
  await page.emulateMedia({ media: 'screen' })
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  const saved = await savedNotes(page)
  expect(saved.notes).toHaveLength(part.notes.length)
  expect(saved.notes[0]).toEqual(part.notes[0])
  expect(saved.notes.at(-5)).toEqual({ ...part.notes.at(-5), velocity: 108 })
  expect(errors).toEqual([])
})
