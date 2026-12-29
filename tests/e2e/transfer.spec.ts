import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { audioClip, fx, head, newProject, newTrack, songTemplate } from '../../src/domain'
import { pack, unpack } from '../../src/storage/archive'
import { hashBlob } from '../../src/storage/hash'
import { decodeDownload, wave } from './signals'
import { watch } from './support'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const field = (p: Page, name: string) => p.getByLabel(name, { exact: true })

async function fixture(role: 'donor' | 'receiver') {
  const song = songTemplate(role === 'receiver' ? 'Tracking mix' : 'Revised session')
  const src = newTrack('audio', role === 'receiver' ? 'Lead' : 'New take')
  const data = wave(48000, 1, role === 'receiver' ? 88 : 93)
  const file = new Blob([Uint8Array.from(data)])
  const asset = {
    id: await hashBlob(file),
    name: 'Mono pair.wav',
    rate: 48000,
    frames: 48000,
    size: file.size,
    channels: 2,
    codec: 'WAV',
  }
  src.clips = [audioClip(asset)]
  const blobs = new Map([[asset.id, file]])
  const p = newProject(song)
  p.assets[asset.id] = asset
  if (role === 'receiver') {
    src.automation = [
      {
        param: 'gainDb',
        points: [
          { frame: 0, value: -6, curve: 0 },
          { frame: 48000, value: -6, curve: 0 },
        ],
      },
    ]
    src.effects = [{ ...fx('compressor'), enabled: false }]
    src.pan = 0
    song.tracks = [src]
  } else {
    song.tempo[0].bpm = 100
    const room = newTrack('return', 'Chamber')
    const key = newTrack('audio', 'Sidechain')
    const other = newTrack('audio', 'Ignored')
    const material = new Blob([Uint8Array.from(wave(44100, 1, 27))])
    const dep = {
      ...asset,
      name: 'Key.wav',
      rate: 44100,
      frames: 44100,
      id: await hashBlob(material),
      size: material.size,
    }
    blobs.set(dep.id, material)
    p.assets[dep.id] = dep
    const ignored = new Blob([Uint8Array.from(wave(48000, 1, 108))])
    const drop = { ...asset, name: 'Skip.wav', id: await hashBlob(ignored) }
    blobs.set(drop.id, ignored)
    p.assets[drop.id] = drop
    other.clips = [audioClip(drop)]
    key.clips = [audioClip(dep)]
    src.sends = [{ to: room.id, db: -12, pre: false }]
    other.sends = [{ to: room.id, db: -12, pre: false }]
    src.effects = [{ ...fx('compressor'), sidechain: key.id }]
    src.gainDb = -9
    song.tracks = [src, key, room, other]
  }
  const buffer = Buffer.from(await (await pack(p, blobs, true)).arrayBuffer())
  return { data, p, asset, input: { name: role + '.mixelry', mimeType: 'application/octet-stream', buffer } }
}
async function collect(page: Page) {
  await btn(page, 'Save portable project').click()
  const wait = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  return unpack(new Blob([Uint8Array.from(readFileSync(await (await wait).path()))]))
}
async function open(page: Page) {
  const errors = watch(page)
  const receiver = await fixture('receiver')
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(receiver.input)
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Project menu').click()
  await btn(page, 'Import tracks').click()
  await expect(page.getByRole('dialog', { name: 'Import tracks' })).toBeVisible()
  return { errors, receiver, donor: await fixture('donor') }
}
test('replace the active vocal while keeping destination rides, processing, playlist history and an exact undo', async ({
  page,
}, info) => {
  const { errors, donor, receiver } = await open(page)
  await field(page, 'Source project for track import').setInputFiles(donor.input)
  await field(page, 'Import New take').check()
  await expect(page.getByText(/2 required tracks/)).toBeVisible()
  await expect(page.getByText(/44.1 kHz/).first()).toBeVisible()
  await page.screenshot({ path: info.outputPath('dependencies.png') })
  const destination = field(page, 'Destination for New take')
  await destination.selectOption(head(receiver.p).song.tracks[0].id)
  await btn(page, 'Clips only').click()
  await expect(page.getByText(/1 new file · 0 reused · 0 required tracks/)).toBeVisible()
  await expect(page.getByText(/retained on its track as a playlist/)).toBeVisible()
  await page.screenshot({ path: info.outputPath('transfer.png') })
  await btn(page, 'Import selected tracks').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const saved = await collect(page)
  const incoming = head(saved.project)
  expect(incoming.label).toBe('Import tracks')
  const t = incoming.song.tracks[0]
  const prior = head(receiver.p).song.tracks[0]
  expect(t.automation).toEqual(prior.automation)
  expect(t.effects).toEqual(prior.effects)
  expect(t.id).toBe(prior.id)
  expect(t.clips[0]).toMatchObject({ assetId: donor.asset.id })
  expect(t.playlists?.[0].clips).toEqual(prior.clips)
  expect(saved.blobs.size).toBe(2)
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const wait = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const path = info.outputPath('revised.wav')
  await (await wait).saveAs(path)
  const { samples, frames } = decodeDownload(path)
  expect(frames).toBe(48000)
  let worst = 0
  for (let i = 0; i < samples.length; i++)
    worst = Math.max(
      worst,
      Math.abs(samples[i] - (donor.data.readInt16LE(44 + i * 2) / 32768) * Math.pow(10, -6 / 20)),
    )
  expect(worst).toBeLessThan(1e-7)
  await btn(page, 'Done').click()
  await btn(page, 'Undo').click()
  const undone = await collect(page)
  expect(undone.project.head).toBe(incoming.parent)
  expect(head(undone.project).song.tracks[0]).toEqual(prior)
  await btn(page, 'Redo').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  const restored = await collect(page)
  expect(head(restored.project).song.tracks).toEqual(incoming.song.tracks)
  expect(errors).toEqual([])
})
test('reject a damaged source, preview on compact layout and copy only selected routes from a local file', async ({
  page,
}, info) => {
  const { errors, donor } = await open(page)
  const altered = Buffer.from(donor.input.buffer)
  altered[altered.length - 7] ^= 1
  await field(page, 'Source project for track import').setInputFiles({ ...donor.input, buffer: altered })
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.locator('.clip')).toHaveCount(1)
  await field(page, 'Source project for track import').setInputFiles(donor.input)
  await field(page, 'Import New take').check()
  await page.setViewportSize({ width: 390, height: 760 })
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(
    await page.locator('.dialog-content').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await btn(page, 'Import selected tracks').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.setViewportSize({ width: 1366, height: 768 })
  const result = await collect(page)
  const s = head(result.project).song
  expect(s.tracks.map((t) => t.name)).toEqual(['Lead', 'New take', 'Sidechain', 'Chamber'])
  expect(s.tracks[1].effects[0].sidechain).toBe(s.tracks[2].id)
  expect(s.tracks[1].sends[0].to).toBe(s.tracks[3].id)
  expect(s.tracks[3].id).not.toBe(head(donor.p).song.tracks[2].id)
  expect(s.tempo[0].bpm).toBe(120)
  expect(result.blobs.size).toBe(3)
  expect(Object.values(result.project.assets).every((a) => a.name !== 'Skip.wav')).toBe(true)
  expect(errors).toEqual([])
})
