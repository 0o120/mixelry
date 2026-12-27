import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { watch } from './support'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const number = (p: Page, name: string) => p.getByRole('spinbutton', { name, exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const chooser = (p: Page) => p.getByLabel('Choose audio or project files', { exact: true })
const clock = 0xe728
const header = Buffer.from('MThd', 'ascii')
const signals = [
  [100, 0xb2, 0, 1],
  [100, 0xb2, 32, 4],
  [100, 0xc2, 8],
  [250, 0x92, 60, 81],
  [250, 0xa2, 60, 75],
  [250, 0xd2, 47],
  [250, 0xe2, 0, 0],
  [500, 0x92, 60, 77],
  [500, 0x82, 60, 71],
  [500, 0xb2, 64, 127],
  [500, 0xe2, 127, 127],
  [750, 0x92, 60, 0],
  [800, 0x92, 60, 48],
  [800, 0x82, 60, 16],
  [900, 0xb2, 64, 0],
]
function track(events: number[][]) {
  const bytes: number[] = []
  let time = 0
  for (const [at, ...message] of events) {
    const delta = at - time
    if (delta >= 128) bytes.push(128 | (delta >> 7))
    bytes.push(delta & 127, ...message)
    time = at
  }
  const prefix = Buffer.alloc(8)
  prefix.write('MTrk', 0)
  prefix.writeUInt32BE(bytes.length, 4)
  return Buffer.concat([prefix, Buffer.from(bytes)])
}
function fixture(division = clock) {
  const conductor = track([
    [0, 255, 3, 5, ...Buffer.from('Pulse')],
    [0, 255, 84, 5, 33, 2, 3, 4, 5],
    [0, 255, 81, 3, 7, 161, 32],
    [0, 255, 88, 4, 5, 3, 36, 12],
    [500, 255, 81, 3, 15, 66, 64],
    [625, 255, 89, 2, 253, 1],
    [750, 255, 7, 3, ...Buffer.from('Cue')],
    [1200, 255, 47, 0],
  ])
  const events = signals.map((ev) => ev.slice())
  events[1] = [100, 32, 4]
  const performance = track([[0, 255, 3, 5, ...Buffer.from('Probe')], ...events, [1000, 255, 47, 0]])
  const buffer = Buffer.concat([
    header,
    Buffer.from([0, 0, 0, 6, 0, 1, 0, 2, division >> 8, division & 255]),
    conductor,
    performance,
  ])
  return { name: 'Frame probe.mid', mimeType: 'audio/midi', buffer }
}

// Read absolute SMF timestamps and bytes directly from the downloaded
// file. This oracle never calls the application's MIDI reader or router.
function packets(file: Buffer) {
  expect(file.subarray(0, 4)).toEqual(header)
  const tracks = file.readUInt16BE(10)
  const out: number[][] = []
  let p = 14
  const variable = () => {
    let value = 0
    for (let i = 0; i < 4; i++) {
      const next = file.readUInt8(p++)
      value = 128 * value + (next & 127)
      if (next < 128) return value
    }
    throw Error('Invalid generated VLQ')
  }
  for (let n = 0; n < tracks; n++) {
    expect(file.toString('ascii', p, p + 4)).toBe('MTrk')
    const end = p + 8 + file.readUInt32BE(p + 4)
    p += 8
    let time = 0,
      running = 0
    while (p < end) {
      time += variable()
      let status = file.readUInt8(p++)
      if (status < 128) {
        p--
        status = running
      }
      if (status === 255) {
        const meta = file.readUInt8(p++),
          length = variable()
        out.push([time, status, meta, ...file.subarray(p, p + length)])
        p += length
        running = 0
      } else {
        if (status < 128 || status >= 240) throw Error('Expected an ordinary channel message')
        running = status
        const length = [12, 13].includes(status >> 4) ? 1 : 2
        out.push([time, status, ...file.subarray(p, p + length)])
        p += length
      }
    }
    expect(p).toBe(end)
  }
  expect(p).toBe(file.length)
  return {
    division: file.readUInt16BE(12),
    format: file.readUInt16BE(8),
    data: out.filter((e) => e[1] !== 255),
    meta: out.filter((e) => e[1] === 255),
  }
}

async function download(page: Page, single = false) {
  const wait = page.waitForEvent('download')
  if (single) {
    await page.keyboard.press('Control+k')
    const query = page.getByRole('searchbox', { name: 'Search commands' })
    await query.fill('export type 0 MIDI')
    await query.press('Enter')
  } else await button(page, 'Export MIDI').click()
  const file = await wait
  expect(file.suggestedFilename()).toMatch(/\.mid$/)
  return packets(readFileSync(await file.path()))
}
async function prepare(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
}

test('SMPTE clock, tied channel order, note releases and conductor metadata survive piano edits, reload and both download layouts', async ({
  page,
}, info) => {
  const errors = watch(page)
  await prepare(page)
  await chooser(page).setInputFiles(fixture())
  await expect(page.locator('.note')).toHaveCount(3)
  await expect(page.locator('.meter-signature')).toHaveText('5/8')
  await expect(page.locator('.note').first()).toHaveAccessibleName(/tick 480, velocity 81/)
  await saved(page)
  const initial = await download(page)
  expect(initial.format).toBe(1)
  expect(initial.division).toBe(clock)
  expect(initial.data).toEqual(signals)
  expect(initial.meta).toContainEqual([0, 255, 84, 33, 2, 3, 4, 5])
  expect(initial.meta).toContainEqual([0, 255, 88, 5, 3, 36, 12])
  expect(initial.meta).toContainEqual([500, 255, 81, 15, 66, 64])
  expect(initial.meta).toContainEqual([625, 255, 89, 253, 1])
  expect(initial.meta).toContainEqual([750, 255, 7, ...Buffer.from('Cue')])
  expect(initial.meta).toContainEqual([1200, 255, 47])
  const instant = page.getByRole('button', { name: /note, tick 1248, velocity 48/ })
  await instant.click()
  await button(page, 'More note tools').click()
  const length = number(page, 'Note length in ticks')
  await length.fill('48')
  await length.press('Enter')
  await saved(page)
  const edited = await download(page)
  expect(edited.data).toContainEqual([850, 0x82, 60, 16])
  await button(page, 'Undo').click()
  await saved(page)
  await page.screenshot({ path: 'artifacts/smf-' + info.project.name + '-pulses.png' })
  await page.reload()
  await saved(page)
  const flat = await download(page, true)
  expect(flat.format).toBe(0)
  expect(flat.division).toBe(clock)
  expect(flat.data).toEqual(signals)
  expect(flat.meta).toContainEqual([1200, 255, 47])
  expect(errors).toEqual([])
})

test('a malformed timecode leaves the project unchanged, and valid clock data inserted at 90 BPM retains absolute spacing', async ({
  page,
}) => {
  const errors = watch(page)
  await prepare(page)
  await button(page, 'Add instrument track').click()
  const bpm = number(page, 'Tempo BPM')
  await bpm.fill('90')
  await bpm.press('Enter')
  await saved(page)
  await chooser(page).setInputFiles(fixture(0xe700))
  await expect(page.getByRole('alert')).toContainText('SMPTE')
  await button(page, 'Dismiss').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.note')).toHaveCount(0)
  await chooser(page).setInputFiles(fixture())
  await expect(page.locator('.clip')).toHaveCount(2)
  await expect(page.locator('.note')).toHaveCount(3)
  await expect(page.locator('.note').first()).toHaveAccessibleName(/tick 360, velocity 81/)
  await expect(bpm).toHaveValue('90')
  const file = await download(page)
  expect(file.division).toBe(960)
  expect(file.data).toEqual(signals.map(([ms, ...data]) => [Math.round(ms * 1.44), ...data]))
  expect(file.meta.some((event) => event[2] === 84)).toBeFalsy()
  expect(file.meta).toContainEqual([1080, 255, 7, ...Buffer.from('Cue')])
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await button(page, 'Redo').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  expect(errors).toEqual([])
})
