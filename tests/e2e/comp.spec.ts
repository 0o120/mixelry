import { test, expect, type Page, type TestInfo } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { pack, unpack } from '../../src/storage/archive'
import { compLayout } from '../../src/comp'
import { passes } from '../../src/takes'
import { compFixture } from '../comp-fixtures'
import { watch } from './support'
import { accessibleMedia } from '../../scripts/media-a11y'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp('^' + name + '(?: · .*)?$') })
const number = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true })
async function fill(page: Page, name: string, value: number) {
  const input = number(page, name)
  await input.fill(String(value))
  await input.press('Enter')
}
async function saved(page: Page) {
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser', { timeout: 20000 })
}
async function fixture(
  page: Page,
  variant: 'linked' | 'missing' | 'locked' | 'legacy' = 'linked',
  long = false,
) {
  const errors = watch(page)
  const { song, project, blob, asset, group } = await (
    long ? compFixture(8, 8000, 30 * 48000) : compFixture(variant === 'linked' ? 8 : 3)
  ).portable()
  if (variant === 'missing') song.tracks[2].clips.splice(1, 1)
  if (variant === 'locked') song.tracks[2].locked = true
  if (variant === 'legacy')
    for (let i = 1; i < 3; i++)
      for (const c of song.tracks[i].clips) if (c.kind === 'audio') c.take!.group = 'mic-' + i
  const file = await pack(project, new Map([[asset.id, blob]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Mics.mixelry',
    mimeType: 'application/x-mixelry',
    buffer: Buffer.from(await file.arrayBuffer()),
  })
  await expect(page.locator('.clip')).toHaveCount(song.tracks.length)
  await saved(page)
  await button(page, 'Fit song').click()
  await page.getByRole('combobox', { name: 'Snap', exact: true }).selectOption('960')
  await page.locator('.clip').first().dblclick()
  await expect(page.locator('.take-row')).toHaveCount(4)
  return { errors, group }
}
async function copy(page: Page) {
  await saved(page)
  await button(page, 'Save portable project').click()
  const done = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const file = readFileSync(await (await done).path())
  return (await unpack(new Blob([new Uint8Array(file)]))).project
}
async function swipe(page: Page, pass: number, a: number, b: number, cancel = false) {
  const wave = button(page, 'Swipe take ' + pass)
  await wave.scrollIntoViewIfNeeded()
  const r = (await wave.boundingBox())!
  const x = (n: number) => r.x + Math.max(1, Math.min(r.width - 1, n * r.width))
  const y = r.y + r.height / 2
  await page.mouse.move(x(a), y)
  await page.mouse.down()
  await page.mouse.move(x(b), y, { steps: 6 })
  if (cancel) await page.keyboard.press('Escape')
  await page.mouse.up()
}
async function layout(page: Page, info: TestInfo, name: string) {
  const boxes = await page
    .locator('.comp-editor')
    .evaluate((el) => ({ w: el.clientWidth, content: el.scrollWidth }))
  expect(boxes.content).toBeLessThanOrEqual(boxes.w + 2)
  await page.screenshot({ path: info.outputPath(name + '.png') })
}
test('three swipes, a cancelled change, seam drag and precise fade update stay linked after one-step undo and reload', async ({
  page,
}, info) => {
  const { errors, group } = await fixture(page)
  await expect(button(page, 'Link microphones')).toContainText('8 mics')
  await layout(page, info, 'takes')
  await swipe(page, 1, 0, 0.25)
  await expect(page.locator('.comp-block')).toHaveText(['T1', 'T4'])
  await swipe(page, 2, 0.25, 0.5)
  await expect(page.locator('.comp-block')).toHaveText(['T1', 'T2', 'T4'])
  await swipe(page, 3, 1, 0.5)
  await expect(page.locator('.comp-block')).toHaveText(['T1', 'T2', 'T3'])
  await swipe(page, 4, 0.25, 0.75, true)
  await expect(page.locator('.comp-block')).toHaveText(['T1', 'T2', 'T3'])
  await button(page, 'Undo').click()
  await expect(page.locator('.comp-block')).toHaveText(['T1', 'T2', 'T4'])
  await button(page, 'Redo').click()
  await expect(page.locator('.comp-block')).toHaveText(['T1', 'T2', 'T3'])
  const seam = button(page, 'Adjust seam 2')
  const r = (await seam.boundingBox())!,
    bar = (await page.locator('.comp-map').boundingBox())!
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
  await page.mouse.down()
  await page.mouse.move(bar.x + 0.75 * bar.width, r.y + r.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect(seam).toHaveAttribute('title', /72000 fr/)
  await seam.focus()
  await page.keyboard.press('Enter')
  await fill(page, 'Comp seam frame', 71113)
  await fill(page, 'Selected crossfade frames', 327)
  await layout(page, info, 'seam')
  await accessibleMedia(page, info, '.comp-editor')
  await button(page, 'Apply comp edit').click()
  await expect(seam).toHaveAttribute('title', /71113 fr · 327 fr/)
  await button(page, 'Undo').click()
  await expect(seam).toHaveAttribute('title', /72000 fr · 240 fr/)
  await button(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(24)
  const project = await copy(page)
  const latest = head(project).song
  expect(project.revisions.slice(-5).map((v) => v.label)).toEqual([
    'Swipe take 1',
    'Swipe take 2',
    'Swipe take 3',
    'Adjust comp seam',
    'Adjust comp seam',
  ])
  for (const t of latest.tracks) {
    const map = compLayout(t, group, project.assets)
    expect(map.layers.map((p) => p.pass)).toEqual([1, 2, 3])
    expect(map.seams.map((p) => [p.frame, p.fade])).toEqual([
      [24000, 240],
      [71113, 327],
    ])
    expect(passes(t, group).filter((c) => c.muted)).toHaveLength(4)
  }
  expect(errors).toEqual([])
})

for (const variant of ['missing', 'locked'] as const)
  test('recoverable ' + variant + ' microphone blocks the entire swipe', async ({ page }) => {
    const { errors } = await fixture(page, variant)
    await swipe(page, 2, 0.25, 0.75)
    await expect(page.locator('.comp-error')).toContainText('Mic 3')
    await expect(page.locator('.clip')).toHaveCount(3)
    await expect(button(page, 'Choose take 4')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Link microphones').click()
    await expect(page.locator('.comp-mic').filter({ hasText: 'Mic 3' })).toContainText(
      variant === 'locked' ? 'Locked' : 'Missing take 2',
    )
    if (variant === 'missing') {
      await page.getByRole('checkbox', { name: 'Link Mic 3' }).uncheck()
      await button(page, 'Apply microphone links').click()
      await swipe(page, 2, 0.25, 0.75)
      await expect(page.locator('.clip')).toHaveCount(7)
    } else {
      await button(page, 'Cancel microphone links').click()
      const project = await copy(page)
      expect(project.revisions).toHaveLength(1)
    }
    expect(errors).toEqual([])
  })

test('legacy take stacks stay independent until explicitly linked, and precise keyboard comping works at tablet width', async ({
  page,
}, info) => {
  const { errors } = await fixture(page, 'legacy')
  await expect(button(page, 'Link microphones')).toContainText('Link mics')
  await button(page, 'Link microphones').click()
  await page.getByRole('checkbox', { name: 'Link Mic 2' }).check()
  await button(page, 'Apply microphone links').click()
  await expect(button(page, 'Link microphones')).toContainText('2 mics')
  await page.setViewportSize({ width: 820, height: 740 })
  await button(page, 'Swipe take 2').focus()
  await page.keyboard.press('Enter')
  await fill(page, 'Comp range start', 12000)
  await fill(page, 'Comp range end', 36000)
  await layout(page, info, 'tablet')
  await button(page, 'Apply comp edit').click()
  await expect(page.locator('.clip')).toHaveCount(7)
  await button(page, 'Choose take 3').click()
  await expect(page.locator('.clip')).toHaveCount(3)
  await button(page, 'Choose edited comp').click()
  await expect(page.locator('.clip')).toHaveCount(7)
  expect(errors).toEqual([])
})

test('audition before and after a linked swipe is temporary and closing the editor leaves every pass untouched', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Use the muted Chromium virtual sink for this live-only check.')
  const { errors } = await fixture(page)
  await button(page, 'Swipe take 1').focus()
  await page.keyboard.press('Enter')
  await button(page, 'Preview linked comp').click()
  const ending = button(page, 'End take comp preview')
  await expect(ending).toBeVisible()
  await button(page, 'Hear current comp').click()
  await expect(button(page, 'Hear current comp')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Preview linked comp').click()
  await expect(button(page, 'Preview linked comp')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Audio clip').click()
  await expect(ending).toHaveCount(0)
  await expect
    .poll(() => page.locator('.clip-preview canvas').evaluate((c) => c.clientWidth))
    .toBeGreaterThan(300)
  const project = await copy(page)
  expect(project.revisions).toHaveLength(1)
  expect(head(project).song.tracks.filter((t) => t.clips.filter((c) => !c.muted).length === 1)).toHaveLength(
    8,
  )
  expect(errors).toEqual([])
})

test('ordinary trim after swipe keeps all eight selected microphone pieces aligned and the underlying passes whole', async ({
  page,
}) => {
  const { errors, group } = await fixture(page)
  await swipe(page, 1, 0, 0.5)
  await expect(page.locator('.comp-block')).toHaveText(['T1', 'T4'])
  const first = page.locator('.clip').first()
  await first.click()
  await expect(page.locator('.statusbar .hint')).toContainText('8 selected')
  const r = (await first.boundingBox())!
  await page.mouse.move(r.x + 2, r.y + r.height / 2)
  await page.mouse.down()
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 6 })
  await page.mouse.up()
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(16)
  const project = await copy(page)
  for (const t of head(project).song.tracks) {
    const layout = compLayout(t, group, project.assets)
    expect(layout.layers[0].start).toBe(24000)
    expect(layout.seams[0].frame).toBe(48000)
    expect(passes(t, group).every((c) => c.muted && c.length === 96000)).toBeTruthy()
  }
  expect(errors).toEqual([])
})

if (process.env.MX_COMP_BENCH === '1')
  test('measure 100 pointer releases over eight simultaneous microphone lanes', async ({ page }, info) => {
    test.setTimeout(240000)
    const all: number[] = []
    for (const long of [false, true]) {
      const { errors } = await fixture(page, 'linked', long)
      const probe = await page.evaluateHandle(() => {
        const values: number[] = []
        window.addEventListener(
          'pointerup',
          (event) => {
            if (!(event.target instanceof Element) || !event.target.closest('.comp-editor')) return
            const began = performance.now()
            function tick() {
              if (
                document.querySelector('.busy') ||
                document.querySelector('.save-status')?.textContent === 'Editing…'
              )
                requestAnimationFrame(tick)
              else values.push(performance.now() - began)
            }
            requestAnimationFrame(tick)
          },
          true,
        )
        return values
      })
      for (let i = 0; i < 50; i++) {
        await swipe(page, (i % 2) + 1, 0.25, 0.75)
        await expect(page.locator('.comp-block')).toHaveText(['T4', 'T' + ((i % 2) + 1), 'T4'])
      }
      await saved(page)
      const values = await probe.jsonValue()
      expect(values).toHaveLength(50)
      all.push(...values)
      await info.attach(long ? '30 s' : '2 s', {
        body: JSON.stringify(values),
        contentType: 'application/json',
      })
      expect(errors).toEqual([])
    }
    all.sort((a, b) => a - b)
    console.log(
      'Swipe release to next unblocked frame (ms)',
      JSON.stringify({ samples: all.length, median: all[49], p95: all[94], max: all.at(-1) }),
    )
  })
