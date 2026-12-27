import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { watch } from './support'
import { decodeDownload } from './signals'
import { waveHeader } from '../../src/media/pcm'
import type { Project } from '../../src/model'
import { head } from '../../src/domain'
import { validateProject } from '../../src/storage/validate'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const input = (p: Page) => p.locator('input[aria-label="Choose audio or project files"]')

function six() {
  const frames = 48000,
    channels = 6,
    rate = 48000,
    stride = 12
  const bytes = Buffer.alloc(68 + frames * stride)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(40, 16)
  bytes.writeUInt16LE(0xfffe, 20)
  bytes.writeUInt16LE(channels, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * stride, 28)
  bytes.writeUInt16LE(stride, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.writeUInt16LE(22, 36)
  bytes.writeUInt16LE(16, 38)
  bytes.writeUInt32LE(63, 40)
  Buffer.from('0100000000001000800000aa00389b71', 'hex').copy(bytes, 44)
  bytes.write('data', 60)
  bytes.writeUInt32LE(frames * stride, 64)
  for (let ch = 0; ch < channels; ch++)
    bytes.writeInt16LE((ch + 1) * 3000, 68 + stride * (4000 + ch * 5000) + 2 * ch)
  return { name: 'Six.wav', mimeType: 'audio/wav', buffer: bytes }
}
function bwf(name: string, rate: number, stamp: number) {
  const data = Buffer.alloc(rate * 2)
  data.writeInt16LE(20000, 1234 * 2)
  const header = waveHeader({
    rate,
    channels: 1,
    frames: rate,
    bits: 16,
    timeReference: stamp,
    cues: [
      { name: 'In', frame: rate / 4 },
      { name: 'Body', frame: rate / 2, end: rate * 0.75 },
    ],
  })
  return { name, mimeType: 'audio/wav', buffer: Buffer.concat([header, data]) }
}
async function portable(p: Page) {
  await btn(p, 'Save portable project').click()
  const event = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const { project } = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))) as {
    project: Project
  }
  validateProject(project)
  return project
}
test('select a nonadjacent stereo pair, extract six muted tracks and null the independent channel codes after reload', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await input(page).setInputFiles(six())
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Clip editor').click()
  await btn(page, 'Source details').click()
  const left = page.getByLabel('First source channel'),
    right = page.getByLabel('Second source channel')
  await expect(left.locator('option').nth(4)).toContainText('Back left')
  await left.selectOption('4')
  await right.selectOption('4')
  await expect(btn(page, 'Apply channel mapping')).toBeDisabled()
  await right.selectOption('1')
  await btn(page, 'Apply channel mapping').click()
  await btn(page, 'Source details').click()
  await btn(page, 'Extract mono tracks').click()
  const project = await portable(page)
  const tracks = head(project).song.tracks
  expect(tracks).toHaveLength(7)
  expect(tracks.slice(1).every((t) => t.muted)).toBeTruthy()
  expect(Object.keys(project.assets)).toHaveLength(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip').first()).toBeVisible()
  await btn(page, 'Export').click()
  await page.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const event = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const target = info.outputPath('mapped.wav')
  await (await event).saveAs(target)
  const { samples, frames } = decodeDownload(target)
  expect(frames).toBe(48000)
  expect(samples[24000 * 2]).toBe(15000 / 32768)
  expect(samples[9000 * 2 + 1]).toBe(6000 / 32768)
  expect(samples.filter((v) => v !== 0)).toHaveLength(2)
  expect(errors).toEqual([])
})
test('broadcast wave cues and two-rate timestamp grouping undo independently and survive portable save', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await input(page).setInputFiles([bwf('Boom.wav', 44100, 441000), bwf('Room.wav', 48000, 504000)])
  await expect(page.locator('.clip')).toHaveCount(2)
  await btn(page, 'Clip editor').click()
  await btn(page, 'Source details').click()
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-broadcast.png' })
  await btn(page, 'Import embedded cues').click()
  await expect(page.locator('.marker')).toHaveCount(2)
  await page.keyboard.press('Control+a')
  await btn(page, 'Source details').click()
  await btn(page, 'Place by BWF timestamp').click()
  await expect(page.locator('.clip').last()).toHaveAccessibleName(/24000 to 72000/)
  await btn(page, 'Undo').click()
  await expect(page.locator('.clip').last()).toHaveAccessibleName(/0 to 48000/)
  await expect(page.locator('.marker')).toHaveCount(2)
  await btn(page, 'Redo').click()
  const project = await portable(page)
  const song = head(project).song
  expect(song.tracks.map((t) => t.clips[0].start)).toEqual([0, 24000])
  expect(song.markers.map((m) => [m.frame, m.end])).toEqual([
    [12000, undefined],
    [24000, 36000],
  ])
  expect(errors).toEqual([])
})
