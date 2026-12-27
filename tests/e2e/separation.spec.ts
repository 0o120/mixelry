import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { watch } from './support'
import { wave } from './signals'
import type { Project } from '../../src/model'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Separate source' })
const weights = process.env.MX_SPLEETER_DIR
const input = wave(44100, 1.5, 37, 2)
const runtime = /\/(?:ort-wasm-|separation-worker-)/
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
async function prepare(page: Page) {
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByLabel('Choose audio or project files', { exact: true }).setInputFiles({
    name: 'Probe.wav',
    mimeType: 'audio/wav',
    buffer: input,
  })
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await button(page, 'Clip editor').click()
}
async function choose(page: Page) {
  const picker = page.waitForEvent('filechooser')
  await button(page, 'Choose model files').click()
  return picker
}

test('source separation loads no runtime at boot and rejects the wrong local weights', async ({
  page,
}, info) => {
  const errors = watch(page)
  const assets: string[] = []
  page.on('request', (request) => {
    if (runtime.test(request.url())) assets.push(request.url())
  })
  await prepare(page)
  await button(page, 'Separate source').click()
  await expect(dialog(page)).toContainText('Probe.wav')
  await expect(button(page, 'Estimate sources')).toHaveCount(0)
  await (
    await choose(page)
  ).setFiles({
    name: 'vocals.onnx',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([1, 2, 3]),
  })
  await expect(dialog(page).getByRole('alert')).toContainText('Choose both original FP32 files')
  await page.screenshot({ path: 'artifacts/separation-' + info.project.name + '-weights.png' })
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(assets).toEqual([])
  expect(errors).toEqual([])
})

if (weights) {
  const pair = ['vocals.onnx', 'accompaniment.onnx'].map((name) => resolve(weights, name))

  test('local model cancellation, estimates, one-step undo and portable source alignment', async ({
    page,
  }, info) => {
    test.setTimeout(125000)
    const errors = watch(page)
    await prepare(page)
    for (const [name, value] of [
      ['Clip start', '171'],
      ['Fade in', '13'],
      ['Clip gain', '-4.5'],
    ]) {
      const field = page.getByRole('spinbutton', { name, exact: true })
      await field.fill(value)
      await field.press('Enter')
    }
    await saved(page)
    await button(page, 'Separate source').click()
    await (await choose(page)).setFiles(pair)
    await button(page, 'Estimate sources').click()
    await button(page, 'Cancel').click()
    await expect(page.locator('.toast')).toContainText('Cancelled')
    await expect(page.locator('.clip')).toHaveCount(1)
    await button(page, 'Separate source').click()
    await (await choose(page)).setFiles(pair)
    await button(page, 'Estimate sources').click()
    await expect(page.locator('.busy')).toHaveCount(0, { timeout: 90000 })
    await expect(page.locator('.clip')).toHaveCount(3)
    await saved(page)
    for (const role of ['Vocals', 'Accompaniment']) {
      await expect(button(page, 'Mute ' + role + ' · Probe')).toHaveAttribute('aria-pressed', 'true')
    }
    await expect(button(page, 'Mute Probe')).toHaveAttribute('aria-pressed', 'false')
    await page.screenshot({ path: 'artifacts/separation-' + info.project.name + '-estimates.png' })
    await button(page, 'Undo').click()
    await expect(page.locator('.clip')).toHaveCount(1)
    await button(page, 'Redo').click()
    await expect(page.locator('.clip')).toHaveCount(3)
    await saved(page)
    await page.reload()
    await expect(page.locator('.clip')).toHaveCount(3)
    await button(page, 'Save portable project').click()
    const transfer = page.waitForEvent('download')
    await button(page, 'Download full history').click()
    const file = readFileSync(await (await transfer).path())
    const end = 48 + file.readUInt32LE(12)
    const project: Project = JSON.parse(file.toString('utf8', 48, end)).project
    const current = project.revisions.find((revision) => revision.id === project.head)!
    expect(current.label).toBe('Separate source')
    const [original, voice, rest] = current.song.tracks.map((track) => track.clips[0])
    if (original.kind !== 'audio' || voice.kind !== 'audio' || rest.kind !== 'audio')
      throw new Error('Expected audio clips.')
    for (const clip of [original, voice, rest]) {
      expect(clip.start).toBe(171)
      expect(clip.offset).toBe(0)
      expect(clip.fadeIn).toBe(13)
      expect(clip.gainDb).toBe(-4.5)
      expect(clip.length).toBe(72000)
    }
    const originals = new Map<string, Buffer>()
    let cursor = end
    for (const id of Object.keys(project.assets).sort()) {
      const asset = project.assets[id]
      expect(asset.frames).toBe(66150)
      expect(asset.rate).toBe(44100)
      expect(asset.channels).toBe(2)
      originals.set(id, file.subarray(cursor, cursor + asset.size))
      cursor += asset.size
    }
    expect(cursor).toBe(file.length)
    expect(originals.size).toBe(3)
    expect(originals.get(original.assetId)!.equals(input)).toBeTruthy()
    const a = originals.get(voice.assetId)!,
      b = originals.get(rest.assetId)!
    expect(a.readUInt16LE(20)).toBe(3)
    expect(b.readUInt16LE(20)).toBe(3)
    let peak = 0,
      voiceEnergy = 0,
      restEnergy = 0
    for (let i = 0; i < 2 * 66150; i++) {
      const voice = a.readFloatLE(56 + i * 4),
        rest = b.readFloatLE(56 + i * 4)
      peak = Math.max(peak, Math.abs(input.readInt16LE(44 + i * 2) / 32768 - voice - rest))
      voiceEnergy += voice * voice
      restEnergy += rest * rest
    }
    expect(voiceEnergy).toBeGreaterThan(0.0001)
    expect(restEnergy).toBeGreaterThan(0.0001)
    expect(peak).toBeLessThan(2e-7)
    console.log('Real model source recombination', peak, voiceEnergy, restEnergy)
    expect(errors).toEqual([])
  })

  test('optional inference cache supports model execution offline and excludes weight files', async ({
    page,
    context,
  }) => {
    test.setTimeout(125000)
    const errors = watch(page)
    await prepare(page)
    await button(page, 'Separate source').click()
    await dialog(page).locator('summary').filter({ hasText: 'Offline runtime' }).click()
    await button(page, 'Cache separation runtime').click()
    await expect(button(page, 'Remove separation cache')).toBeVisible({ timeout: 70000 })
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    const paths = await page.evaluate(async () => {
      const urls: string[] = []
      for (const key of await caches.keys()) {
        for (const request of await (await caches.open(key)).keys()) urls.push(request.url)
      }
      return urls
    })
    expect(paths.filter((path) => runtime.test(path))).toHaveLength(2)
    expect(paths.some((url) => url.includes('.onnx'))).toBeFalsy()
    await context.setOffline(true)
    try {
      await page.reload()
      await saved(page)
      await page.locator('.clip').first().click()
      await button(page, 'Clip editor').click()
      await button(page, 'Separate source').click()
      await (await choose(page)).setFiles(pair)
      await button(page, 'Estimate sources').click()
      await expect(page.locator('.busy')).toHaveCount(0, { timeout: 90000 })
      await expect(page.locator('.clip')).toHaveCount(3)
      await saved(page)
    } finally {
      await context.setOffline(false)
    }
    expect(errors).toEqual([])
  })
}
