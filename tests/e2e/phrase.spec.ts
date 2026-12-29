import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { head, midiClip, newProject, newTrack, songTemplate } from '../../src/domain'
import { packProject, unpackProject } from '../../src/storage'
import { TempoMap } from '../../src/engine/time'
import { watch } from './support'
import { send, simulatedPorts, unplug } from './virtual-midi'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const review = (p: Page) => p.getByRole('dialog', { name: 'Keep last phrase' })
const panelButton = (p: Page, name: string) => review(p).getByRole('button', { name, exact: true })
async function command(p: Page, name: string) {
  await p.keyboard.press('Control+k')
  const search = p.getByRole('searchbox', { name: 'Search commands' })
  await search.fill(name)
  await search.press('Enter')
}
async function begin(p: Page, loop = false) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  if (loop) {
    const s = songTemplate('Loop probe')
    s.tempo = [
      { tick: 0, bpm: 93, ramp: true, endBpm: 179 },
      { tick: 7100, bpm: 110 },
    ]
    const t = newTrack('instrument', 'Input')
    t.clips.push(midiClip(s, 0, 'Empty scale'))
    s.tracks.push(t)
    s.loop = { start: 12000, end: 31200 }
    s.loopEnabled = true
    const blob = await packProject(newProject(s), new Map(), true)
    await p.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
      name: 'Loop.mixelry',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await blob.arrayBuffer()),
    })
    await expect(p.locator('.clip')).toHaveCount(1)
    await p.locator('.clip').click({ position: { x: 17, y: 21 } })
  } else await button(p, 'Add instrument track').click()
  await saved(p)
  return errors
}
async function connect(p: Page) {
  await command(p, 'MIDI devices and mapping')
  await button(p, 'Enable MIDI').click()
  await p.getByLabel('MIDI input', { exact: true }).selectOption('test-input')
  await button(p, 'Close MIDI settings').click()
}
async function durable(p: Page) {
  return p.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const r = indexedDB.open('mixelry.studio')
        r.onerror = () => reject(r.error)
        r.onsuccess = () => {
          const db = r.result,
            names = ['catalog', 'generations', 'revisions', 'journal', 'takes', 'takeChunks']
          const tx = db.transaction(names, 'readonly')
          const requests = names.map((name) => tx.objectStore(name).getAllKeys())
          const catalog = tx.objectStore('catalog').getAll()
          tx.oncomplete = () => {
            db.close()
            resolve(JSON.stringify([catalog.result, ...requests.map((r) => r.result)]))
          }
          tx.onabort = () => reject(tx.error)
        }
      }),
  )
}
async function portable(p: Page) {
  await saved(p)
  await button(p, 'Save portable project').click()
  const next = p.waitForEvent('download')
  await button(p, 'Download full history').click()
  const bytes = readFileSync(await (await next).path())
  expect(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).not.toMatch(
    /Test keys|test-input|phrase-inputs/,
  )
  return (await unpackProject(new Blob([new Uint8Array(bytes)]))).project
}

test('Stopped MIDI expression, repeated pitches and sustain survive review, two audition modes and one undoable insertion', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'Live worklet unavailable on Windows Playwright WebKit')
  await simulatedPorts(page)
  const errors = await begin(page)
  await connect(page)
  const before = await durable(page)
  await page.evaluate(() => {
    const base = performance.now() - 226
    for (const [ms, ...bytes] of [
      [0, 0xb3, 64, 127],
      [30, 0x93, 27, 79],
      [45, 0xa3, 27, 94],
      [65, 0x93, 27, 106],
      [85, 0xd3, 47],
      [112, 0xe3, 0, 82],
      [128, 0xb3, 74, 55],
      [140, 0x83, 27, 21],
      [194, 0x83, 27, 92],
      [218, 0xb3, 64, 0],
    ])
      window.dispatchEvent(new CustomEvent('test-midi-at', { detail: { bytes, timestamp: base + ms } }))
  })
  await expect(page.locator('.recent-phrase')).toHaveAccessibleDescription('Recent MIDI available')
  await button(page, 'Keep last phrase').click()
  await expect(review(page)).toContainText('2 notes')
  await expect(review(page)).toContainText('6 control events')
  await expect(review(page)).toContainText('Played while stopped')
  await page.screenshot({ path: info.outputPath('review.png') })
  await panelButton(page, 'Audition phrase').click()
  await expect(panelButton(page, 'Stop phrase audition')).toBeVisible()
  await panelButton(page, 'Audition phrase with song').click()
  await expect(panelButton(page, 'Stop phrase audition')).toBeVisible()
  await panelButton(page, 'Stop phrase audition').click()
  expect(await durable(page)).toBe(before)
  await expect(page.locator('.clip')).toHaveCount(1)
  await panelButton(page, 'Insert MIDI phrase').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Redo').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  const p = await portable(page)
  expect(p.revisions.filter((r) => r.label === 'Keep last phrase')).toHaveLength(1)
  const song = head(p).song
  const clip = song.tracks[0].clips.at(-1)!
  if (clip.kind !== 'midi') throw Error('Expected a MIDI phrase')
  expect(clip.notes.map((n) => [n.pitch, n.velocity, n.channel, n.releaseVelocity])).toEqual([
    [27, 79, 3, 21],
    [27, 106, 3, 92],
  ])
  expect(clip.controllers.map((c) => [c.cc, c.value])).toEqual([
    [64, 127],
    [155, 94],
    [-3, 47],
    [-1, 2304],
    [74, 55],
    [64, 0],
  ])
  expect(clip.length).toBe(188 * 48)
  expect(song.tempo).toEqual([{ tick: 0, bpm: 120 }])
  expect(errors).toEqual([])
})

test('A playing loop unfolds long key holds, closes unplugged keys and leaves the project clock intact', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'Live worklet unavailable on Windows Playwright WebKit')
  await simulatedPorts(page)
  const errors = await begin(page, true)
  await connect(page)
  await button(page, 'Play').click()
  await expect(page.locator('#clock')).toHaveText(/^00:00\.[3-6]/)
  await send(page, [0x91, 72, 118])
  await send(page, [0xb1, 64, 127])
  await page.waitForTimeout(720)
  await send(page, [0xe1, 4, 61])
  await send(page, [0x81, 72, 39])
  await send(page, [0x91, 29, 57])
  await page.waitForTimeout(120)
  await unplug(page, 'disconnected')
  await button(page, 'Stop').click()
  await command(page, 'Keep last phrase')
  await expect(review(page)).toContainText('Played on timeline')
  await expect(review(page)).toContainText('Loop passes')
  await expect(review(page)).toContainText('Held keys and sustain')
  await page.getByLabel('Phrase range').selectOption('2')
  await page.getByLabel('Phrase destination').selectOption('new')
  await panelButton(page, 'Insert MIDI phrase').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  const pr = await portable(page)
  const song = head(pr).song
  expect(song.tempo).toEqual([
    { tick: 0, bpm: 93, ramp: true, endBpm: 179 },
    { tick: 7100, bpm: 110 },
  ])
  expect(song.loop).toEqual({ start: 12000, end: 31200 })
  expect(song.loopEnabled).toBe(true)
  const c = song.tracks[1].clips[0]
  if (c.kind !== 'midi') throw Error('Missing phrase')
  expect(c.notes.map((n) => [n.pitch, n.releaseVelocity])).toEqual([
    [72, 39],
    [29, undefined],
  ])
  expect(c.length).toBeGreaterThan(24000)
  expect(c.controllers.map((e) => [e.cc, e.value])).toEqual([
    [64, 127],
    [-1, -380],
    [64, 0],
  ])
  const map = new TempoMap(song.tempo)
  expect(map.tickToFrame(c.startTick + c.controllers.at(-1)!.tick)).toBe(c.start + c.length)
  expect(errors).toEqual([])
})

test('Typing and on-screen keys work without Web MIDI or microphone permission and clear on project change', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'Live worklet unavailable on Windows Playwright WebKit')
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined })
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: () => {
        throw Error('Unexpected microphone request')
      },
    })
  })
  const errors = await begin(page)
  await button(page, 'Typing piano').click()
  await button(page, 'Play C4').click()
  await expect(page.locator('.recent-phrase')).toHaveAccessibleDescription('Recent MIDI available')
  await page.keyboard.down('w')
  await page.waitForTimeout(130)
  await page.keyboard.up('w')
  await button(page, 'Keep last phrase').click()
  await expect(review(page)).toContainText('2 notes')
  await expect(review(page).locator('.phrase-roll')).toContainText('Typing keyboard')
  await expect(review(page).locator('.phrase-roll')).toContainText('On-screen keys and pads')
  await panelButton(page, 'Close').click()
  await button(page, 'Project menu').click()
  await page
    .getByRole('dialog', { name: 'Projects' })
    .getByRole('button', { name: 'New project', exact: true })
    .click()
  await page.getByLabel('New project name').fill('Blank phrase destination')
  await button(page, 'Create project').click()
  await saved(page)
  await button(page, 'Keep last phrase').click()
  await expect(review(page)).toContainText('No recent MIDI notes')
  await expect(panelButton(page, 'Insert MIDI phrase')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('The privacy command clears history, persists Off and remains available from compact MIDI settings', async ({
  page,
}, info) => {
  await simulatedPorts(page)
  const errors = await begin(page)
  await command(page, 'Turn off and clear MIDI history')
  await expect(page.locator('.toast')).toHaveText('MIDI history is off. Recent events cleared.')
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 730 })
  await command(page, 'MIDI devices and mapping')
  const devices = page.getByRole('dialog', { name: 'MIDI devices' })
  await expect(devices).toContainText('MIDI history · Off')
  await devices.getByRole('button', { name: 'Keep last phrase', exact: true }).click()
  await expect(review(page)).toContainText('MIDI history is off')
  await expect(page.getByRole('checkbox', { name: 'Remember recent MIDI' })).not.toBeChecked()
  await review(page).screenshot({ path: info.outputPath('compact.png') })
  await expect.poll(() => review(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.getByRole('checkbox', { name: 'Remember recent MIDI' }).check()
  await expect(review(page)).toContainText('No recent MIDI notes')
  expect(await page.evaluate(() => window.virtualDevice.opens)).toBe(0)
  const axe = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  expect(errors).toEqual([])
})

test('Disabled inputs, learned device controls and editor previews stay out of recent performances', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'Live worklet unavailable on Windows Playwright WebKit')
  await simulatedPorts(page)
  const errors = await begin(page)
  await connect(page)
  await send(page, [0x90, 28, 33])
  await send(page, [0x80, 28, 18])
  await expect(page.locator('.recent-phrase')).toHaveAccessibleDescription('Recent MIDI available')
  await command(page, 'Turn off and clear MIDI history')
  await expect(page.locator('.recent-phrase')).toHaveAccessibleDescription('Recent MIDI history is off')
  await send(page, [0x91, 39, 102])
  await send(page, [0x81, 39, 35])
  await button(page, 'Keep last phrase').click()
  await expect(review(page)).toContainText('MIDI history is off')
  await page.getByRole('checkbox', { name: 'Remember recent MIDI' }).check()
  await page.getByRole('checkbox', { name: /MIDI device/ }).uncheck()
  await panelButton(page, 'Close').click()
  await send(page, [0x90, 62, 95])
  await send(page, [0x80, 62, 72])
  await expect(page.locator('.recent-phrase')).toHaveAccessibleDescription(
    'Recent MIDI history is on in this tab',
  )
  const row = page.locator('.key-row').filter({ has: button(page, 'Play C4') })
  await row.click({ position: { x: 180, y: 7 } })
  await saved(page)
  await page.locator('.roll-grid .note').first().click()
  await expect(page.locator('.recent-phrase')).toHaveAccessibleDescription(
    'Recent MIDI history is on in this tab',
  )
  await button(page, 'Typing piano').click()
  await page.keyboard.press('w', { delay: 100 })
  await button(page, 'Keep last phrase').click()
  await expect(review(page)).toContainText('1 note')
  await expect(review(page).locator('.phrase-roll')).toContainText('Typing keyboard')
  await review(page).locator('summary').click()
  await panelButton(page, 'Clear MIDI history').click()
  await expect(review(page)).toContainText('No recent MIDI notes')
  expect(errors).toEqual([])
})
