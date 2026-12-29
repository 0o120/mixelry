import { test, expect, type Locator, type Page } from '@playwright/test'
import { watch } from './support'
import { signalFile, decodeDownload } from './signals'
import { readFileSync } from 'node:fs'
import { readMidi } from '../../src/smf'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const number = (p: Page, name: string) => p.getByRole('spinbutton', { name, exact: true })
async function fill(locator: Locator, n: number) {
  await locator.fill(String(n))
  await locator.press('Enter')
}
async function drag(
  page: Page,
  target: Locator,
  dx: number,
  dy = 0,
  modifier?: 'Control+Alt' | 'Control',
  cancel = false,
) {
  const r = (await target.boundingBox())!,
    x = r.x + r.width * 0.5,
    y = r.y + r.height * 0.5
  if (modifier) await page.keyboard.down('Control')
  if (modifier === 'Control+Alt') await page.keyboard.down('Alt')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  if (cancel) await page.keyboard.press('Escape')
  await page.mouse.up()
  if (modifier === 'Control+Alt') await page.keyboard.up('Alt')
  if (modifier) await page.keyboard.up('Control')
}
async function load(page: Page) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.locator('input[type=file]').setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.locator('.clip')).toHaveCount(1)
  return errors
}
async function mix(page: Page, output: string) {
  await btn(page, 'Export').click()
  const event = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const wav = await event
  await wav.saveAs(output)
  await btn(page, 'Done').click()
  return decodeDownload(output)
}
test('sample editing, split and join, slip, trim, cancelled move, crossfade, snap and tempo', async ({
  page,
}, info) => {
  const errors = await load(page)
  const clip = page.locator('.clip')
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('0')
  await page.locator('.position').click()
  await fill(number(page, 'Playhead frame'), 12001)
  await btn(page, 'Close').click()
  const bar = page.locator('.ruler')
  await bar.hover()
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -128)
  await page.keyboard.up('Control')
  await btn(page, 'Fit song').click()
  await page.keyboard.press('Shift+f')
  await expect(page.locator('.timeline-foot')).toContainText('px / sample')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-sample.png' })
  await page.keyboard.press('s')
  await expect(clip).toHaveCount(2)
  await expect(clip.nth(1)).toHaveAccessibleName(/12001 to 144000 frames/)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+j')
  await expect(clip).toHaveCount(1)
  await btn(page, 'Fit song').click()
  const out = await mix(page, info.outputPath('joined.wav'))
  const source = decodeDownload(signalFile('Pulse stereo.flac'))
  expect(source.frames).toBe(out.frames)
  expect(out.samples.every((v, i) => v === source.samples[i])).toBe(true)
  await btn(page, 'Clip editor').click()
  const width = (await clip.boundingBox())!.width
  await drag(page, clip.locator('.trim.left'), width / 4)
  await expect
    .poll(async () => Number(await number(page, 'Source offset').inputValue()))
    .toBeGreaterThan(35000)
  const start = Number(await number(page, 'Clip start').inputValue())
  await drag(page, clip.locator('.clip-title'), width / 16, 0, 'Control+Alt')
  const offset = Number(await number(page, 'Source offset').inputValue())
  expect(offset).toBeLessThan(start)
  await drag(page, clip.locator('.clip-title'), -width / 10, 0, undefined, true)
  await expect(number(page, 'Clip start')).toHaveValue(String(start))
  await drag(page, clip.locator('.clip-title'), -width / 8)
  expect(Number(await number(page, 'Clip start').inputValue())).toBeLessThan(start)
  await btn(page, 'Duplicate').click()
  await btn(page, 'Fit song').click()
  await expect(clip).toHaveCount(2)
  await drag(page, clip.nth(1).locator('.clip-title'), -64)
  await btn(page, 'Crossfade').click()
  expect(Number(await number(page, 'Fade in').inputValue())).toBeGreaterThan(1000)
  await btn(page, 'Undo').click()
  await expect(number(page, 'Fade in')).toHaveValue('0')
  await btn(page, 'Redo').click()
  expect(Number(await number(page, 'Fade in').inputValue())).toBeGreaterThan(1000)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-clip.png' })
  await fill(number(page, 'Tempo BPM'), 90)
  await expect(number(page, 'Source offset')).toHaveValue(String(offset))
  expect(errors).toEqual([])
})
function midiBytes() {
  const track = [
    0, 0xff, 81, 3, 9, 39, 192, 0, 0xff, 88, 4, 3, 2, 24, 8, 0, 0x9c, 60, 81, 0x83, 96, 60, 0, 0, 0xff, 47, 0,
  ]
  return Buffer.from([
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    1,
    1,
    224,
    77,
    84,
    114,
    107,
    0,
    0,
    0,
    track.length,
    ...track,
  ])
}
async function published(page: Page) {
  // The first frame of the piano roll can paint while the saving overlay
  // still owns input. Check both readiness and the actual save outcome.
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
}
test('independent MIDI bytes via file input, keyboard palette, SMF export and re-open', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const buffer = midiBytes()
  const input = page.locator('input[type=file]')
  await input.setInputFiles({ name: 'Signal.mid', mimeType: 'audio/midi', buffer })
  await expect(page.locator('.note')).toHaveCount(1)
  await expect(number(page, 'Tempo BPM')).toHaveValue('100')
  await expect(page.locator('.meter-signature')).toHaveText('3/4')
  await published(page)
  await page.keyboard.press('Control+k')
  const query = page.getByRole('searchbox', { name: 'Search commands' })
  await expect(query).toBeFocused()
  await page.keyboard.type('export MIDI file')
  await expect(query).toHaveValue('export MIDI file')
  const wait = page.waitForEvent('download')
  await query.press('Enter')
  const file = await wait
  const path = info.outputPath('signal.mid')
  await file.saveAs(path)
  const reopened = readMidi(readFileSync(path))
  const c = reopened.tracks[0].clips[0]
  expect(c.kind === 'midi' && c.notes[0].duration).toBe(960)
  expect(c.kind === 'midi' && c.notes[0].channel).toBe(12)
  await btn(page, 'Project menu').click()
  await btn(page, 'New project').click()
  await btn(page, 'Create project').click()
  await expect(page.locator('.clip')).toHaveCount(0)
  await input.setInputFiles(path)
  await expect(page.locator('.note')).toHaveAccessibleName(/velocity 81/)
  await published(page)
  expect(errors).toEqual([])
})

test('the MIDI editor keeps shortcuts blocked during the first save and accepts Ctrl+K once ready', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage
    let held = false
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (StructuredSerializeOptions | Transferable[])?]
    ) {
      const msg = args[0] as { op?: string; args?: { changed?: { label: string }[] }[] }
      if (!held && msg?.op === 'commit' && msg.args?.[0]?.changed?.some((r) => r.label === 'Import MIDI')) {
        held = true
        document.documentElement.dataset.midiSave = 'pending'
        window.addEventListener('save-midi-fixture', () => Reflect.apply(send, this, args), { once: true })
        return
      }
      Reflect.apply(send, this, args)
    }
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'First.mid', mimeType: 'audio/midi', buffer: midiBytes() })
  const search = page.getByRole('searchbox', { name: 'Search commands' })
  await expect(page.locator('html')).toHaveAttribute('data-midi-save', 'pending')
  await expect(page.locator('.note')).toHaveCount(1)
  await expect(page.locator('.busy')).toContainText('Saving imported project')
  await expect(page.locator('.save-status')).toHaveText('Saving…')
  await page.keyboard.press('Control+k')
  await expect(search).toHaveCount(0)
  await expect(page.locator('.busy')).toContainText('Saving imported project')
  await page.evaluate(() => window.dispatchEvent(new Event('save-midi-fixture')))
  await published(page)
  await expect(search).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await expect(search).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(search).toHaveCount(0)
  await page.reload()
  await published(page)
  const restored = page.locator('.clip')
  await expect(restored).toHaveAccessibleName(/midi clip · 0 to 28800 frames/)
  await restored.dblclick()
  await expect(page.locator('.note')).toHaveAccessibleName(/velocity 81/)
  expect(errors).toEqual([])
})
test('warp anchor, independent stretch, mixer pan, linked faders and reversible freeze', async ({
  page,
}, info) => {
  const errors = await load(page)
  await btn(page, 'Clip editor').click()
  await page.locator('.position').click()
  await fill(number(page, 'Playhead frame'), 48000)
  await btn(page, 'Close').click()
  await btn(page, 'Warp and tune').click()
  await btn(page, 'Add warp anchor').click()
  await fill(number(page, 'Warp frame 1'), 54000)
  await expect(number(page, 'Warp source 1')).toHaveValue('48000')
  await fill(number(page, 'Stretched length'), 159000)
  await fill(number(page, 'Pitch shift'), 2)
  await btn(page, 'Render stretch').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 159000/)
  await expect(page.locator('.asset')).toHaveCount(2)
  await btn(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveAccessibleName(/0 to 144000/)
  await expect(number(page, 'Warp frame 1')).toHaveValue('54000')
  await btn(page, 'Reset anchors').click()
  await btn(page, 'Effects · Pulse stereo').click()
  await page.getByRole('combobox', { name: 'Add effect' }).selectOption('eq')
  await fill(number(page, 'Pan Pulse stereo value'), -0.25)
  await expect(page.locator('.eq-curve')).toBeVisible()
  const before = await mix(page, info.outputPath('before.wav'))
  await btn(page, 'Freeze track').click()
  await expect(btn(page, 'Unfreeze track')).toBeVisible()
  const frozen = await mix(page, info.outputPath('frozen.wav'))
  expect(frozen.frames).toBe(before.frames)
  expect(frozen.samples.every((v, i) => Math.abs(v - before.samples[i]) < 2e-6)).toBe(true)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Toggle inspector').click()
  await btn(page, 'Unfreeze track').click()
  await expect(page.locator('.eq-curve')).toBeVisible()
  await btn(page, 'Close inspector').click()
  await btn(page, 'Track options · Pulse stereo').click()
  await page.getByRole('menuitem', { name: 'Duplicate track' }).click()
  for (const name of ['Pulse stereo', 'Pulse stereo copy']) {
    await btn(page, 'Track options · ' + name).click()
    await page.getByRole('menuitem', { name: 'Track settings' }).click()
    await page.getByRole('textbox', { name: 'Fader group' }).fill('Pair')
    await btn(page, 'Done').click()
  }
  await btn(page, 'Mixer').click()
  await fill(number(page, 'Fader dB Pulse stereo'), -6)
  await expect(number(page, 'Fader dB Pulse stereo copy')).toHaveValue('-6')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-console.png' })
  expect(errors).toEqual([])
})
