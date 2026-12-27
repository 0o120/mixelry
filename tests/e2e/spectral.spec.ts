import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { wave } from './signals'
import { watch } from './support'
import { waveHeader } from '../../src/media/pcm'
import type { AudioClip, Project } from '../../src/model'

const RATE = 48000
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const num = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true })
const menu = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true })
const canvas = (page: Page) => page.locator('.spectral-tile canvas')
const ready = (page: Page) => expect(page.locator('.busy')).toHaveCount(0, { timeout: 20000 })
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
const idle = (page: Page) =>
  expect(page.locator('.spectrum-tool')).not.toContainText('Analyzing…', { timeout: 20000 })

/** An independent RIFF reader for the small generated fixtures. Check the
 * declared bounds and format instead of assuming any fixed PCM offset. */
function floatData(
  file: Buffer,
  channels: number,
  frames: number,
  expected?: { mask: number; stamp: number; cue: number },
) {
  expect(file.toString('ascii', 0, 4)).toBe('RIFF')
  expect(file.toString('ascii', 8, 12)).toBe('WAVE')
  const limit = file.readUInt32LE(4) + 8
  expect(limit).toBe(file.length)
  let broadcast = false,
    cue = false
  let data: Buffer | undefined,
    format = false,
    fact = false
  for (let cursor = 12; cursor < limit;) {
    expect(cursor + 8).toBeLessThanOrEqual(limit)
    const name = file.toString('ascii', cursor, cursor + 4)
    const size = file.readUInt32LE(cursor + 4),
      start = cursor + 8,
      end = start + size
    cursor = end + (size & 1)
    expect(cursor).toBeLessThanOrEqual(limit)
    if (name === 'fmt ') {
      expect(format).toBeFalsy()
      format = true
      expect(size).toBeGreaterThanOrEqual(16)
      const code = file.readUInt16LE(start)
      expect(file.readUInt16LE(start + 2)).toBe(channels)
      expect(file.readUInt32LE(start + 4)).toBe(RATE)
      expect(file.readUInt32LE(start + 8)).toBe(RATE * channels * 4)
      expect(file.readUInt16LE(start + 12)).toBe(channels * 4)
      expect(file.readUInt16LE(start + 14)).toBe(32)
      if (channels > 2) expect(code).toBe(0xfffe)
      if (code === 0xfffe) {
        expect(size).toBeGreaterThanOrEqual(40)
        expect(file.readUInt16LE(start + 16)).toBe(22)
        expect(file.readUInt16LE(start + 18)).toBe(32)
        if (expected) expect(file.readUInt32LE(start + 20)).toBe(expected.mask)
        expect(file.toString('hex', start + 24, start + 40)).toBe('0300000000001000800000aa00389b71')
      } else expect(code).toBe(3)
    } else if (name === 'bext' && expected) {
      expect(size).toBeGreaterThanOrEqual(348)
      expect(file.readBigUInt64LE(start + 338)).toBe(BigInt(expected.stamp))
      expect(file.toString('ascii', start + 256, start + 265)).toBe('Generated')
      broadcast = true
    } else if (name === 'cue ' && expected) {
      expect(size).toBeGreaterThanOrEqual(28)
      expect(file.readUInt32LE(start)).toBe(1)
      expect(file.readUInt32LE(start + 24)).toBe(expected.cue)
      cue = true
    } else if (name === 'fact') {
      expect(size).toBeGreaterThanOrEqual(4)
      expect(file.readUInt32LE(start)).toBe(frames)
      fact = true
    } else if (name === 'data') {
      expect(data).toBeUndefined()
      expect(size).toBe(channels * frames * 4)
      data = file.subarray(start, end)
    }
  }
  expect(format && fact && !!data).toBeTruthy()
  if (expected) expect(broadcast && cue).toBe(true)
  return data!
}

async function enter(page: Page, name: string, value: string) {
  await num(page, name).fill(value)
  await num(page, name).press('Enter')
}

async function open(page: Page, buffer: Buffer, edit = false) {
  await page.goto('./')
  await ready(page)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Lab.wav', mimeType: 'audio/wav', buffer })
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  if (edit) {
    await button(page, 'Clip editor').click()
    return
  }
  await button(page, 'Analysis').click()
  await expect(page.locator('small[aria-label="Spectrogram backend"]')).toHaveText('CPU', { timeout: 20000 })
}

async function session(page: Page) {
  await saved(page)
  await button(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const doc = readFileSync(await (await event).path())
  const limit = 48 + doc.readUInt32LE(12)
  const p: Project = JSON.parse(doc.toString('utf8', 48, limit)).project
  const song = p.revisions.find((revision) => revision.id === p.head)!.song
  const blobs = new Map<string, Buffer>()
  let at = limit
  for (const id of Object.keys(p.assets).sort()) {
    blobs.set(id, doc.subarray(at, at + p.assets[id].size))
    at += p.assets[id].size
  }
  expect(at).toBe(doc.length)
  return { p, song, blobs }
}

test('non-destructive repair preview, live removed-signal monitoring and complementary downloadable files', async ({
  page,
  browserName,
}, info) => {
  const errors = watch(page)
  if (browserName !== 'webkit')
    await page.addInitScript(() => {
      const Base = window.AudioWorkletNode
      class Listener extends Base {
        constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
          super(context, name, options)
          if (name !== 'mixelry.engine.1') return
          const meter = context.createAnalyser()
          meter.fftSize = 2048
          this.connect(meter)
          const output = new Float32Array(2048)
          Object.defineProperty(window, 'spectralRead', {
            value: () => {
              meter.getFloatTimeDomainData(output)
              return [750, 4500].map((freq) => {
                let r = 0,
                  q = 0
                for (let j = 0; j < output.length; j++) {
                  const angle = (2 * Math.PI * j * freq) / context.sampleRate
                  r += output[j] * Math.cos(angle)
                  q += output[j] * Math.sin(angle)
                }
                return (Math.hypot(r, q) * 2) / output.length
              })
            },
          })
        }
      }
      Object.defineProperty(window, 'AudioWorkletNode', { value: Listener })
    })
  const frames = RATE * 6
  const input = wave(RATE, 6, 35, 1)
  for (let i = 0; i < frames; i++) {
    const phase = (2 * Math.PI * i) / RATE
    input.writeInt16LE(
      Math.round(32768 * (0.22 * Math.sin(750 * phase) + 0.11 * Math.sin(4500 * phase))),
      44 + 2 * i,
    )
  }
  await open(page, input)
  const original = await session(page)
  await menu(page, 'FFT size').selectOption('1024')
  await menu(page, 'Window').selectOption('Blackman')
  await enter(page, 'Band high frequency', '1000')
  await enter(page, 'Strength', '100')
  await button(page, 'Spectral options').click()
  await menu(page, 'Spectral preview duration').selectOption('6')
  await idle(page)
  if (browserName !== 'webkit') {
    const read = () =>
      page.evaluate(
        () =>
          (globalThis as typeof globalThis & { spectralRead?: () => number[] }).spectralRead?.() ?? [0, 0],
      )
    const position = await page.locator('#clock').textContent()
    await button(page, 'Preview original audio').click()
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    await expect
      .poll(async () => {
        const [a, b] = await read()
        return a > 0.08 && b > 0.03
      })
      .toBe(true)
    const a = await read()
    await button(page, 'Preview repaired audio').click()
    await expect
      .poll(async () => {
        const [a, b] = await read()
        return a < 0.001 && b > 0.03
      })
      .toBe(true)
    const b = await read()
    await button(page, 'Listen to removed signal · Hear removed').click()
    await expect
      .poll(async () => {
        const [a, b] = await read()
        return a > 0.08 && b < 0.001
      })
      .toBe(true)
    console.log('Metered 750 / 4500 Hz amplitude', a, b, await read())
    await page.screenshot({ path: 'artifacts/spectral-' + info.project.name + '-preview.png' })
    await button(page, 'Stop repair preview').click()
    await expect(page.locator('#clock')).toHaveText(position!)
  }
  const after = await session(page)
  expect(after.p).toEqual(original.p)
  await button(page, 'Print removed signal').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  await expect(button(page, 'Mute Removed signal')).toHaveAttribute('aria-pressed', 'true')
  await saved(page)
  await button(page, 'Apply repair').click()
  await button(page, 'Cancel').click()
  await expect(page.locator('.toast')).toContainText('Cancelled')
  await expect(page.locator('.clip').first()).not.toHaveAccessibleName(/repaired/)
  await button(page, 'Apply repair').click()
  await expect(page.locator('.clip').first()).toHaveAccessibleName(/repaired/)
  const repaired = await session(page)
  const [fixed, residual] = repaired.song.tracks.map((t) => t.clips[0] as AudioClip)
  const one = floatData(repaired.blobs.get(fixed.assetId)!, 1, frames),
    two = floatData(repaired.blobs.get(residual.assetId)!, 1, frames)
  expect(one.byteLength).toBe(frames * 4)
  expect(two.byteLength).toBe(one.byteLength)
  let peak = 0
  for (let i = 0; i < frames; i++)
    peak = Math.max(
      peak,
      Math.abs(one.readFloatLE(i * 4) + two.readFloatLE(i * 4) - input.readInt16LE(44 + 2 * i) / 32768),
    )
  expect(peak).toBeLessThan(1e-7)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip').first()).not.toHaveAccessibleName(/repaired/)
  await button(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await saved(page)
  await expect(page.locator('.clip').first()).toHaveAccessibleName(/repaired/)
  expect(errors).toEqual([])
})

test('noise profile and target remain separate, with exact selection limits and persistent display settings', async ({
  page,
}, info) => {
  const errors = watch(page)
  const input = wave(RATE, 4, 42, 1)
  let seed = 1303
  for (let i = 0; i < RATE * 4; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const sample =
      (seed / 2147483648 - 1) * 0.025 + (i > 42000 ? 0.15 * Math.sin((i * 2 * Math.PI * 1200) / RATE) : 0)
    input.writeInt16LE(Math.round(32767 * sample), 44 + i * 2)
  }
  await open(page, input)
  await menu(page, 'FFT size').selectOption('1024')
  await menu(page, 'Window').selectOption('Hamming')
  await enter(page, 'Display floor', '-111')
  await menu(page, 'Repair operation').selectOption('denoise')
  await button(page, 'Spectral options').click()
  await enter(page, 'Spectral start frame', '2048')
  await enter(page, 'Spectral end frame', '22048')
  await button(page, 'Pin noise range').click()
  await expect(page.locator('.noise-range')).toBeVisible()
  await expect(page.locator('.spectral-summary')).toContainText('417 ms pinned')
  await enter(page, 'Spectral start frame', '48000')
  await enter(page, 'Spectral end frame', '120000')
  await button(page, 'All Hz · Use full audible bandwidth').click()
  await enter(page, 'Strength', '100')
  await enter(page, 'Transient protection', '96')
  await idle(page)
  await page.screenshot({ path: 'artifacts/spectral-' + info.project.name + '-noise.png' })
  await button(page, 'Apply repair').click()
  await expect(page.locator('.clip').first()).toHaveAccessibleName(/repaired/)
  const result = await session(page)
  const edited = result.song.tracks[0].clips[0] as AudioClip
  const samples = floatData(result.blobs.get(edited.assetId)!, 1, 4 * RATE)
  let outside = 0,
    raw = 0,
    clean = 0
  for (let i = 0; i < 4 * RATE; i++) {
    const a = input.readInt16LE(44 + i * 2) / 32768,
      b = samples.readFloatLE(i * 4)
    if (i < 48000 || i >= 120000) outside = Math.max(outside, Math.abs(a - b))
    else if (i >= 51000 && i < 117000) {
      const tone = 0.15 * Math.sin((i * 2 * Math.PI * 1200) / RATE)
      raw += (a - tone) ** 2
      clean += (b - tone) ** 2
    }
  }
  expect(outside).toBe(0)
  expect(10 * Math.log10(raw / clean)).toBeGreaterThan(6)
  await page.reload()
  await saved(page)
  await button(page, 'Analysis').click()
  await expect(menu(page, 'FFT size')).toHaveValue('1024')
  await expect(menu(page, 'Window')).toHaveValue('Hamming')
  await expect(num(page, 'Display floor')).toHaveValue('-111')
  await expect(menu(page, 'Repair operation')).toHaveValue('denoise')
  await expect(num(page, 'Transient protection')).toHaveValue('96')
  await expect(page.locator('.noise-range')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('mapped stereo click repair changes only the selected right source plane and retains all native channels', async ({
  page,
}) => {
  const errors = watch(page)
  const src = wave(RATE, 1, 111, 4)
  for (let i = 0; i < RATE; i++)
    for (let c = 0; c < 4; c++) {
      const level = 0.11 * Math.sin(((130 + 40 * c) * 2 * Math.PI * i) / RATE)
      src.writeInt16LE(
        Math.trunc(32767 * (level + (i >= 24000 && i < 24003 ? 0.75 : 0))),
        44 + (i * 4 + c) * 2,
      )
    }
  await open(page, src, true)
  await page.getByRole('combobox', { name: 'Channel', exact: true }).selectOption('map')
  await menu(page, 'First source channel').selectOption({ value: '3' })
  await menu(page, 'Second source channel').selectOption({ value: '2' })
  await button(page, 'Apply channel mapping').click()
  if (await page.getByRole('dialog').count()) await button(page, 'Close').click()
  await saved(page)
  await button(page, 'Analysis').click()
  await menu(page, 'Display channels').selectOption('right')
  await menu(page, 'Repair operation').selectOption('click')
  await enter(page, 'Strength', '100')
  await expect(page.locator('.spectral-summary')).toContainText('Channels 4 + 3')
  await button(page, 'Apply repair').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/repaired/)
  const result = await session(page)
  const edited = result.song.tracks[0].clips[0] as AudioClip
  expect(edited.channel).toBe(3)
  expect(edited.channelRight).toBe(2)
  expect(result.p.assets[edited.assetId].channels).toBe(4)
  const original = result.blobs.get(edited.assetId)!
  const bytes = floatData(original, 4, RATE)
  const changed: number[] = []
  for (let i = 0; i < RATE * 4; i++) {
    const after = bytes.readFloatLE(4 * i)
    if (after !== src.readInt16LE(44 + 2 * i) / 32768) changed.push(i)
  }
  console.log(
    'Four-channel float offset',
    bytes.byteOffset - original.byteOffset,
    'changed samples',
    changed.slice(0, 8),
  )
  expect(changed).toEqual([96002, 96006, 96010])
  expect(errors).toEqual([])
})

test('keyboard cursor, range, frequency and time zoom track the arrangement and stay reachable on a compact view', async ({
  page,
}) => {
  const errors = watch(page)
  await open(page, wave(44100, 3))
  const surface = page.getByRole('region', { name: 'Spectrogram editor' })
  const ruler = (await page.locator('.timeline .ruler').boundingBox())!
  const area = (await surface.boundingBox())!
  await page.mouse.move(area.x + area.width / 3, area.y + area.height / 3)
  const guide = page.locator('.timeline .spectral-guide')
  await expect(guide).toBeVisible()
  const guideAt = (await guide.boundingBox())!.x
  expect(guideAt).toBeGreaterThan(ruler.x)
  await page.mouse.move(guideAt, ruler.y + 12)
  await expect(page.locator('.cross-v')).toBeVisible()
  const pairedAt = (await page.locator('.cross-v').boundingBox())!.x
  expect(Math.abs(pairedAt - (area.x + area.width / 3))).toBeLessThan(3)
  await expect(page.locator('.cross-h')).not.toBeVisible()
  await page.mouse.move(10, 10)
  await expect(guide).not.toBeVisible()
  await surface.focus()
  await page.keyboard.press('Control+ArrowRight')
  await expect(page.locator('.spectrum-reading')).toContainText('1 fr')
  await page.keyboard.press('Shift+ArrowRight')
  await expect(page.locator('.frequency-box')).toHaveCount(1)
  await page.keyboard.press('Shift+ArrowUp')
  await expect(num(page, 'Band low frequency')).toHaveValue('1750')
  const before = await canvas(page).getAttribute('aria-label')
  await page.keyboard.press('+')
  await idle(page)
  expect(await canvas(page).getAttribute('aria-label')).not.toBe(before)
  await page.keyboard.press('Alt+=')
  await idle(page)
  await expect(num(page, 'Maximum frequency')).not.toHaveValue('20000')
  await page.keyboard.press('Escape')
  await expect(page.locator('.frequency-box')).toHaveCount(0)
  await button(page, 'Fit · Show whole clip').click()
  const audit = await new AxeBuilder({ page })
    .include('.spectrum-tool')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze()
  expect(audit.violations.map((v) => [v.id, v.nodes.map((node) => node.target)])).toEqual([])
  await page.setViewportSize({ width: 768, height: 1024 })
  await button(page, 'Spectral options').click()
  await expect(num(page, 'Spectral start frame')).toBeVisible()
  expect(errors).toEqual([])
})

test('reverse repair keeps the speaker map and Broadcast Wave origin on the exact cropped samples', async ({
  page,
  browserName,
}) => {
  const errors = watch(page)
  if (browserName !== 'webkit')
    await page.addInitScript(() => {
      const Base = window.AudioWorkletNode
      class Listener extends Base {
        constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
          super(context, name, options)
          if (name !== 'mixelry.engine.1') return
          const meter = context.createAnalyser()
          meter.fftSize = 32768
          this.connect(meter)
          const output = new Float32Array(32768)
          Object.defineProperty(window, 'removedPeak', {
            value: () => {
              meter.getFloatTimeDomainData(output)
              let peak = 0
              for (const sample of output) peak = Math.max(peak, Math.abs(sample))
              return peak
            },
          })
        }
      }
      Object.defineProperty(window, 'AudioWorkletNode', { value: Listener })
    })
  const channels = 4,
    frames = 180000,
    mask = 0x33,
    stamp = 2 ** 32 + 13
  const body = Buffer.alloc(frames * channels * 2)
  for (const first of [93997, 22000])
    for (let i = first; i < first + 3; i++)
      for (let ch = 0; ch < channels; ch++) {
        body.writeInt16LE(first === 93997 ? 26000 : 11000, (i * channels + ch) * 2)
      }
  const header = waveHeader({
    rate: RATE,
    channels,
    frames,
    bits: 16,
    channelMask: mask,
    timeReference: stamp,
    broadcast: {
      originator: 'Generated',
      originatorReference: 'UNIT001',
      description: 'Impulse test',
      originationDate: '2024-02-29',
      originationTime: '12:00:00',
    },
    cues: [
      { frame: 93999, name: 'Pulse' },
      { frame: 120000, name: 'Outside' },
    ],
  })
  await open(page, Buffer.concat([header, body]), true)
  await enter(page, 'Clip length', '96000')
  await enter(page, 'Source offset', '10000')
  await button(page, 'Reverse').click()
  await expect(button(page, 'Reverse')).toHaveAttribute('aria-pressed', 'true')
  await menu(page, 'Channel').selectOption('map')
  await menu(page, 'First source channel').selectOption({ value: '3' })
  await menu(page, 'Second source channel').selectOption({ value: '2' })
  await button(page, 'Apply channel mapping').click()
  await saved(page)
  await button(page, 'Analysis').click()
  await menu(page, 'Display channels').selectOption('right')
  await menu(page, 'Repair operation').selectOption('click')
  await enter(page, 'Strength', '100')
  await button(page, 'Spectral options').click()
  await enter(page, 'Spectral start frame', '12000')
  await enter(page, 'Spectral end frame', '12003')
  await expect(page.locator('.spectral-summary')).toContainText('Channels 4 + 3 · Reversed · right')
  if (browserName !== 'webkit') {
    const peak = () =>
      page.evaluate(
        () => (globalThis as typeof globalThis & { removedPeak?: () => number }).removedPeak?.() ?? 0,
      )
    await button(page, 'Listen to removed signal · Hear removed').click()
    await expect.poll(peak, { intervals: [20, 40, 100] }).toBeGreaterThan(0.1)
    console.log('Reversed click monitor peak', await peak())
    await button(page, 'Stop repair preview').click()
  }
  await button(page, 'Print removed signal').click()
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  await button(page, 'Apply repair').click()
  await expect(page.locator('.clip').first()).toHaveAccessibleName(/repaired/)
  const result = await session(page)
  const planes = result.song.tracks.map((track) => {
    const clip = track.clips[0] as AudioClip
    expect(clip).toMatchObject({ reverse: true, channel: 3, channelRight: 2, offset: 256, length: 96000 })
    const asset = result.p.assets[clip.assetId]
    expect(asset.metadata).toMatchObject({
      timeReference: String(stamp + 9744),
      channelMask: '0x33',
      originatorReference: 'UNIT001',
      cueFrames: '84255',
    })
    return floatData(result.blobs.get(clip.assetId)!, 4, 96512, { mask, stamp: stamp + 9744, cue: 84255 })
  })
  const changed: number[] = []
  let worst = 0
  for (let i = 0; i < 96512 * 4; i++) {
    const index = i + 9744 * 4
    const original = body.readInt16LE(index * 2) / 32768
    const fixed = planes[0].readFloatLE(4 * i)
    const removed = planes[1].readFloatLE(4 * i)
    if (fixed !== original) changed.push(index)
    worst = Math.max(worst, Math.abs(fixed + removed - original))
  }
  expect(changed).toEqual([93997 * 4 + 2, 93998 * 4 + 2, 93999 * 4 + 2])
  expect(worst).toBe(0)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip').first()).not.toHaveAccessibleName(/repaired/)
  await button(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await saved(page)
  await expect(page.locator('.clip').first()).toHaveAccessibleName(/repaired/)
  expect(errors).toEqual([])
})
