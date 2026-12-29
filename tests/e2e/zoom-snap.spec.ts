import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { unpackProject } from '../../src/storage'
import { wave } from './signals'
import { watch } from './support'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const snap = (p: Page) => p.getByRole('combobox', { name: 'Snap', exact: true })
const clip = (p: Page) => p.locator('.clip').first()
async function start(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p
    .getByLabel('Choose audio or project files', { exact: true })
    .setInputFiles({ name: 'Grid pulse.wav', buffer: wave(48000, 1.5), mimeType: 'audio/wav' })
  await expect(clip(p)).toHaveAccessibleName(/0 to 72000 frames/)
  await expect(snap(p)).toHaveValue('-4')
  return errors
}
// Read pixels from both independently painted canvases rather than
// duplicating the application's choice of resolution in the test.
async function marks(p: Page) {
  return p.locator('.timeline canvas.grid-canvas').evaluateAll((elements) =>
    elements.map((el) => {
      const canvas = el as HTMLCanvasElement,
        box = canvas.getBoundingClientRect()
      const ratio = canvas.width / box.width
      const pixels = canvas
        .getContext('2d')!
        .getImageData(
          0,
          el.closest('.ruler') ? canvas.height - 2 : Math.round(30 * ratio),
          canvas.width,
          1,
        ).data
      const lines: number[] = []
      let active = false
      for (let i = 0; i < canvas.width; i++) {
        const k = i * 4
        const line = pixels[k + 3] > 30 && pixels[k] > 20
        if (line && !active) lines.push(i / ratio)
        active = line
      }
      return lines
    }),
  )
}
async function drag(p: Page, dx: number, mode: 'move' | 'trim' | 'stretch' = 'move', free = false) {
  const rect = (await clip(p).boundingBox())!
  const x = rect.x + (mode === 'move' ? Math.min(90, rect.width * 0.45) : 3),
    y = rect.y + (mode === 'move' ? 9 : rect.height * 0.58)
  if (free) await p.keyboard.down('Shift')
  if (mode === 'stretch') await p.keyboard.down('Control')
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + dx, y, { steps: 5 })
  const guide = p.locator('.snap-line')
  if (free || (await snap(p).inputValue()) === '0') await expect(guide).toHaveCount(0)
  else {
    await expect(guide).toHaveCount(1)
    const marker = Number(await guide.getAttribute('data-snap-frame'))
    expect(marker).toBe(await firstFrame(p))
    const line = await guide.boundingBox()
    expect(Math.abs(line!.x - (await clip(p).boundingBox())!.x)).toBeLessThan(1.6)
  }
  await p.mouse.up()
  await expect(guide).toHaveCount(0)
  if (mode === 'stretch') await p.keyboard.up('Control')
  if (free) await p.keyboard.up('Shift')
}
const firstFrame = async (p: Page) =>
  Number((await clip(p).getAttribute('aria-label'))!.match(/(\d+) to/)![1])
test('default snap follows painted grid lines at successive zoom levels for clip moves, edges, ruler and keyboard', async ({
  page,
}) => {
  const errors = await start(page)
  const ruler = page.locator('.ruler')
  const box = (await ruler.boundingBox())!
  const steps: number[] = []
  for (let level = 0; level < 5; level++) {
    await page.keyboard.press('Home')
    if (level === 0) await btn(page, 'Zoom out').click()
    else if (level === 4) await page.keyboard.press('Shift+f')
    else await btn(page, 'Zoom in').click()
    const [ticks, lanes] = await marks(page)
    expect(ticks[0]).toBeLessThan(1)
    expect(ticks[1]).toBeGreaterThan(6)
    expect(Math.abs(ticks[1] - lanes[1])).toBeLessThan(1.1)
    const dx = ticks[1] + 2
    // At the widest view two pixels can exceed 10 ms. Seek closer to
    // the tick there. Clip moves still catch the tick at the full offset.
    await page.mouse.click(box.x + ticks[1] + (level === 0 ? 1 : 2), box.y + box.height - 4)
    const frame = Number(await ruler.getAttribute('aria-valuenow'))
    expect(frame).toBeGreaterThan(0)
    steps.push(frame)
    await drag(page, dx)
    expect(await firstFrame(page)).toBe(frame)
    expect(Math.abs((await clip(page).boundingBox())!.x - box.x - ticks[1])).toBeLessThan(1.7)
    await page.keyboard.press('Control+z')
    expect(await firstFrame(page)).toBe(0)
    await page.keyboard.press('Shift+ArrowRight')
    expect(await firstFrame(page)).toBe(frame)
    await page.keyboard.press('Control+z')
    if (level === 2 || level === 3) {
      for (const type of ['trim', 'stretch'] as const) {
        await drag(page, dx, type)
        await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
        expect(await firstFrame(page)).toBe(frame)
        await page.keyboard.press('Control+z')
        expect(await firstFrame(page)).toBe(0)
      }
    }
  }
  console.log('One visible division in project frames', steps)
  for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeLessThan(steps[i - 1])
  expect(steps.at(-1)).toBe(1)
  expect(errors).toEqual([])
})
test('magnet enables visible grid, G resets relative and fixed modes, wheel zoom and off remain precise', async ({
  page,
}) => {
  const errors = await start(page)
  const toggle = btn(page, 'Toggle snapping')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await toggle.click()
  await expect(snap(page)).toHaveValue('0')
  await drag(page, 37)
  const free = await firstFrame(page)
  expect(free % 3000).not.toBe(0)
  await page.keyboard.press('Control+z')
  await toggle.click()
  await expect(snap(page)).toHaveValue('-4')
  await snap(page).selectOption('960')
  await drag(page, 42)
  expect(await firstFrame(page)).toBe(0)
  await btn(page, 'Snap relative to clip position').click()
  await page.keyboard.press('g')
  await expect(snap(page)).toHaveValue('-4')
  await expect(btn(page, 'Snap relative to clip position')).toHaveAttribute('aria-pressed', 'false')
  const z = page.getByLabel('Horizontal zoom')
  const before = Number(await z.inputValue())
  const b = (await page.locator('.ruler').boundingBox())!
  await page.mouse.move(b.x + 1, b.y + 14)
  await page.mouse.wheel(0, -215)
  await expect.poll(async () => Number(await z.inputValue())).toBeGreaterThan(before + 0.4)
  await page.keyboard.press('Home')
  const [ticks] = await marks(page)
  await drag(page, ticks[1] + 2)
  const landed = await firstFrame(page)
  expect(landed).toBeGreaterThan(0)
  expect(landed).toBeLessThan(6000)
  await page.keyboard.press('Control+z')
  await drag(page, ticks[1] + 3, 'move', true)
  expect(await firstFrame(page)).not.toBe(landed)
  await page.reload()
  await expect(snap(page)).toHaveValue('-4')
  expect(errors).toEqual([])
})

test('a panned view reports the actual offscreen start and the current sample spacing during a move', async ({
  page,
}) => {
  const errors = await start(page)
  await page.keyboard.press('Home')
  // Imported audio opens fitted to two seconds at this desktop viewport.
  for (let n = 0; n < 2; n++) await btn(page, 'Zoom in').click()
  const bounds = (await clip(page).boundingBox())!
  const x = bounds.x + 140
  const y = bounds.y + 9
  await page.mouse.move(x, y)
  await page.mouse.wheel(220, 0)
  const scroll = page.getByLabel('Scroll timeline')
  await expect.poll(async () => Number(await scroll.inputValue())).toBeGreaterThan(1024)
  const [ticks, lanes] = await marks(page)
  const dx = ticks[3] - ticks[2]
  expect(Math.abs(dx - (lanes[3] - lanes[2]))).toBeLessThan(1.1)
  expect(dx).toBeGreaterThan(12)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 4 })
  expect(await firstFrame(page)).toBe(512)
  const guide = page.locator('.snap-line')
  await expect(guide).toHaveAttribute('data-snap-frame', '512')
  await expect(guide).toContainText('← 512 fr')
  const tag = (await guide.locator('span').boundingBox())!
  expect(tag.x).toBeGreaterThanOrEqual(bounds.x)
  expect(tag.x + tag.width).toBeLessThan(bounds.x + bounds.width)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(guide).toHaveCount(0)
  expect(await firstFrame(page)).toBe(0)
  const spacing = page.locator('.grid-spacing')
  await expect(spacing).toHaveText('Grid 512 fr')
  await btn(page, 'Zoom out').click()
  await expect(spacing).toHaveText('Grid 1/64')
  await snap(page).selectOption('960')
  await expect(spacing).toHaveCount(0)
  await page.keyboard.press('g')
  await expect(spacing).toHaveText('Grid 1/64')
  await page.keyboard.press('Shift+f')
  await expect(spacing).toHaveText('Grid 1 fr')
  expect(errors).toEqual([])
})

test('a delayed autosave cannot publish the wrong zoomed edit or block the portable copy', async ({
  page,
}) => {
  const errors = await start(page)
  const state = page.locator('.save-status')
  const html = page.locator('html')
  await expect(state).toHaveText('Saved in this browser')
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage
    let count = 0,
      pending = true
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (StructuredSerializeOptions | Transferable[])?]
    ) {
      if ((args[0] as { op?: string })?.op === 'commit' && count < 2) {
        document.documentElement.dataset.held = String(++count)
        window.addEventListener(
          'send-revision',
          () => {
            if (count === 2) pending = false
            Reflect.apply(post, this, args)
          },
          { once: true },
        )
        return
      }
      Reflect.apply(post, this, args)
    }
    const status = document.querySelector('.save-status')!
    new MutationObserver(() => {
      if (count && pending && status.textContent === 'Saved in this browser')
        document.documentElement.dataset.stale = 'yes'
    }).observe(status, { childList: true, subtree: true, characterData: true })
  })
  const release = () => page.evaluate(() => window.dispatchEvent(new Event('send-revision')))
  await page.keyboard.press('Home')
  let [ticks] = await marks(page)
  await drag(page, ticks[1] + 1)
  expect(await firstFrame(page)).toBe(3000)
  await expect(html).toHaveAttribute('data-held', '1')
  await expect(state).toHaveText('Saving…')
  await btn(page, 'Zoom in').click()
  ;[ticks] = await marks(page)
  await drag(page, ticks[1] + 1)
  expect(await firstFrame(page)).toBe(4500)
  await page.keyboard.press('Control+z')
  expect(await firstFrame(page)).toBe(3000)
  await page.keyboard.press('Control+Shift+z')
  expect(await firstFrame(page)).toBe(4500)
  await page.keyboard.press('Shift+ArrowRight')
  expect(await firstFrame(page)).toBe(6000)
  await expect(state).toHaveText('Unsaved changes')
  await btn(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const data = readFileSync(await (await event).path())
  const { project } = await unpackProject(new Blob([new Uint8Array(data)]))
  expect(head(project).song.tracks[0].clips[0].start).toBe(6000)
  expect(project.revisions.slice(-3).map((r) => r.song.tracks[0].clips[0].start)).toEqual([3000, 4500, 6000])
  await release()
  await expect(html).toHaveAttribute('data-held', '2')
  await expect(state).toHaveText('Saving…')
  await expect(html).not.toHaveAttribute('data-stale', 'yes')
  await release()
  await expect(state).toHaveText('Saved in this browser')
  await page.reload()
  await expect(state).toHaveText('Saved in this browser')
  expect(await firstFrame(page)).toBe(6000)
  await page.keyboard.press('Control+z')
  expect(await firstFrame(page)).toBe(4500)
  await page.keyboard.press('Control+z')
  expect(await firstFrame(page)).toBe(3000)
  await expect(state).toHaveText('Saved in this browser')
  expect(errors).toEqual([])
})
