import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { pack, unpack } from '../../src/storage/archive'
import type { Project } from '../../src/model'
import { Renderer } from '../../src/engine/render'
import { passes } from '../../src/takes'
import { compFixture, micDelay } from '../comp-fixtures'
import { drumFixture, hitFrames, kitLength, protectTail } from '../transient-fixtures'
import { watch } from './support'
import { accessibleMedia } from '../../scripts/media-a11y'

const button = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp('^' + name + '(?: · .*)?$') })
const spin = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true })
async function set(page: Page, name: string, n: number) {
  await spin(page, name).fill(String(n))
  await spin(page, name).press('Enter')
}
async function saved(page: Page) {
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser', { timeout: 18000 })
}
async function load(page: Page, f: { project: Project; asset: { id: string }; blob: Blob }) {
  const errors = watch(page)
  const data = await pack(f.project, new Map([[f.asset.id, f.blob]]), true)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Timing.mixelry',
    mimeType: 'application/x-mixelry',
    buffer: Buffer.from(await data.arrayBuffer()),
  })
  await expect(page.locator('.clip').first()).toBeVisible()
  await saved(page)
  await button(page, 'Fit song').click()
  await page.locator('.clip').first().click()
  return errors
}
async function open(page: Page) {
  await button(page, 'Analysis').click()
  await button(page, 'Beats analysis').click()
  await button(page, 'Grouped drum timing').click()
  await expect(button(page, 'Choose microphone tracks')).toContainText('8 mics')
}
async function snapshot(page: Page) {
  await saved(page)
  await button(page, 'Save portable project').click()
  const save = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  return (await unpack(new Blob([new Uint8Array(readFileSync(await (await save).path()))]))).project
}

test('review kick and snare observations, quantize twenty of twenty-four hits, undo together and preserve eight microphone offsets after reload', async ({
  page,
}, info) => {
  const f = await drumFixture(),
    errors = await load(page, f)
  await open(page)
  await button(page, 'Detect hits on the guide microphones').click()
  await expect(button(page, 'Next hit for review')).toContainText('24 merged')
  const status = page.locator('.drum-commit [role=status]')
  await expect(status).toContainText('0 moving')
  await button(page, 'Select all drum hits').click()
  await expect(status).toContainText('24 moving')
  await button(page, 'Protect a drum interval').click()
  await set(page, 'Protection start frame', protectTail)
  await set(page, 'Protection end frame', kitLength)
  await button(page, 'Protect frames').click()
  await expect(status).toContainText('20 moving · 8 tracks')
  await page.getByRole('combobox', { name: 'Drum fade shape' }).selectOption('linear')
  await set(page, 'Drum pre-roll ms', 400)
  await expect(page.locator('.drum-warning')).toContainText('pre-roll')
  await expect(button(page, 'Apply timing to group')).toBeDisabled()
  await set(page, 'Drum pre-roll ms', 10)
  await expect(button(page, 'Apply timing to group')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('review.png') })
  await accessibleMedia(page, info, '.drum-edit')
  if (info.project.name === 'chrome' || info.project.name === 'msedge') {
    await button(page, 'Preview group timing').click()
    await expect(button(page, 'End drum timing preview')).toBeVisible()
    await button(page, 'Before timing changes').click()
    await expect(button(page, 'Before timing changes')).toHaveAttribute('aria-pressed', 'true')
    await button(page, 'Stop timing audition').click()
    await expect(button(page, 'End drum timing preview')).toHaveCount(0)
  }
  await button(page, 'Apply timing to group').click()
  await expect(page.locator('.toast')).toContainText('Moved 20 hits')
  await button(page, 'Undo').click()
  await expect(button(page, 'Undo')).toBeDisabled()
  await button(page, 'Redo').click()
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip').first()).toBeVisible()
  const result = await snapshot(page)
  expect(result.revisions).toHaveLength(2)
  const latest = head(result).song
  expect(result.revisions[0].song.tracks.map((t) => t.clips.length)).toEqual(Array(8).fill(1))
  for (let mic = 0; mic < 8; mic++) {
    const track = latest.tracks[mic]
    const left = new Float32Array(kitLength)
    new Renderer({ ...latest, tracks: [track] }, f.sources).render(left, left.slice())
    for (const [i, frame] of hitFrames.entries()) {
      const start = frame + mic * micDelay
      const at = i < 20 ? (i + 1) * 12000 - (i % 2) * micDelay + mic * micDelay : start
      expect(left[at]).toBe(f.channels[mic][start])
    }
    expect(left.subarray(protectTail).every((v, i) => v === f.channels[mic][i + protectTail])).toBeTruthy()
  }
  expect(errors).toEqual([])
})

test('an exact swipe followed by a dragged hit keeps all alternate microphone passes and the unselected events', async ({
  page,
}, info) => {
  const f = await compFixture().portable()
  for (const [i, track] of f.song.tracks.entries())
    for (const pass of passes(track, f.group)) pass.hits = [8000, 40000, 72000].map((v) => v + micDelay * i)
  const errors = await load(page, f)
  await page.locator('.clip').first().dblclick()
  await button(page, 'Swipe take 2').focus()
  await page.keyboard.press('Enter')
  await set(page, 'Comp range start', 25000)
  await set(page, 'Comp range end', 57000)
  await button(page, 'Apply comp edit').click()
  await expect(page.locator('.comp-block')).toHaveText(['T4', 'T2', 'T4'])
  await open(page)
  await button(page, 'Use hits from clip markers').click()
  await expect(button(page, 'Next hit for review')).toContainText('3 merged')
  const guide = page.getByRole('slider', { name: 'Grouped transient guide' })
  const rect = (await guide.boundingBox())!,
    x = rect.x + (rect.width * 40000) / 96000,
    y = rect.y + rect.height / 2
  await page.keyboard.down('Shift')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 8, y, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  const field = spin(page, 'Drum target frame')
  const original = Number(await field.inputValue())
  expect(original).toBeGreaterThan(40000)
  await guide.focus()
  await page.keyboard.press('Shift+ArrowLeft')
  await expect(field).toHaveValue(String(original - 1))
  await set(page, 'Drum target frame', 40641)
  await expect(page.locator('.drum-commit [role=status]')).toContainText('1 moving · 8 tracks')
  await page.setViewportSize({ width: 820, height: 740 })
  await page.screenshot({ path: info.outputPath('tablet.png') })
  await button(page, 'Apply timing to group').click()
  await saved(page)
  const result = await snapshot(page)
  expect(result.revisions.map((v) => v.label).slice(-2)).toEqual(['Swipe take 2', 'Move grouped drum hits'])
  const prior = result.revisions.at(-2)!.song
  const after = head(result).song
  for (let mic = 0; mic < 8; mic++) {
    const before = prior.tracks[mic],
      current = after.tracks[mic]
    expect(passes(current, f.group)).toEqual(passes(before, f.group))
    const render = (track: typeof current) => {
      const x = new Float32Array(96000)
      new Renderer({ ...after, tracks: [track] }, f.sources).render(x, x.slice())
      return x
    }
    const a = render(before),
      b = render(current)
    for (const at of [8000, 40000, 72000]) {
      const p = at + micDelay * mic
      expect(b[p + (at === 40000 ? 641 : 0)]).toBe(a[p])
    }
  }
  expect(errors).toEqual([])
})

test('a locked linked microphone is named before detection or mutation', async ({ page }) => {
  const f = await drumFixture()
  f.song.tracks[7].locked = true
  const errors = await load(page, f)
  await open(page)
  await expect(page.locator('.drum-warning')).toContainText('Room R')
  await expect(button(page, 'Detect hits on the guide microphones')).toBeDisabled()
  await expect(button(page, 'Use hits from clip markers')).toBeDisabled()
  await button(page, 'Choose microphone tracks').click()
  await expect(page.getByRole('checkbox', { name: 'Include Room R' })).toBeDisabled()
  const result = await snapshot(page)
  expect(result.revisions).toHaveLength(1)
  expect(errors).toEqual([])
})
