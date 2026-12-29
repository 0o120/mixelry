import { test, expect, type Page, type Locator } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { unpackProject } from '../../src/storage'
import { watch } from './support'
import { wave, decodeDownload } from './signals'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const clips = (p: Page, i: number) => p.locator('.lane-row').nth(i).locator('.clip')
const ruler = (p: Page) => p.getByRole('slider', { name: 'Timeline ruler' })
const frame = async (p: Page) => Number(await ruler(p).getAttribute('aria-valuenow'))
const snap = (p: Page, step: string) =>
  p.getByRole('combobox', { name: 'Snap', exact: true }).selectOption(step)
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const rect = async (el: Locator) => (await el.boundingBox())!
const intervals = (lane: Locator) =>
  lane.evaluateAll((xs) =>
    xs
      .map((x) =>
        x
          .getAttribute('aria-label')!
          .match(/(\d+) to (\d+) frames/)!
          .slice(1)
          .map(Number),
      )
      .sort((a, b) => a[0] - b[0]),
  )
async function fixture(page: Page, count = 3) {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  const files = Array.from({ length: count }, (_, i) => ({
    name: 'Signal ' + (i + 1) + '.wav',
    mimeType: 'audio/wav',
    buffer: wave(48000, 4, 117 + i, 1),
  }))
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles(files)
  await expect(page.locator('.clip')).toHaveCount(count)
  await saved(page)
  await snap(page, '0')
  const r = await rect(ruler(page))
  const clip = await rect(clips(page, 0).first())
  const at = (x: number) => Math.round(r.x + clip.width * x)
  const y = async (row: number) => Math.round((await rect(page.locator('.lane-row').nth(row))).y + 51)
  const drag = async (a: number, first: number, b: number, last = first, abort = false) => {
    await page.mouse.move(at(a), first === -1 ? r.y + 30 : await y(first))
    await page.mouse.down()
    await page.mouse.move(at(b), last === -1 ? r.y + 30 : await y(last), { steps: 7 })
    if (abort) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  return { at, y, drag, r, errors, files }
}
async function selection(page: Page) {
  await page.locator('.position').click()
  const get = (name: string) =>
    page
      .getByLabel('Selection ' + name, { exact: true })
      .inputValue()
      .then(Number)
  const a = await get('start'),
    b = await get('end')
  await btn(page, 'Close').click()
  return [a, b]
}
async function archive(page: Page) {
  await btn(page, 'Save portable project').click()
  const job = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const bytes = readFileSync(await (await job).path())
  const data = await unpackProject(new Blob([new Uint8Array(bytes)]))
  await page.keyboard.press('Escape')
  return data.project
}

test('waveform places the caret, title selects and moves, edges trim, and Escape cancels without moving audio', async ({
  page,
}) => {
  const { at, y, drag, r, errors } = await fixture(page)
  const c = clips(page, 0),
    header = c.locator('.clip-title')
  const waveY = await y(0)
  await page.mouse.move(at(0.27), waveY)
  expect(
    await page.evaluate(
      ([x, y]) => getComputedStyle(document.elementFromPoint(x, y)!).cursor,
      [at(0.27), waveY],
    ),
  ).toBe('text')
  await page.mouse.click(at(0.27), waveY)
  const f = await frame(page)
  expect(f).toBeGreaterThan(50500)
  expect(f).toBeLessThan(53400)
  await expect(page.locator('.clip.selected')).toHaveCount(0)
  await page.keyboard.press('Delete')
  await expect(c).toHaveCount(1)
  await drag(0.25, 0, 0.75, 1, true)
  await expect(page.locator('.range-highlight')).toHaveCount(0)
  expect(await frame(page)).toBe(f)
  await expect(header).toHaveCSS('cursor', 'grab')
  await header.click()
  await expect(c).toHaveAttribute('aria-pressed', 'true')
  expect(await frame(page)).toBe(f)
  const b = await rect(header)
  await page.mouse.move(at(0.3), b.y + 9)
  await page.mouse.down()
  await page.mouse.move(at(0.43), b.y + 9, { steps: 5 })
  await page.mouse.up()
  const move = await intervals(c)
  expect(move[0][0]).toBeGreaterThan(23300)
  expect(move[0][1] - move[0][0]).toBe(192000)
  await page.keyboard.press('Control+z')
  await expect(c).toHaveAccessibleName(/0 to 192000 frames/)
  await page.mouse.click(at(0.4), waveY)
  const split = await frame(page)
  await page.keyboard.press('s')
  expect(await intervals(c)).toEqual([
    [0, split],
    [split, 192000],
  ])
  await expect(clips(page, 1)).toHaveCount(1)
  await expect(clips(page, 2)).toHaveCount(1)
  await page.keyboard.press('Control+z')
  await drag(0.25, 0, 0.65)
  await header.click()
  await expect(page.locator('.range-highlight')).toHaveCount(0)
  await page.keyboard.press('Delete')
  await expect(c).toHaveCount(0)
  await expect(clips(page, 1)).toHaveCount(1)
  expect(r.width).toBeGreaterThan(300)
  expect(errors).toEqual([])
})

test('the open Editor follows waveform clicks, edits the pointed recording and keeps Delete scoped to a range', async ({
  page,
}, info) => {
  const { at, y, drag, errors } = await fixture(page, 2)
  await btn(page, 'Clip editor').click()
  const field = (name: string) => page.locator('.dock-body').getByLabel(name, { exact: true })
  const name = field('Clip name')
  const gain = field('Clip gain')
  await expect(name).toHaveValue('Signal 1')
  await page.mouse.click(at(0.36), await y(1))
  await expect(name).toHaveValue('Signal 2')
  await expect(page.locator('.clip-preview canvas')).toBeVisible()
  await expect(field('Clip length')).toHaveValue('192000')
  const pos = await frame(page)
  expect(pos).toBeGreaterThan(67000)
  expect(pos).toBeLessThan(71000)
  await expect(page.locator('.clip.selected')).toHaveCount(0)
  await page.keyboard.press('Delete')
  await expect(clips(page, 1)).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('waveform-editor.png') })
  await gain.fill('-7')
  await gain.press('Enter')
  await expect(gain).toHaveValue('-7')
  await page.mouse.click(at(0.42), await y(0))
  await expect(name).toHaveValue('Signal 1')
  await expect(gain).toHaveValue('0')
  await page.mouse.click(at(0.28), await y(1))
  await expect(gain).toHaveValue('-7')
  await btn(page, 'Move one frame later').click()
  await expect(field('Clip start')).toHaveValue('1')
  expect(await intervals(clips(page, 0))).toEqual([[0, 192000]])
  expect(await intervals(clips(page, 1))).toEqual([[1, 192001]])
  await page.mouse.click(at(0.19), await y(0))
  await btn(page, 'Duplicate').click()
  await expect(clips(page, 0)).toHaveCount(2)
  await page.keyboard.press('Control+z')
  await expect(clips(page, 0)).toHaveCount(1)
  await drag(0.1, 1, 0.24)
  await expect(name).toHaveValue('Signal 2')
  await page.keyboard.press('Delete')
  await expect(clips(page, 1)).toHaveCount(2)
  expect(await intervals(clips(page, 0))).toEqual([[0, 192000]])
  expect(errors).toEqual([])
})

test('clicking a part body shows its instrument controls and keeps a drum piano roll available', async ({
  page,
}) => {
  const { at, y, errors } = await fixture(page, 1)
  await btn(page, 'Add drum track').click()
  const grid = page.getByLabel('Grid mode', { exact: true })
  await expect(grid).toHaveValue('drum')
  await page.mouse.click(at(0.27), await y(1))
  await expect(grid).toHaveValue('drum')
  await btn(page, 'Clip editor').click()
  await expect(page.getByLabel('MIDI clip length', { exact: true })).toBeVisible()
  await page.mouse.click(at(0.23), await y(0))
  await expect(page.locator('.clip-preview')).toBeVisible()
  await page.mouse.click(at(0.22), await y(1))
  await expect(page.getByLabel('MIDI clip length', { exact: true })).toBeVisible()
  await btn(page, 'Edit notes').click()
  await expect(grid).toHaveValue('drum')
  await btn(page, 'Collapse lower panel').click()
  await page.mouse.click(at(0.5), await y(0))
  await expect(page.locator('.dock-body')).toHaveCount(0)
  await btn(page, 'Clip editor').click()
  await expect(page.getByLabel('Clip name', { exact: true })).toHaveValue('Signal 1')
  expect(errors).toEqual([])
})

test('clicking either half of a split waveform updates the current editor and analysis source', async ({
  page,
}) => {
  const { at, y, errors } = await fixture(page, 1)
  await btn(page, 'Clip editor').click()
  const row = await y(0)
  await page.mouse.click(at(0.44), row)
  const split = await frame(page)
  await page.keyboard.press('s')
  await expect(clips(page, 0)).toHaveCount(2)
  const offset = page.getByLabel('Source offset', { exact: true })
  await page.mouse.click(at(0.67), row)
  await expect(offset).toHaveValue(String(split))
  await page.mouse.click(at(0.17), row)
  await expect(offset).toHaveValue('0')
  await btn(page, 'Analysis').click()
  const picker = page.getByLabel('Analysis clip', { exact: true })
  const ids = await clips(page, 0).evaluateAll((xs) => xs.map((x) => x.getAttribute('data-clip-id')!))
  await expect(picker).toHaveValue(ids[0])
  await page.mouse.click(at(0.69), await y(0))
  await expect(picker).toHaveValue(ids[1])
  await btn(page, 'Automation').click()
  await page.mouse.click(at(0.25), await y(0))
  await expect(
    page.getByLabel('Automation parameter', { exact: true }).locator('option[value=clipGain]'),
  ).toHaveCount(1)
  expect(errors).toEqual([])
})

test('dragging a title moves the whole audio and drum clips touched by a blue row selection together', async ({
  page,
}, info) => {
  const { at, y, drag, errors } = await fixture(page, 1)
  await page.mouse.click(at(0.17), await y(0))
  await btn(page, 'Add drum track').click()
  await btn(page, 'Collapse lower panel').click()
  for (let i = 0; i < 2; i++) await btn(page, 'Add audio track').click()
  const audio = clips(page, 0),
    drum = clips(page, 1)
  const [[offset, end]] = await intervals(drum)
  expect(offset).toBeGreaterThan(20000)
  await expect(drum).toHaveAccessibleName(/Studio drums.*midi clip/)
  await drag(0.11, 0, 0.54, 3)
  await expect(page.locator('.lane-selection')).toHaveCount(4)
  const bounds = await selection(page)
  await page.screenshot({ path: info.outputPath('mixed-range.png') })
  const top = (await rect(drum.locator('.clip-title'))).y + 8
  await page.mouse.move(at(0.27), top)
  await page.mouse.down()
  await page.mouse.move(at(0.43), top, { steps: 6 })
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  const [[delta, tail]] = await intervals(audio)
  expect(delta).toBeGreaterThan(29000)
  expect(delta).toBeLessThan(32000)
  expect(tail).toBe(192000 + delta)
  expect(await intervals(drum)).toEqual([[offset + delta, end + delta]])
  await page.mouse.up()
  await expect(page.locator('.range-highlight')).toHaveCount(0)
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  await page.screenshot({ path: info.outputPath('mixed-moved.png') })
  await page.keyboard.press('Control+z')
  expect(await intervals(audio)).toEqual([[0, 192000]])
  expect(await intervals(drum)).toEqual([[offset, end]])
  await expect(page.locator('.lane-selection')).toHaveCount(4)
  expect(await selection(page)).toEqual(bounds)
  await page.keyboard.press('Control+y')
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  expect(await intervals(drum)).toEqual([[offset + delta, end + delta]])
  expect(await intervals(audio)).toEqual([[delta, 192000 + delta]])
  expect(errors).toEqual([])
})

test('a title drag uses touched clips only, respects snap, and Escape returns the original row selection', async ({
  page,
}) => {
  const { at, y, drag, errors } = await fixture(page)
  await page.mouse.click(at(0.52), await y(0))
  const cut = await frame(page)
  await page.keyboard.press('s')
  await expect(clips(page, 0)).toHaveCount(2)
  await drag(0.2, 0, 0.4, 1)
  await snap(page, '960')
  const first = clips(page, 0).first().locator('.clip-title')
  const top = (await rect(first)).y + 8
  for (const abort of [true, false]) {
    await page.mouse.move(at(0.11), top)
    await page.mouse.down()
    await page.mouse.move(at(0.26), top, { steps: 6 })
    await expect(page.locator('.clip.selected')).toHaveCount(2)
    expect(await intervals(clips(page, 0))).toEqual([
      [24000, cut + 24000],
      [cut, 192000],
    ])
    expect(await intervals(clips(page, 1))).toEqual([[24000, 216000]])
    expect(await intervals(clips(page, 2))).toEqual([[0, 192000]])
    if (abort) await page.keyboard.press('Escape')
    await page.mouse.up()
    if (abort) {
      await expect(page.locator('.lane-selection')).toHaveCount(2)
      expect(await intervals(clips(page, 0))).toEqual([
        [0, cut],
        [cut, 192000],
      ])
      expect(await intervals(clips(page, 1))).toEqual([[0, 192000]])
    }
  }
  await page.keyboard.press('Control+z')
  await expect(page.locator('.lane-selection')).toHaveCount(2)
  await first.click()
  await expect(page.locator('.clip.selected')).toHaveCount(1)
  await expect(page.locator('.range-highlight')).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a ruler selection copies whole clips by Alt-drag, and Ctrl-clicked titles move together without including other rows', async ({
  page,
}) => {
  const { at, drag, errors } = await fixture(page)
  await drag(0.32, -1, 0.52)
  const move = async (row: number) => {
    const top = (await rect(clips(page, row).locator('.clip-title'))).y + 9
    await page.mouse.move(at(0.4), top)
    await page.mouse.down()
    await page.mouse.move(at(0.53), top, { steps: 5 })
    await page.mouse.up()
  }
  await page.keyboard.down('Alt')
  await move(1)
  await page.keyboard.up('Alt')
  await expect(page.locator('.clip.selected')).toHaveCount(3)
  const copied = await intervals(clips(page, 0))
  expect(copied[1][0]).toBeGreaterThan(24000)
  expect(copied[1][1] - copied[1][0]).toBe(192000)
  expect(copied[0]).toEqual([0, 192000])
  for (const i of [1, 2]) expect(await intervals(clips(page, i))).toEqual(copied)
  await page.keyboard.press('Control+z')
  await expect(page.locator('.clip')).toHaveCount(3)
  await expect(page.locator('.range-highlight')).toHaveCount(1)
  await clips(page, 0).locator('.clip-title').click()
  await clips(page, 2)
    .locator('.clip-title')
    .click({ modifiers: ['Control'] })
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await move(0)
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  for (const i of [0, 2]) expect(await intervals(clips(page, i))).toEqual([copied[1]])
  expect(await intervals(clips(page, 1))).toEqual([[0, 192000]])
  expect(errors).toEqual([])
})

test('ruler selection removes only the interval on every editable row and leaves a sample-exact gap, with undo and redo', async ({
  page,
}, info) => {
  const { files, errors, drag } = await fixture(page, 2)
  await clips(page, 1).locator('.clip-title').click()
  await drag(0.68, -1, 0.27)
  const [a, b] = await selection(page)
  expect(a).toBeGreaterThan(50000)
  expect(b - a).toBeGreaterThan(74000)
  await page.screenshot({ path: info.outputPath('ruler.png') })
  await page.keyboard.press('Delete')
  await expect(page.locator('.clip')).toHaveCount(4)
  expect(await frame(page)).toBe(a)
  for (let i = 0; i < 2; i++)
    expect(await intervals(clips(page, i))).toEqual([
      [0, a],
      [b, 192000],
    ])
  await saved(page)
  await page.screenshot({ path: info.outputPath('gap.png') })
  const project = await archive(page)
  for (const t of head(project).song.tracks) {
    const [left, right] = t.clips
    expect(right).toMatchObject({ start: b, offset: b, length: 192000 - b })
    expect(left).toMatchObject({ start: 0, length: a, offset: 0 })
    expect(right.id).not.toEqual(left.id)
  }
  await btn(page, 'Export').click()
  await page.getByLabel('Bit depth', { exact: true }).selectOption('32')
  const download = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const out = decodeDownload(await (await download).path())
  expect(out.frames).toBe(192000)
  let peak = 0
  for (let i = 0; i < out.frames; i++) {
    const sample =
      i >= a && i < b ? 0 : files.reduce((sum, f) => sum + f.buffer.readInt16LE(44 + i * 2) / 32768, 0)
    peak = Math.max(peak, Math.abs(out.samples[2 * i] - sample), Math.abs(out.samples[2 * i + 1] - sample))
  }
  expect(peak).toBe(0)
  await btn(page, 'Done').click()
  await page.keyboard.press('Control+z')
  await expect(page.locator('.clip')).toHaveCount(2)
  expect(await selection(page)).toEqual([a, b])
  await page.keyboard.press('Control+y')
  await expect(page.locator('.clip')).toHaveCount(4)
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(4)
  expect(errors).toEqual([])
})

test('waveform selection crosses exactly two rows, cut and paste preserve timing, and a new target range limits paste', async ({
  page,
}, info) => {
  const { drag, at, y, errors } = await fixture(page)
  await drag(0.24, 2, 0.54, 1)
  await expect(page.locator('.lane-selection')).toHaveCount(2)
  const [a, b] = await selection(page)
  await page.screenshot({ path: info.outputPath('scoped.png') })
  await page.keyboard.press('Control+x')
  await expect(page.locator('.clip')).toHaveCount(5)
  expect(await intervals(clips(page, 0))).toEqual([[0, 192000]])
  for (const i of [1, 2])
    expect(await intervals(clips(page, i))).toEqual([
      [0, a],
      [b, 192000],
    ])
  await page.keyboard.press('Control+v')
  await expect(page.locator('.clip')).toHaveCount(7)
  for (const i of [1, 2])
    expect(await intervals(clips(page, i))).toEqual([
      [0, a],
      [a, b],
      [b, 192000],
    ])
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect(page.locator('.clip')).toHaveCount(3)
  await drag(0.28, 0, 0.58)
  const [from, to] = await selection(page)
  await page.keyboard.press('Control+c')
  await drag(0.62, 1, 0.73)
  const [begin, end] = await selection(page)
  await page.mouse.click(at(0.67), await y(1), { button: 'right' })
  await page.getByRole('menuitem', { name: 'Paste into time selection' }).click()
  await expect(clips(page, 1)).toHaveCount(3)
  const t = head(await archive(page)).song.tracks
  expect(t[1].clips.find((c) => c.start === begin)).toMatchObject({
    assetId: (t[0].clips[0] as { assetId: string }).assetId,
    offset: from,
    length: end - begin,
  })
  expect(t[1].clips.find((c) => c.start === end)).toMatchObject({ offset: end, length: 192000 - end })
  await page.keyboard.press('Control+z')
  await page.mouse.click(at(0.5), await y(2))
  const pos = await frame(page)
  await page.keyboard.press('Control+v')
  await expect(clips(page, 2)).toHaveCount(2)
  expect(await intervals(clips(page, 2))).toEqual([
    [0, 192000],
    [pos, pos + to - from],
  ])
  expect(errors).toEqual([])
})

test('ruler copy works with no whole clips selected, keeps source rows, and undo restores the original time selection', async ({
  page,
}) => {
  const { drag, at, r, errors } = await fixture(page, 2)
  await page.keyboard.press('Escape')
  await expect(page.locator('.clip.selected')).toHaveCount(0)
  await drag(0.2, -1, 0.4)
  const [a, b] = await selection(page)
  await page.keyboard.press('Control+c')
  await page.mouse.click(at(0.57), r.y + 26)
  const f = await frame(page)
  await page.keyboard.press('Control+v')
  await expect(page.locator('.clip')).toHaveCount(4)
  for (let i = 0; i < 2; i++)
    expect(await intervals(clips(page, i))).toEqual([
      [0, 192000],
      [f, f + b - a],
    ])
  await page.keyboard.press('Control+z')
  await expect(page.locator('.clip')).toHaveCount(2)
  await drag(0.21, 1, 0.35)
  const before = await selection(page)
  await page.keyboard.press('Delete')
  await expect(page.locator('.clip')).toHaveCount(3)
  await page.keyboard.press('Control+z')
  await expect(page.locator('.lane-selection')).toHaveCount(1)
  expect(await selection(page)).toEqual(before)
  await page.keyboard.press('Delete')
  expect(await intervals(clips(page, 1))).toEqual([
    [0, before[0]],
    [before[1], 192000],
  ])
  expect(await intervals(clips(page, 0))).toEqual([[0, 192000]])
  expect(errors).toEqual([])
})

test('an empty range does not fall back to a selected clip and a row selection stays scoped after reload', async ({
  page,
}) => {
  const { drag, errors } = await fixture(page)
  await btn(page, 'Zoom out').click()
  await drag(0.63, -1, 0.82)
  await page.keyboard.press('Delete')
  await expect(page.locator('.clip')).toHaveCount(3)
  await drag(0.11, 1, 0.22)
  const [a, b] = await selection(page)
  await page.reload()
  await expect(page.locator('.lane-selection')).toHaveCount(1)
  await page.keyboard.press('Delete')
  await expect(page.locator('.clip')).toHaveCount(4)
  expect(await intervals(clips(page, 1))).toEqual([
    [0, a],
    [b, 192000],
  ])
  expect(errors).toEqual([])
})

test('a range dragged from an empty lane takes keyboard focus from the last control and edits just the crossed rows', async ({
  page,
}) => {
  const { drag, errors } = await fixture(page, 2)
  await btn(page, 'Add audio track').click()
  await page.getByLabel('Scroll timeline').focus()
  await drag(0.7, 2, 0.31, 1)
  await expect(page.locator('.lane-selection')).toHaveCount(2)
  await expect(page.getByLabel('Scroll timeline')).not.toBeFocused()
  await page.keyboard.press('Delete')
  await expect(clips(page, 1)).toHaveCount(2)
  expect(await intervals(clips(page, 0))).toEqual([[0, 192000]])
  await expect(clips(page, 2)).toHaveCount(0)
  expect(errors).toEqual([])
})

test('ruler, blank lane and waveform agree near a line, at the zoomed-out midpoint and between precise grid ticks', async ({
  page,
}) => {
  const { errors } = await fixture(page)
  await page.keyboard.press('g')
  await page.keyboard.press('Home')
  const rulerBox = await rect(ruler(page))
  for (let zoom = 0; zoom < 4; zoom++) await btn(page, 'Zoom out').click()
  const area = await rect(clips(page, 0))
  const pxPerSecond = area.width / 4
  const marks = await ruler(page)
    .locator('canvas')
    .evaluate((el) => {
      const canvas = el as HTMLCanvasElement,
        context = canvas.getContext('2d')!
      const p = canvas.getBoundingClientRect(),
        scale = canvas.width / p.width
      const data = context.getImageData(0, canvas.height - 2, canvas.width, 1).data,
        points: number[] = []
      for (let i = 0; i < canvas.width; i++)
        if (data[i * 4 + 3] > 50 && data[i * 4] > 25) points.push(i / scale)
      return points
    })
  const middle = Math.round((marks[0] + marks[1]) * 0.5)
  expect(middle).toBeGreaterThan(8)
  await page.mouse.click(rulerBox.x + middle, rulerBox.y + 35)
  const cursor = await frame(page)
  expect(Math.abs((cursor * pxPerSecond) / 48000 - middle)).toBeLessThan(0.6)
  await page.mouse.click(rulerBox.x + middle, area.y + 47)
  expect(await frame(page)).toBe(cursor)
  await page.mouse.click(rulerBox.x + Math.round(marks[1]), rulerBox.y + 35)
  const onLine = await frame(page)
  expect(Math.abs((onLine * pxPerSecond) / 48000 - marks[1])).toBeLessThan(0.6)
  await page.keyboard.press('Home')
  await btn(page, 'Fit song').click()
  const fitted = await rect(clips(page, 0))
  await page.mouse.click(rulerBox.x + fitted.width / 2, rulerBox.y + 30)
  await btn(page, 'Zoom in').click()
  await btn(page, 'Zoom in').click()
  const anchor = await rect(clips(page, 0))
  const zoom = fitted.width
  const origin = Number(await page.getByLabel('Scroll timeline').inputValue())
  const x = Math.round(rulerBox.x + (2.01 - origin / 48000) * zoom)
  expect(x).toBeGreaterThan(anchor.x + 6)
  expect(x).toBeLessThan(anchor.x + anchor.width - 6)
  await page.mouse.click(x, rulerBox.y + 28)
  const precise = await frame(page)
  expect(Math.abs(precise / 48000 - 2.01)).toBeLessThan(0.0065)
  await page.mouse.click(x, anchor.y + 43)
  expect(await frame(page)).toBe(precise)
  await page.keyboard.down('Control')
  await page.mouse.click(x, anchor.y + 43)
  await page.keyboard.up('Control')
  const free = await frame(page)
  expect(Math.abs(free / 48000 - 2.01)).toBeLessThan(0.001)
  await expect(page.locator('.clip.selected')).toHaveCount(0)
  await btn(page, 'Add audio track').click()
  const lane = await rect(page.locator('.lane').last())
  await page.mouse.click(x, lane.y + 44)
  expect(await frame(page)).toBe(precise)
  expect(errors).toEqual([])
})
