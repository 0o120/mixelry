import { test, expect, type Page, type TestInfo, type Locator } from '@playwright/test'
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js/lib/zip-core-native.js'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { head } from '../../src/domain'
import type { Project } from '../../src/model'
import { watch } from './support'
import { decodeDownload, signalFile } from './signals'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const field = (p: Page, name: string) => p.getByRole('spinbutton', { name, exact: true })
const pick = (p: Page, name: string) => p.getByRole('combobox', { name, exact: true })
async function number(p: Page, name: string, n: number) {
  const v = field(p, name)
  await v.fill(String(n))
  await v.press('Enter')
  await expect(v).toHaveValue(String(n))
}
async function drag(p: Page, locator: Locator, dx: number, dy = 0, slip = false) {
  const r = (await locator.boundingBox())!
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2
  if (slip) {
    await p.keyboard.down('Control')
    await p.keyboard.down('Alt')
  }
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + dx, y + dy, { steps: 6 })
  await p.mouse.up()
  if (slip) {
    await p.keyboard.up('Alt')
    await p.keyboard.up('Control')
  }
}
async function position(p: Page, f: number) {
  await p.locator('.position').click()
  await number(p, 'Playhead frame', f)
  await btn(p, 'Close').click()
}
async function version(p: Page, name: string, branch: string) {
  await btn(p, 'Versions').click()
  await p.getByLabel('Version name', { exact: true }).fill(name)
  await pick(p, 'Branch').fill(branch)
  await btn(p, 'Save version').click()
  await expect(p.locator('.revision').filter({ hasText: name })).toContainText('current')
  await btn(p, 'Close').click()
}
async function file(p: Page, action: string) {
  const event = p.waitForEvent('download', { timeout: 30000 })
  await btn(p, action).click()
  return event
}
async function portable(p: Page) {
  await btn(p, 'Save portable project').click()
  const item = await file(p, 'Download full history')
  const buffer = readFileSync(await item.path())
  expect(buffer.toString('ascii', 0, 7)).toBe('MIXELRY')
  const manifest = JSON.parse(buffer.toString('utf8', 48, 48 + buffer.readUInt32LE(12))) as {
    project: Project
    history: string
  }
  expect(manifest.history).toBe('full')
  return { project: manifest.project, buffer }
}
async function printed(p: Page, info: TestInfo, name: string, kind = 'mix') {
  const item = await file(p, kind === 'mix' ? 'Render mix' : 'Render stems')
  const path = info.outputPath(name)
  await item.saveAs(path)
  await expect(p.getByRole('dialog', { name: 'Render report' })).toBeVisible()
  return path
}
async function float(p: Page, info: TestInfo, name: string) {
  await btn(p, 'Export').click()
  await pick(p, 'Bit depth').selectOption('32')
  const wav = decodeDownload(await printed(p, info, name))
  await btn(p, 'Done').click()
  return wav
}
async function drop(p: Page, info: TestInfo) {
  // Offset one coded impulse by 20 native frames. The user gesture below
  // must move the other source by the same amount at sample zoom.
  const flac = info.outputPath('Delayed.flac')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-i',
    signalFile('Pulse stereo.flac'),
    '-af',
    'adelay=20S:all=1',
    '-c:a',
    'flac',
    flac,
  ])
  const list = [
    { name: 'Wav trim.wav', value: readFileSync(signalFile('Drift check.wav')).toString('base64') },
    { name: 'Delayed.flac', value: readFileSync(flac).toString('base64') },
  ]
  const dataTransfer = await p.evaluateHandle((entries) => {
    const dt = new DataTransfer()
    for (const f of entries)
      dt.items.add(new File([Uint8Array.from(atob(f.value), (v) => v.charCodeAt(0))], f.name))
    return dt
  }, list)
  await p.locator('.timeline').dispatchEvent('drop', { dataTransfer })
  await dataTransfer.dispose()
  await expect(p.locator('.clip')).toHaveCount(2)
}
async function heard(p: Page) {
  await expect
    .poll(
      () =>
        p
          .locator('.master-meter .meter')
          .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a'))),
      { intervals: [30, 30, 50] },
    )
    .toBeGreaterThan(0.15)
}

test('first session · complete production journey with portable history and independent delivery checks', async ({
  page: p,
  context,
  browser,
  browserName,
  baseURL,
}, info) => {
  test.skip(
    browserName !== 'chromium',
    'Combined fake-input journey targets desktop Chromium. Focused journeys exercise other engines.',
  )
  test.setTimeout(180000)
  const errors = watch(p)
  await context.grantPermissions([])
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  expect(
    await p.evaluate(async () => {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu
      return [
        crossOriginIsolated,
        !!(await gpu?.requestAdapter()),
        !!navigator.serviceWorker?.controller,
        !!window.__mixelryBusEvidence,
      ]
    }),
  ).toEqual([false, false, false, false])
  await expect(p.locator('.clip')).toHaveCount(0)
  await expect(field(p, 'Tempo BPM')).toHaveValue('120')
  await expect(p.locator('.meter-signature')).toHaveText('4/4')
  await expect(p.locator('footer')).toContainText('48 kHz')
  await drop(p, info)
  await expect(p.locator('.clip').first()).toHaveAccessibleName(/0 to 192000/)
  await expect(p.locator('.clip').last()).toHaveAccessibleName(/0 to 144020/)
  await pick(p, 'Snap').selectOption('0')
  await position(p, 12000)
  await p.keyboard.press('Shift+f')
  await expect(p.locator('.timeline-foot')).toContainText('8 px / sample')
  await drag(p, p.locator('.clip-title').first(), 160)
  await expect(p.locator('.clip').first()).toHaveAccessibleName(/20 to 192020/)
  await btn(p, 'Fit song').click()
  await btn(p, 'Return to start').click()
  await btn(p, 'Play').click()
  await heard(p)
  const ruler = (await p.locator('.ruler').boundingBox())!
  await p.mouse.click(ruler.x + 190, ruler.y + 31)
  await expect(p.locator('#clock')).not.toHaveText('00:00.000')
  await btn(p, 'Stop').click()
  await p.locator('.position').click()
  await number(p, 'Loop end', 24000)
  await btn(p, 'Close').click()
  await btn(p, 'Return to start').click()
  await btn(p, 'Loop').click()
  await btn(p, 'Play').click()
  await p.waitForTimeout(820)
  expect(Number((await p.locator('#clock').innerText()).split(':').at(-1))).toBeLessThan(0.5)
  await btn(p, 'Stop').click()
  await btn(p, 'Loop').click()
  await number(p, 'Tempo BPM', 118)
  await expect(p.locator('.clip').first()).toHaveAccessibleName(/20 to 192020/)
  const aligned = await float(p, info, 'aligned.wav')
  expect(aligned.frames).toBe(192020)
  expect(aligned.samples[12020 * 2]).toBeGreaterThan(1.15)
  expect(aligned.samples[12060 * 2 + 1]).toBeLessThan(-0.65)
  await position(p, 47040)
  await btn(p, 'Add audio track').click()
  await btn(p, 'Arm Audio 3').click()
  await expect(p.getByRole('alert')).toContainText('permission was denied')
  await context.grantPermissions(['microphone'])
  await btn(p, 'Connect input').click()
  await expect(p.getByLabel('Monitor through headphones')).toBeVisible()
  await expect(p.getByLabel('Monitor through headphones')).not.toBeChecked()
  await pick(p, 'Input device').selectOption({ index: 1 })
  await expect(p.getByLabel('Monitor through headphones')).toBeVisible()
  await pick(p, 'Count-in').selectOption('1')
  await btn(p, 'Start recording').click()
  await expect(p.locator('#transport-state')).toHaveText('Count-in')
  await expect(p.locator('#transport-state')).toHaveText('Recording')
  await expect(p.locator('[aria-label="Live input waveform"]')).toBeVisible()
  await p.waitForTimeout(880)
  await btn(p, 'Stop').click()
  await expect(p.locator('.clip').last()).toHaveAccessibleName(/47040 to/)
  await expect(p.locator('.toast')).toContainText('Take saved')
  await btn(p, 'Disarm Audio 3').click()
  await btn(p, 'Solo Audio 3').click()
  await btn(p, 'Play').click()
  await heard(p)
  await btn(p, 'Stop').click()
  await btn(p, 'Solo Audio 3').click()
  await btn(p, 'Return to start').click()
  await btn(p, 'Add instrument track').click()
  const row = p.locator('.key-row').filter({ has: btn(p, 'Play C4') })
  await row.click({ position: { x: 10, y: 7 } })
  const note = p.locator('.roll-grid .note').first()
  const rowBox = (await row.boundingBox())!
  await drag(p, note, rowBox.width / 8, -18)
  await number(p, 'Note velocity', 85)
  await expect(note).toHaveAccessibleName(/tick 960, velocity 85/)
  await btn(p, 'Play').click()
  await heard(p)
  await p.waitForTimeout(605)
  await btn(p, 'Stop').click()
  await btn(p, 'Collapse lower panel').click()
  const take = p.locator('.clip').filter({ hasText: 'Take 1' }).first()
  await take.locator('.clip-title').click()
  await position(p, 60500)
  await btn(p, 'Split clips').click()
  await expect(p.locator('.clip')).toHaveCount(5)
  const part = p.locator('.clip').filter({ hasText: 'Take 1' }).last()
  await drag(p, part.locator('.trim.right'), -13)
  await drag(p, part.locator('.clip-title'), -6, 0, true)
  await drag(p, part.locator('.clip-title'), 22)
  await btn(p, 'Clip editor').click()
  await btn(p, 'Duplicate').click()
  await btn(p, 'Fit song').click()
  await drag(p, p.locator('.clip.selected .clip-title'), -17)
  await btn(p, 'Crossfade').click()
  expect(Number(await field(p, 'Fade in').inputValue())).toBeGreaterThan(1000)
  await btn(p, 'Undo').click()
  await expect(field(p, 'Fade in')).toHaveValue('0')
  await btn(p, 'Redo').click()
  expect(Number(await field(p, 'Fade in').inputValue())).toBeGreaterThan(1000)
  await btn(p, 'Collapse lower panel').click()
  await btn(p, 'Effects · Wav trim').click()
  await number(p, 'Pan Wav trim value', -0.2)
  await number(p, 'Gain Wav trim value', -6)
  await pick(p, 'Add effect').selectOption('eq')
  await btn(p, 'Send to shared delay').click()
  await btn(p, 'Close inspector').click()
  await btn(p, 'Automation · Wav trim').click()
  const graph = p.locator('.automation-graph')
  const r = (await graph.boundingBox())!
  for (const [x, y] of [
    [0.03, 0.35],
    [0.45, 0.57],
    [0.78, 0.31],
  ])
    await p.mouse.click(r.x + r.width * x, r.y + r.height * y)
  await p.locator('.auto-point').first().click()
  await number(p, 'Point curve', 0.65)
  await btn(p, 'Collapse lower panel').click()
  await version(p, 'Balanced', 'Main')
  await btn(p, 'Mute Delayed').click()
  await version(p, 'No transient', 'Alternate')
  await btn(p, 'Versions').click()
  await p.locator('.revision').filter({ hasText: 'Balanced' }).click()
  await btn(p, 'Listen B · Saved').click()
  await btn(p, 'Play comparison').click()
  await expect(p.locator('#transport-state')).toHaveText('Playing')
  await btn(p, 'Listen A · Current').click()
  await btn(p, 'Listen to difference · A − B').click()
  await btn(p, 'Play comparison').click()
  await btn(p, 'Restore version').click()
  await expect(p.locator('.save-status')).toHaveText('Saved in this browser')
  await p.reload()
  await expect(p.locator('.clip')).toHaveCount(6)
  await expect(btn(p, 'Mute Delayed')).toHaveAttribute('aria-pressed', 'false')
  const before = await float(p, info, 'source.wav')
  const archive = await portable(p)
  const song = head(archive.project).song
  expect(archive.project.revisions.filter((r) => r.snapshot).map((r) => r.branch)).toEqual([
    'Main',
    'Alternate',
  ])
  expect(song.tracks).toHaveLength(5)
  expect(song.tracks[0].pan).toBe(-0.2)
  expect(song.tracks[0].effects[0].type).toBe('eq')
  expect(song.tracks[0].automation[0].points[0].curve).toBe(0.65)
  expect(song.tracks[0].sends[0].to).toBe(song.tracks[4].id)
  expect(song.tracks[2].clips).toHaveLength(3)
  expect(Object.values(archive.project.assets).find((a) => a.name === 'Take 1.wav')?.incomplete).toBe(false)
  expect(song.tracks[3].instrument?.type).toBe('synth')
  const target = new URL(baseURL!)
  target.port = String(+target.port + 1)
  target.pathname = target.pathname === '/' ? '/mixelry/' : '/'
  await p.close()
  const other = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 768 } })
  try {
    const fresh = await other.newPage()
    const freshErrors = watch(fresh)
    await fresh.goto(target.href)
    await expect(fresh.locator('.busy')).toHaveCount(0)
    await expect(fresh.locator('.clip')).toHaveCount(0)
    const input = fresh.locator('input[aria-label="Choose audio or project files"]')
    await input.setInputFiles({
      name: 'Travel.mixelry',
      mimeType: 'application/octet-stream',
      buffer: archive.buffer,
    })
    await expect(fresh.locator('.clip')).toHaveCount(6)
    const check = await portable(fresh)
    expect(check.project.revisions).toEqual(archive.project.revisions)
    const after = await float(fresh, info, 'reopened.wav')
    expect(before.frames).toBe(after.frames)
    expect(after.samples.every((v, i) => v === before.samples[i])).toBe(true)
    expect(after.frames).toBeGreaterThan(5 * 48000)
    await btn(fresh, 'Return to start').click()
    await btn(fresh, 'Play').click()
    await heard(fresh)
    await btn(fresh, 'Versions').click()
    await fresh.locator('.revision').filter({ hasText: 'No transient' }).click()
    await btn(fresh, 'Listen B · Saved').click()
    await expect(btn(fresh, 'Listen B · Saved')).toHaveAttribute('aria-pressed', 'true')
    await heard(fresh)
    await btn(fresh, 'End preview').click()
    await btn(fresh, 'Close').click()
    await btn(fresh, 'Stop').click()
    const corrupt = Buffer.from(archive.buffer)
    corrupt[54] ^= 1
    await input.setInputFiles({
      name: 'Invalid.mixelry',
      mimeType: 'application/octet-stream',
      buffer: corrupt,
    })
    await expect(fresh.getByRole('alert')).toContainText('checksum mismatch')
    await btn(fresh, 'Dismiss').click()
    await expect(fresh.locator('.clip')).toHaveCount(6)
    await deliver(fresh, info, after.samples)
    console.log(
      JSON.stringify({
        origin: baseURL,
        reopenedAt: target.href,
        bytes: archive.buffer.length,
        revisions: archive.project.revisions.length,
        matchingStereoFrames: after.frames,
        head: archive.project.head.slice(0, 8),
      }),
    )
    expect(freshErrors).toEqual([])
  } finally {
    await other.close()
  }
  expect(errors).toEqual([])
})

async function deliver(page: Page, info: TestInfo, reference: Float32Array) {
  await btn(page, 'Export').click()
  await pick(page, 'Range').selectOption('selection')
  await number(page, 'Start frame', 10000)
  await number(page, 'End frame', 70123)
  await pick(page, 'Format').selectOption('flac')
  const flac = decodeDownload(await printed(page, info, 'selection.flac'))
  expect(flac.frames).toBe(60123)
  expect(flac.metadata.bits_per_raw_sample).toBe('24')
  expect(
    flac.samples.every((v, i) => Math.abs(v - Math.max(-1, Math.min(1, reference[20000 + i]))) < 2e-7),
  ).toBe(true)
  await btn(page, 'Change settings').click()
  await pick(page, 'Format').selectOption('mp3')
  const mp3 = decodeDownload(await printed(page, info, 'selection.mp3'))
  expect(mp3.frames).toBe(flac.frames)
  expect(mp3.metadata.codec_name).toBe('mp3')
  for (let c = 0; c < 2; c++) {
    let ll = 0,
      rr = 0,
      lr = 0
    for (let i = c; i < mp3.samples.length; i += 2) {
      const x = flac.samples[i],
        y = mp3.samples[i]
      ll += x * x
      rr += y * y
      lr += x * y
    }
    expect(lr / Math.sqrt(ll * rr)).toBeGreaterThan(0.9)
  }
  await btn(page, 'Change settings').click()
  await pick(page, 'Format').selectOption('wav')
  await pick(page, 'Bit depth').selectOption('32')
  await number(page, 'End frame', 48000 * 600)
  let downloaded = 0
  const count = () => downloaded++
  page.on('download', count)
  await btn(page, 'Render mix').click()
  await btn(page, 'Cancel').click()
  await expect(page.locator('.busy')).toHaveCount(0)
  expect(downloaded).toBe(0)
  page.off('download', count)
  await btn(page, 'Export').click()
  await pick(page, 'Range').selectOption('full')
  await pick(page, 'Deliver').selectOption('buses')
  const zip = await printed(page, info, 'stems.zip', 'stems')
  const reader = new ZipReader(new BlobReader(new Blob([Uint8Array.from(readFileSync(zip))])), {
    useWebWorkers: false,
  })
  const sum = new Float64Array(reference.length)
  let files = 0
  for (const item of await reader.getEntries()) {
    if (item.directory || !item.filename.endsWith('.wav')) continue
    const wav = info.outputPath('stem-' + files + '.wav')
    writeFileSync(wav, await item.getData(new Uint8ArrayWriter(), { checkSignature: true }))
    const stem = decodeDownload(wav)
    expect(stem.samples.length).toBe(sum.length)
    for (let i = 0; i < sum.length; i++) sum[i] += stem.samples[i]
    files++
  }
  await reader.close()
  expect(files).toBe(5)
  let error = 0
  for (let i = 0; i < sum.length; i++) error = Math.max(error, Math.abs(sum[i] - reference[i]))
  expect(error).toBeLessThan(3e-7)
  console.log('Five master inputs, maximum absolute sum error', error)
}
