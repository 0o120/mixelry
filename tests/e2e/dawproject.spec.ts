import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { Project, Song } from '../../src/model'
import { Package } from '../../src/dawproject/archive'
import { inspectPcm, decodePcm } from '../../src/media/pcm'
import { readMidi } from '../../src/smf'
import { fixture, fixtureXml, title } from '../dawproject-fixture'
import { watch } from './support'
import { wave } from './signals'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'DAWproject exchange' })
const returned = process.env.MX_DAWPROJECT_RETURN
const input = (page: Page) => page.getByLabel('Choose audio or project files', { exact: true })
const projectFile = (buffer: Buffer) => ({
  name: 'Calibration.dawproject',
  mimeType: 'application/zip',
  buffer,
})
const saved = async (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
const choose = (page: Page, buffer: Buffer) =>
  page.getByLabel('Choose DAWproject file', { exact: true }).setInputFiles(projectFile(buffer))
async function open(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
}
async function palette(page: Page) {
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: 'Search commands' }).fill('DAWproject')
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toBeVisible()
}
async function file(page: Page, action: string, path?: string) {
  const pending = page.waitForEvent('download', { timeout: 30000 })
  await button(page, action).click()
  const result = await pending
  if (path) await result.saveAs(path)
  return readFileSync(await result.path())
}
async function snapshot(page: Page) {
  await button(page, 'Save portable project').click()
  const bytes = await file(page, 'Download full history')
  await page.keyboard.press('Escape')
  const project = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
  const song = project.revisions.find((r) => r.id === project.head)!.song
  return { project, song }
}

function checkSong(song: Song) {
  expect(song.tempo).toEqual([
    { tick: 0, bpm: 120 },
    { tick: 3840, bpm: 90, ramp: true },
    { tick: 7680, bpm: 110 },
  ])
  expect(song.meters).toEqual([
    { tick: 0, beats: 4, unit: 4 },
    { tick: 3840, beats: 7, unit: 8 },
  ])
  expect(song.markers[0].frame).toBe(6000)
  const [a, b, c, aux] = song.tracks
  expect(song.name).toBe(title)
  expect(a.name).toBe('Tape 44')
  expect(a.gainDb).toBeCloseTo(-6.0206, 4)
  expect(a.pan).toBe(-0.5)
  expect(a.sends[0].to).toBe(aux.id)
  expect(a.sends[0].db).toBeCloseTo(-12.0412, 4)
  expect(a.sends[0].pre).toBe(true)
  expect(a.automation[0].points.map((p) => [p.frame, p.value])).toEqual([
    [0, -0.5],
    [48000, 0.5],
  ])
  expect(a.clips[0]).toMatchObject({
    name: 'Left & right',
    start: 6000,
    length: 30000,
    offset: 11025,
    fadeIn: 960,
    fadeOut: 2400,
    muted: false,
    startTick: 240,
    lengthTicks: 1200,
  })
  expect(b.clips[0]).toMatchObject({ start: 57600, length: 30000, offset: 6000, muted: true })
  expect(b.clips[0].startTick).toBeUndefined()
  const midi = c.clips[0]
  if (midi.kind !== 'midi') throw Error('Expected MIDI.')
  expect(midi.startTick).toBe(3840)
  expect(midi.lengthTicks).toBeCloseTo(2400, 8)
  expect(
    midi.notes.map((n) => [Math.round(n.tick), Math.round(n.duration), n.pitch, n.channel, n.velocity]),
  ).toEqual([
    [0, 960, 54, 2, 127],
    [120, 480, 54, 2, 64],
  ])
  expect(midi.controllers.map((e) => [Math.round(e.tick), e.cc, e.value])).toEqual([
    [240, 11, 87],
    [1080, 11, 10],
    [1440, -1, -384],
  ])
}

test('independent DAWproject, aligned WAV and MIDI companion, original media, edit and reopen', async ({
  page,
}, info) => {
  test.setTimeout(115000)
  const errors = watch(page)
  await open(page)
  await input(page).setInputFiles(projectFile(fixture()))
  await expect(dialog(page)).toBeVisible()
  await expect(button(page, 'Open as new project')).toBeEnabled()
  await expect(dialog(page)).toContainText('Unavailable probe')
  await expect(dialog(page)).toContainText('local synthesizer')
  await expect(page.locator('.clip')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('incoming.png') })
  await button(page, 'Open as new project').click()
  await expect(dialog(page)).toHaveCount(0)
  await saved(page)
  const initial = await snapshot(page)
  checkSong(initial.song)
  expect(
    Object.values(initial.project.assets)
      .map((a) => a.rate)
      .sort(),
  ).toEqual([44100, 48000])
  await palette(page)
  await button(page, 'Export DAWproject').click()
  await expect(dialog(page)).toContainText('Instrument')
  const bytes = await file(page, 'Download DAWproject', info.outputPath('roundtrip.dawproject'))
  const archived = await Package.open(new Blob([Uint8Array.from(bytes)]))
  try {
    expect(
      Buffer.from(await (await archived.read('audio/0001.wav', 1e6)).arrayBuffer()).equals(
        wave(44100, 2, 79, 2),
      ),
    ).toBe(true)
    const xml = await archived.text('project.xml', 1e6)
    expect(xml).not.toContain('plugins/probe.bin')
    expect(xml).toContain('Left &amp; right')
  } finally {
    await archived.close()
  }
  await page.getByLabel('Include aligned WAVs and MIDI in an exchange ZIP').check()
  await page.screenshot({ path: info.outputPath('outgoing.png') })
  const bundle = await file(page, 'Download exchange ZIP', info.outputPath('backup.zip'))
  const { ZipReader, BlobReader, BlobWriter } = await import('@zip.js/zip.js/lib/zip-core-native.js')
  const zip = new ZipReader(new BlobReader(new Blob([Uint8Array.from(bundle)])), { useWebWorkers: false })
  const renders: number[] = []
  let hasMidi = false
  try {
    const entries = await zip.getEntries()
    expect(entries.some((x) => x.filename === 'Exchange report.txt')).toBe(true)
    for (const entry of entries) {
      if (entry.directory) continue
      const blob = await entry.getData(new BlobWriter(), { checkSignature: true })
      if (entry.filename.endsWith('.wav')) {
        const audio = await inspectPcm(blob)
        renders.push(audio.frames)
        expect(audio.rate).toBe(48000)
        expect(audio.bits).toBe(32)
        expect(audio.float).toBe(true)
      } else if (entry.filename.endsWith('.mid')) {
        const midi = readMidi(new Uint8Array(await blob.arrayBuffer()))
        hasMidi = midi.tracks.some((t) => t.clips.some((c) => c.kind === 'midi' && c.notes.length === 2))
      }
    }
  } finally {
    await zip.close()
  }
  expect(renders).toHaveLength(5)
  expect(new Set(renders).size).toBe(1)
  expect(hasMidi).toBe(true)
  await page.keyboard.press('Escape')
  await input(page).setInputFiles(projectFile(bytes))
  await button(page, 'Open as new project').click()
  await saved(page)
  const result = await snapshot(page)
  expect(result.project.id).not.toBe(initial.project.id)
  checkSong(result.song)
  expect(Object.keys(result.project.assets).sort()).toEqual(Object.keys(initial.project.assets).sort())
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(page.getByLabel('Project name', { exact: true })).toHaveValue(title)
  expect(errors).toEqual([])
})

test('unsafe and malformed project inputs leave the receiving revision unchanged', async ({ page }, info) => {
  const errors = watch(page)
  await open(page)
  await input(page).setInputFiles({ name: 'Original.wav', mimeType: 'audio/wav', buffer: wave(48000, 0.42) })
  await saved(page)
  const before = await snapshot(page)
  await palette(page)
  const invalid = [
    fixtureXml.replace('id="c2"', 'id="c1"'),
    fixtureXml.replace('audio/first.wav', '../first.wav'),
    fixtureXml.replace('path="audio/first.wav"', 'external="true" path="https://example.invalid/never.wav"'),
    fixtureXml.replace('<Project', '<!DOCTYPE Project [<!ENTITY instruction "untrusted">]><Project'),
    fixtureXml.replace('sampleRate="44100"', 'sampleRate="32000"'),
    fixtureXml.replace('destination="mix"', 'destination="c1"'),
    fixtureXml.replace('duration="1.25"', 'duration="NaN"'),
    fixtureXml.replace('<Arrangement', '<script>forbidden()</script><Arrangement'),
  ]
  for (const xml of invalid) {
    await choose(page, fixture(xml))
    await expect(dialog(page).getByRole('alert')).toBeVisible()
    await expect(button(page, 'Open as new project')).toHaveCount(0)
  }
  await page.setViewportSize({ width: 390, height: 740 })
  await choose(page, fixture())
  await expect(button(page, 'Open as new project')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(
    await dialog(page).evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= innerHeight,
    ),
  ).toBe(true)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1366, height: 768 })
  const after = await snapshot(page)
  expect(after.project.head).toBe(before.project.head)
  expect(after.project.id).toBe(before.project.id)
  expect(after.song).toEqual(before.song)
  expect(errors).toEqual([])
})

test('selective DAWproject merge uses the receiving clock and a single undoable edit', async ({ page }) => {
  const errors = watch(page)
  await open(page)
  await input(page).setInputFiles({ name: 'Original.wav', mimeType: 'audio/wav', buffer: wave(48000, 0.42) })
  await saved(page)
  await palette(page)
  await choose(page, fixture())
  await button(page, 'Import selected tracks').click()
  await expect(page.getByRole('dialog', { name: 'Import tracks' })).toBeVisible()
  await button(page, 'Back to exchange').click()
  await button(page, 'Import selected tracks').click()
  await page.getByRole('checkbox', { name: 'Import Tape 44' }).check()
  await button(page, 'Clips only').click()
  await button(page, 'Import selected tracks').click()
  await saved(page)
  const imported = await snapshot(page)
  expect(imported.song.tracks.some((t) => t.name === 'Tape 44')).toBe(true)
  expect(imported.song.tracks[0].name).toBe('Original')
  expect(imported.song.tempo).toEqual([{ tick: 0, bpm: 120 }])
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('nested trims, looping segments, referenced media and warped points preserve independent timeline anchors', async ({
  page,
}, info) => {
  const errors = watch(page)
  await open(page)
  const source = fixtureXml.replace(
    /<Lanes track="sourceA">[\s\S]*?<\/Lanes>/,
    [
      '<Lanes track="sourceA" timeUnit="seconds"><Clips>',
      '<Clip name="Outer" time="0.5" duration="1.25" playStart="0.25"><Lanes><Clips>',
      '<Clip name="Loop" time="0" duration="1.75" playStart="0.15" loopStart="0.15" loopEnd="0.65">',
      '<Audio id="shared" duration="2" sampleRate="44100" channels="2"><File path="audio/first.wav"/></Audio>',
      '</Clip></Clips></Lanes></Clip>',
      '<Clip name="Alias" time="2" duration="0.25" playStart="0.5" reference="shared"/>',
      '<Clip name="Variable" time="2.7" duration="0.6"><Warps contentTimeUnit="seconds">',
      '<Audio duration="2" sampleRate="44100" channels="2"><File path="audio/first.wav"/></Audio>',
      '<Warp time="0" contentTime="0.2"/><Warp time="0.25" contentTime="0.35"/><Warp time="0.6" contentTime="0.9"/>',
      '</Warps></Clip></Clips></Lanes>',
    ].join(''),
  )
  await input(page).setInputFiles(projectFile(fixture(source)))
  await expect(dialog(page)).toContainText('Loop repetitions')
  await expect(dialog(page)).toContainText('Warp markers')
  await expect(dialog(page)).toContainText('Linked clips')
  await button(page, 'Open as new project').click()
  await saved(page)
  const validate = (song: Song) => {
    const clips = song.tracks[0].clips
    expect(clips).toHaveLength(5)
    expect(clips.map((c) => [c.start, c.length, c.kind === 'audio' ? Math.round(c.offset) : -1])).toEqual([
      [24000, 12000, 17640],
      [36000, 24000, 6615],
      [60000, 24000, 6615],
      [96000, 12000, 22050],
      [129600, 28800, 8820],
    ])
    const warped = clips[4]
    if (warped.kind !== 'audio') throw Error('Expected mapped audio')
    expect(warped.warp?.map((p) => [p.frame, Math.round(p.source)])).toEqual([
      [0, 8820],
      [12000, 15435],
      [28800, 39690],
    ])
  }
  validate((await snapshot(page)).song)
  await palette(page)
  await button(page, 'Export DAWproject').click()
  const exported = await file(page, 'Download DAWproject', info.outputPath('warps.dawproject'))
  await page.keyboard.press('Escape')
  await input(page).setInputFiles(projectFile(exported))
  await button(page, 'Open as new project').click()
  await saved(page)
  validate((await snapshot(page)).song)
  expect(errors).toEqual([])
})

test('reversed content is printed once without a second gain change, then reopens as native float audio', async ({
  page,
}, info) => {
  const errors = watch(page)
  await open(page)
  const source = wave(48000, 0.6, 233, 2)
  await input(page).setInputFiles({ name: 'Calibrated.wav', mimeType: 'audio/wav', buffer: source })
  await saved(page)
  await button(page, 'Clip editor').click()
  await button(page, 'Reverse').click()
  await saved(page)
  await palette(page)
  await button(page, 'Export DAWproject').click()
  await expect(dialog(page)).toContainText('printed to Float32')
  const exported = await file(page, 'Download DAWproject', info.outputPath('reversed.dawproject'))
  const archive = await Package.open(new Blob([Uint8Array.from(exported)]))
  try {
    const waveFile = await archive.read('audio/0001.wav', 1e6)
    const { pcm } = await decodePcm(waveFile)
    expect(pcm.channels[0].length).toBe((source.length - 44) / 4)
    let peak = 0
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < pcm.channels[c].length; i++) {
        const x = source.readInt16LE(44 + 4 * (pcm.channels[c].length - 1 - i) + 2 * c) / 32768
        peak = Math.max(peak, Math.abs(x - pcm.channels[c][i]))
      }
    expect(peak).toBe(0)
  } finally {
    await archive.close()
  }
  await page.keyboard.press('Escape')
  await input(page).setInputFiles(projectFile(exported))
  await button(page, 'Open as new project').click()
  await saved(page)
  const imported = await snapshot(page)
  expect(Object.values(imported.project.assets)[0].bits).toBe(32)
  const clip = imported.song.tracks[0].clips[0]
  expect(clip.kind === 'audio' && clip.reverse).toBeFalsy()
  expect(errors).toEqual([])
})

test('cancel while the archive is being inspected leaves the current project untouched', async ({ page }) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    const read = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async function () {
      if (this.size === 65557) await new Promise((resolve) => setTimeout(resolve, 750))
      return read.call(this)
    }
  })
  await open(page)
  await input(page).setInputFiles({ name: 'Local.wav', mimeType: 'audio/wav', buffer: wave(44100, 0.25, 75) })
  await saved(page)
  const initial = await snapshot(page)
  await input(page).setInputFiles(projectFile(fixture()))
  await button(page, 'Cancel transfer').click()
  await expect(dialog(page)).toContainText('Cancelled.')
  await expect(button(page, 'Open as new project')).toHaveCount(0)
  await page.keyboard.press('Escape')
  const current = await snapshot(page)
  expect(current.project.id).toBe(initial.project.id)
  expect(current.project.head).toBe(initial.project.head)
  expect(errors).toEqual([])
})

if (returned) {
  test('independent XML and ZIP edit returns with altered MIDI, level, marker and unchanged audio handles', async ({
    page,
  }) => {
    const errors = watch(page)
    await open(page)
    await input(page).setInputFiles(projectFile(readFileSync(returned)))
    await button(page, 'Open as new project').click()
    await saved(page)
    const { song } = await snapshot(page)
    expect(song.tracks[0].gainDb).toBeCloseTo(-12.0412, 4)
    expect(song.tracks[0].clips[0]).toMatchObject({
      offset: 11025,
      start: 6000,
      length: 30000,
      startTick: 240,
      lengthTicks: 1200,
    })
    expect(song.markers[0]).toMatchObject({ name: 'External verification', frame: 6000 })
    const clip = song.tracks[2].clips[0]
    if (clip.kind !== 'midi') throw Error('Missing returned notes')
    expect(clip.notes[1].tick).toBeCloseTo(360, 8)
    expect(clip.notes[1].duration).toBeCloseTo(240, 8)
    expect(clip.controllers).toHaveLength(3)
    expect(errors).toEqual([])
  })
}
