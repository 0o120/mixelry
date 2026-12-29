import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { audioClip, head, newProject, newTrack, songTemplate } from '../../src/domain'
import { decodePcm } from '../../src/media/pcm'
import { defaultPicture } from '../../src/media/video/types'
import { packProject, unpackProject } from '../../src/storage'
import { wave } from './signals'
import { watch } from './support'

const panel = (p: Page) => p.getByRole('dialog', { name: 'Dialogue and effects' })
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const action = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true })
const menu = (p: Page, name: string) => panel(p).getByRole('combobox', { name, exact: true })
const label = (p: Page, name: string) => panel(p).getByLabel(name, { exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const send = (name: string, buffer: Buffer, mimeType = 'application/octet-stream') => ({
  name,
  buffer,
  mimeType,
})
const format = (second: number) => '01:00:' + String(second).padStart(2, '0') + ';00'
const sheet = [
  'ID,Actor,Character,Text,In,Out',
  ...Array.from({ length: 20 }, (_, i) =>
    [
      'L' + (i + 1),
      i % 2 ? 'Jai' : 'Lina',
      i % 2 ? 'Pilot' : 'Guide',
      '"Generated line ' + (i + 1) + ', check"',
      format(i * 2 + 1),
      format(i * 2 + 2),
    ].join(','),
  ),
].join('\r\n')
const prompt = 'Dialogue and effects'

async function open(page: Page) {
  await page.keyboard.press('Control+k')
  const search = page.getByRole('searchbox', { name: 'Search commands' })
  await search.fill(prompt)
  await search.press('Enter')
  await expect(panel(page)).toBeVisible()
}

async function start(page: Page) {
  const errors = watch(page)
  const s = songTemplate('Spotting test')
  s.loopEnabled = true
  s.loop = { start: 0, end: 10000 }
  s.pictureRate = 30000 / 1001
  s.picture = [
    {
      ...defaultPicture,
      id: 'slate',
      name: 'Slate',
      text: 'STAGE 1',
      start: 0,
      length: 2000000,
      kind: 'title',
      offset: 0,
      size: 0.12,
      color: '#f2f6ff',
      background: '#17364b',
    },
  ]
  const guide = newTrack('audio', 'Guide signal')
  const impact = newTrack('audio', 'Impact')
  guide.id = 'guide'
  const bytes = wave(48000, 3)
  bytes.fill(0, 44)
  for (const i of [12000, 48048 + 4800]) {
    for (let j = 0; j < 24; j++) {
      bytes.writeInt16LE(16384, 44 + (i + j) * 4)
      bytes.writeInt16LE(-8192, 46 + (i + j) * 4)
    }
  }
  const hash = createHash('sha256').update(bytes).digest('hex')
  const source = {
    id: hash,
    name: 'Synthetic.wav',
    size: bytes.length,
    rate: 48000,
    channels: 2,
    frames: 144000,
    bits: 16,
    codec: 'WAV',
  }
  guide.clips = [audioClip(source)]
  impact.clips = [
    {
      ...audioClip(source),
      name: 'Impact trimmed',
      id: 'impact',
      offset: 9600,
      start: 192000,
      length: 24000,
    },
  ]
  s.tracks = [guide, impact]
  const p = newProject(s)
  p.assets[hash] = source
  const file = await packProject(p, new Map([[hash, new Blob([new Uint8Array(bytes)])]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles(send('Generated.mixelry', Buffer.from(await file.arrayBuffer())))
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  await open(page)
  return errors
}

async function table(page: Page) {
  await expect(menu(page, 'Timecode rate')).toHaveValue('29.97')
  await label(page, 'Drop-frame timecode').check()
  await label(page, 'Timecode at zero').fill('01:00:00;00')
  await label(page, 'Dialogue table file').setInputFiles(send('Lines.csv', Buffer.from(sheet), 'text/csv'))
  await action(page, 'Import lines').click()
  await expect(panel(page).locator('.adr-line')).toHaveCount(20)
  await expect(panel(page).locator('.adr-tc')).toHaveText('01:00:01;00')
}
async function readDownload(page: Page, name: string) {
  const pending = page.waitForEvent('download')
  await button(page, name).click()
  const file = await pending
  return new Blob([new Uint8Array(readFileSync(await file.path()))])
}
async function archive(page: Page) {
  await action(page, 'Close').click()
  await saved(page)
  await button(page, 'Save portable project').click()
  return await unpackProject(await readDownload(page, 'Download full history'))
}
async function audit(page: Page) {
  const review = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(review.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
}

test('Import 20 lines, resume by actor after reload, rate two takes, print isolated BWF and place a trimmed effect', async ({
  page,
}, info) => {
  const errors = await start(page)
  await audit(page)
  await label(page, 'Dialogue table').fill(sheet)
  await action(page, 'Import lines').click()
  await expect(panel(page).getByRole('alert')).toContainText('semicolon')
  await table(page)
  await menu(page, 'Actor').selectOption('Jai')
  await expect(panel(page).locator('.adr-line')).toHaveCount(10)
  await action(page, 'Next line').click()
  await expect(panel(page).locator('.adr-script')).toContainText('Generated line 4, check')
  await expect(panel(page).locator('.adr-tc')).toHaveText('01:00:07;00')
  const bytes = wave(48000, 2)
  bytes.fill(0, 44)
  bytes.writeInt16LE(8192, 44 + 96 * 4)
  bytes.writeInt16LE(-16384, 46 + 96 * 4)
  await label(page, 'Dialogue audio file').setInputFiles(send('First.wav', bytes))
  await menu(page, 'Rate take 1').selectOption('3')
  bytes.writeInt16LE(-24576, 44 + 96 * 4)
  await label(page, 'Dialogue audio file').setInputFiles(send('Second.wav', bytes))
  await menu(page, 'Rate take 2').selectOption('5')
  await action(page, 'Approve take 1').click()
  await action(page, 'Approve take 2').click()
  await expect(panel(page)).toContainText('1 / 20 approved')
  await expect(action(page, 'Revoke take 2')).toHaveAttribute('aria-pressed', 'true')
  await audit(page)
  await page.screenshot({ path: info.outputPath('dialogue.png') })
  await action(page, 'Close').click()
  await saved(page)
  await button(page, 'Undo').click()
  await open(page)
  await expect(action(page, 'Revoke take 1')).toBeVisible()
  await action(page, 'Close').click()
  await button(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await expect(page.locator('.busy')).toHaveCount(0)
  await saved(page)
  await open(page)
  await expect(menu(page, 'Actor')).toHaveValue('Jai')
  await expect(panel(page).locator('.adr-script')).toContainText('Generated line 4, check')
  await expect(menu(page, 'Rate take 2')).toHaveValue('5')
  await expect(action(page, 'Revoke take 2')).toBeVisible()
  const result = await decodePcm(await readDownload(page, 'Print approved BWF'))
  expect(result.metadata?.timeReference).toBe(String(172799827 + 7 * 48048))
  expect(result.pcm.channels[0].length).toBe(48048)
  expect(result.pcm.channels[0].filter((v) => v !== 0)).toEqual(Float32Array.from([-0.75]))
  expect(result.pcm.channels[1].filter((v) => v !== 0)).toEqual(Float32Array.from([-0.5]))
  const report = await readDownload(page, 'Export report')
  expect((await report.text()).split('\r\n').filter(Boolean)).toHaveLength(21)
  await action(page, 'Spot effects').click()
  await menu(page, 'Effect clip').selectOption('impact')
  await label(page, 'Effect target timecode').fill('01:00:02;00')
  await label(page, 'Source sync sample').fill('12000')
  await action(page, 'Place effect').click()
  await expect(panel(page)).toContainText('In sync')
  await audit(page)
  await page.screenshot({ path: info.outputPath('spot.png') })
  const { project } = await archive(page)
  const song = head(project).song
  expect(song.adr?.lines).toHaveLength(20)
  expect(song.adr?.lines[3].takes.map((t) => t.rating)).toEqual([3, 5])
  expect(song.adr?.lines[3].approved).toBe(song.adr?.lines[3].takes[1].id)
  expect(song.adr?.spots?.[0]).toMatchObject({ clipId: 'impact', frame: 96096, source: 12000 })
  expect(song.tracks[1].clips[0].start).toBe(96096 - 2400)
  expect(song.tracks[2].clips.map((c) => c.start)).toEqual([336336, 336336])
  expect(song.tracks[2].clips.map((c) => c.muted)).toEqual([true, false])
  expect(errors).toEqual([])
})

test('Worklet rehearsal and actual internal punch shut off the loop and visual countdown before a sample-accurate dialogue print', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'This Windows WebKit build has no working live AudioWorklet.')
  const errors = await start(page)
  await table(page)
  await menu(page, 'Countdown').selectOption('1')
  await action(page, 'Rehearse').click()
  await expect(panel(page).locator('.adr-count')).toHaveText('1')
  await page.screenshot({ path: info.outputPath('streamer.png') })
  await expect(panel(page).locator('.adr-count')).toHaveText('GO')
  await expect(action(page, 'Rehearse')).toBeEnabled()
  await menu(page, 'Line input').selectOption('guide')
  await action(page, 'Record internal take').click()
  await expect(panel(page).locator('.adr-count')).toHaveText('1')
  await expect(panel(page).locator('.adr-count')).toHaveText('REC')
  await expect(action(page, 'Approve take 1')).toBeEnabled()
  await action(page, 'Approve take 1').click()
  await action(page, 'Listen to take 1').click()
  await expect(panel(page)).toContainText('Listening to take 1')
  await expect(action(page, 'Rehearse')).toBeEnabled()
  const result = await decodePcm(await readDownload(page, 'Print approved BWF'))
  expect(result.metadata?.timeReference).toBe(String(172799827 + 48048))
  const left = result.pcm.channels[0]
  expect(left.length).toBe(48048)
  const indices: number[] = []
  left.forEach((v, i) => {
    if (Math.abs(v) > 1e-5) indices.push(i)
  })
  expect(indices.length).toBeGreaterThan(10)
  expect(Math.abs(indices[0] - 4800)).toBeLessThanOrEqual(100)
  expect(indices.at(-1)!).toBeLessThan(4930)
  const { project } = await archive(page)
  const song = head(project).song
  expect(song.loopEnabled).toBe(true)
  expect(song.loop).toEqual({ start: 0, end: 10000 })
  expect(song.tracks[2].clips[0]).toMatchObject({ start: 48048, muted: false })
  expect(song.adr?.lines[0].takes).toHaveLength(1)
  expect(project.revisions.filter((r) => r.label === 'Record dialogue take')).toHaveLength(1)
  const source = project.assets[song.adr!.lines[0].takes[0].assetId]
  if (source.rate === 48000) {
    expect(indices[0]).toBe(4800)
    expect(indices.at(-1)).toBe(4823)
    expect(source.frames).toBe(48048)
  }
  expect(errors).toEqual([])
})

test('A zero-time first cue uses cancellable silent pre-roll without opening a device or publishing an empty take', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName === 'webkit', 'This Windows WebKit build has no working live AudioWorklet.')
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        throw Error('Unexpected input request')
      },
    })
  })
  const errors = await start(page)
  await action(page, 'Write a line').click()
  await label(page, 'Line ID').fill('A1')
  await label(page, 'Character').fill('Pilot')
  await label(page, 'Line text').fill('Synthetic dry cue')
  await label(page, 'Line in').fill('00:00:00:00')
  await label(page, 'Line out').fill('00:00:01:00')
  await action(page, 'Add line').click()
  await menu(page, 'Line input').selectOption('guide')
  await menu(page, 'Countdown').selectOption('3')
  await action(page, 'Record internal take').click()
  await expect(panel(page).locator('.adr-count')).toHaveText('3')
  await action(page, 'Stop recording').click()
  await expect(action(page, 'Record internal take')).toBeEnabled()
  await expect(panel(page)).toContainText('Takes · 0')
  await page.setViewportSize({ width: 375, height: 800 })
  await page.screenshot({ path: info.outputPath('compact.png') })
  expect(await panel(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const { project } = await archive(page)
  expect(head(project).song.adr?.lines[0].takes).toEqual([])
  expect(project.revisions.filter((r) => r.label === 'Record dialogue take')).toHaveLength(0)
  expect(errors).toEqual([])
})

test('Rehearse all 20 lines in order without recording, opening a device or committing preview revisions', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chrome', 'Dedicated full cue sheet traversal on Chrome.')
  test.setTimeout(130000)
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        throw Error('Unexpected input request')
      },
    })
  })
  const errors = await start(page)
  await table(page)
  await menu(page, 'Countdown').selectOption('0')
  for (let i = 0; i < 20; i++) {
    await expect(panel(page).locator('.adr-tc')).toHaveText(format(2 * i + 1))
    await expect(panel(page).locator('.adr-script')).toContainText('Generated line ' + (i + 1) + ', check')
    await action(page, 'Rehearse').click()
    await expect(panel(page).locator('.adr-count')).toHaveText('GO')
    await expect(action(page, 'Rehearse')).toBeEnabled()
    if (i !== 19) await action(page, 'Next line').click()
  }
  const { project } = await archive(page)
  expect(project.revisions).toHaveLength(2)
  expect(head(project).song.adr?.lines.every((l) => !l.takes.length)).toBe(true)
  expect(errors).toEqual([])
})

test('A synthetic input is released after publication and mapped to an exact dry mono take', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'This Windows WebKit build has no working live AudioWorklet.')
  await page.addInitScript(() => {
    const state = { requests: 0, tracks: [] as MediaStreamTrack[], contexts: [] as AudioContext[] }
    Object.assign(window, { mockDialogue: state })
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async (options: MediaStreamConstraints) => {
        if (!options.audio || options.video) throw Error('Only synthetic audio is available.')
        state.requests++
        const ctx = new AudioContext()
        state.contexts.push(ctx)
        const source = ctx.createOscillator(),
          volume = ctx.createGain(),
          out = ctx.createMediaStreamDestination()
        source.frequency.value = 743
        volume.gain.value = 0.095
        source.connect(volume).connect(out)
        source.start()
        await ctx.resume()
        state.tracks.push(...out.stream.getAudioTracks())
        return out.stream
      },
    })
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => [] })
  })
  const errors = await start(page)
  await table(page)
  await menu(page, 'Countdown').selectOption('0')
  await menu(page, 'Input channels').selectOption('0')
  await action(page, 'Record microphone take').click()
  await expect(action(page, 'Approve take 1')).toBeEnabled()
  const stopped = await page.evaluate(async () => {
    const state = (
      window as Window & {
        mockDialogue?: { requests: number; tracks: MediaStreamTrack[]; contexts: AudioContext[] }
      }
    ).mockDialogue!
    const result = { requests: state.requests, state: state.tracks.map((t) => t.readyState) }
    await Promise.all(state.contexts.map((c) => c.close()))
    return result
  })
  expect(stopped).toEqual({ requests: 1, state: ['ended'] })
  const { project, blobs } = await archive(page)
  const song = head(project).song
  const line = song.adr!.lines[0]
  expect(line.approved).toBeUndefined()
  const take = line.takes[0]
  expect(project.assets[take.assetId].metadata?.path).toBe('Device')
  expect(song.tracks[2].clips[0]).toMatchObject({ start: 48048, muted: true, channel: 0 })
  const dry = await decodePcm(blobs.get(take.assetId)!)
  expect(dry.pcm.channels[0].some((x) => Math.abs(x) > 0.05)).toBe(true)
  expect(errors).toEqual([])
})
