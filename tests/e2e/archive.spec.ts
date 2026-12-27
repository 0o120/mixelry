import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { Project } from '../../src/model'
import { head } from '../../src/domain'
import { watch } from './support'
import { signalFile, decodeDownload } from './signals'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function saveVersion(page: Page, name: string, branch: string) {
  await btn(page, 'Versions').click()
  await page.getByLabel('Version name', { exact: true }).fill(name)
  await page.getByRole('combobox', { name: 'Branch', exact: true }).fill(branch)
  await btn(page, 'Save version').click()
  await expect(page.locator('.revision').filter({ hasText: name })).toContainText('current')
  await btn(page, 'Close').click()
}
async function archive(page: Page, full = true) {
  await btn(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await btn(page, full ? 'Download full history' : 'Download current revision only').click()
  const file = await event
  expect(file.suggestedFilename()).toMatch(/\.mixelry$/)
  const buffer = readFileSync(await file.path())
  expect(buffer.toString('ascii', 0, 7)).toBe('MIXELRY')
  const manifest = JSON.parse(buffer.toString('utf8', 48, 48 + buffer.readUInt32LE(12))) as {
    project: Project
    history: string
  }
  expect(manifest.history).toBe(full ? 'full' : 'current')
  return { buffer, p: manifest.project }
}
async function bounce(page: Page, label: string) {
  await btn(page, 'Export').click()
  const event = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const file = await event
  const path = 'artifacts/' + label + '.wav'
  await file.saveAs(path)
  await expect(page.locator('.busy')).toHaveCount(0)
  if (await page.getByRole('dialog').count()) await btn(page, 'Close').click()
  return decodeDownload(path)
}
async function drop(page: Page) {
  const data = ['Drift check.wav', 'Pulse stereo.flac'].map((name) => ({
    name,
    body: readFileSync(signalFile(name)).toString('base64'),
  }))
  const files = await page.evaluateHandle((list) => {
    const dt = new DataTransfer()
    for (const { name, body } of list) {
      const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
      dt.items.add(new File([bytes], name, { type: name.endsWith('wav') ? 'audio/wav' : 'audio/flac' }))
    }
    return dt
  }, data)
  await page.locator('.timeline').dispatchEvent('drop', { dataTransfer: files })
  await files.dispose()
}
test('drop, automate, branch, compare, restore and stage portable import in a fresh origin', async ({
  page,
  browser,
  baseURL,
}, info) => {
  const errors = watch(page)
  const webkit = info.project.name === 'webkit'
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await drop(page)
  await expect(page.locator('.clip')).toHaveCount(2)
  await page.getByRole('spinbutton', { name: 'Tempo BPM' }).fill('111')
  await page.getByRole('spinbutton', { name: 'Tempo BPM' }).press('Enter')
  await btn(page, 'Add instrument track').click()
  await btn(page, 'Add note at cursor').click()
  await btn(page, 'Collapse lower panel').click()
  await btn(page, 'Effects · Drift check').click()
  await page.getByRole('combobox', { name: 'Add effect' }).selectOption('eq')
  await btn(page, 'Send to shared delay').click()
  await btn(page, 'Close inspector').click()
  await btn(page, 'Automation · Drift check').click()
  const graph = page.locator('.automation-graph')
  const r = (await graph.boundingBox())!
  for (const [x, y] of [
    [0.04, 0.28],
    [0.41, 0.6],
    [0.68, 0.22],
  ])
    await page.mouse.click(r.x + r.width * x, r.y + r.height * y)
  const points = page.locator('.auto-point')
  await expect(points).toHaveCount(3)
  await points.first().click()
  const curve = page.getByRole('spinbutton', { name: 'Point curve' })
  await curve.fill('0.6')
  await curve.press('Enter')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-automation.png' })
  await btn(page, 'Collapse lower panel').click()
  await saveVersion(page, 'Original', 'Main')
  await btn(page, 'Mute Pulse stereo').click()
  await saveVersion(page, 'Filtered', 'Alternate')
  await btn(page, 'Versions').click()
  await page.locator('.revision').filter({ hasText: 'Original' }).click()
  await expect(page.locator('.diff')).toContainText('unmuted')
  if (!webkit) {
    await btn(page, 'Listen B · Saved').click()
    await btn(page, 'Play comparison').click()
    await expect(page.locator('#transport-state')).toHaveText('Playing')
    await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:0[0-9]\.[1-9]/)
    await btn(page, 'Listen A · Current').click()
    await btn(page, 'Listen to difference · A − B').click()
    await btn(page, 'Play comparison').click()
  }
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-versions.png' })
  await btn(page, 'Restore version').click()
  await expect(btn(page, 'Mute Pulse stereo')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(3)
  const before = await bounce(page, info.project.name + '-source')
  const { buffer, p } = await archive(page)
  expect(p.revisions.filter((r) => r.snapshot).map((r) => r.snapshot)).toEqual(['Original', 'Filtered'])
  const song = head(p).song
  expect(song.tracks[0].effects[0].type).toBe('eq')
  expect(song.tracks[0].sends[0].to).toBe(song.tracks[3].id)
  expect(song.tracks[0].automation[0].points[0].curve).toBe(0.6)
  expect(song.tracks[0].clips[0].length).toBe(192000)
  expect(song.tracks[1].muted).toBe(false)
  expect(song.tempo[0].bpm).toBe(111)
  expect(song.tracks[2].instrument?.type).toBe('synth')
  expect(Object.keys(p.assets)).toHaveLength(2)
  const latest = await archive(page, false)
  expect(latest.p.revisions).toHaveLength(1)
  expect(latest.p.revisions[0].parent).toBeNull()
  const other = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 768 } })
  try {
    const fresh = await other.newPage()
    const newErrors = watch(fresh)
    const url = new URL(baseURL!)
    url.port = String(+url.port + 1)
    url.pathname = url.pathname === '/' ? '/mixelry/' : '/'
    await fresh.goto(url.href)
    await expect(fresh.locator('.busy')).toHaveCount(0)
    await expect(fresh.locator('.clip')).toHaveCount(0)
    const input = fresh.locator('input[type=file]')
    await input.setInputFiles({ name: 'Full.mixelry', mimeType: 'application/octet-stream', buffer })
    await expect(fresh.locator('.clip')).toHaveCount(3)
    await expect(fresh.locator('.save-status')).toHaveText('Saved in this browser')
    const restored = await archive(fresh)
    expect(restored.p.id).not.toBe(p.id)
    expect(restored.p.revisions).toEqual(p.revisions)
    const after = await bounce(fresh, info.project.name + '-portable')
    expect(after.frames).toBe(before.frames)
    expect(
      Buffer.compare(
        Buffer.from(after.samples.buffer, after.samples.byteOffset, after.samples.byteLength),
        Buffer.from(before.samples.buffer, before.samples.byteOffset, before.samples.byteLength),
      ),
    ).toBe(0)
    const damaged = Buffer.from(buffer)
    damaged[damaged.length - 1] ^= 1
    await input.setInputFiles({
      name: 'Damaged.mixelry',
      mimeType: 'application/octet-stream',
      buffer: damaged,
    })
    await expect(fresh.getByRole('alert')).toContainText('checksum mismatch')
    await expect(fresh.locator('.clip')).toHaveCount(3)
    await btn(fresh, 'Dismiss').click()
    await btn(fresh, 'Versions').click()
    await fresh.locator('.revision').filter({ hasText: 'Filtered' }).click()
    await btn(fresh, 'Restore version').click()
    await expect(btn(fresh, 'Mute Pulse stereo')).toHaveAttribute('aria-pressed', 'true')
    const alt = await bounce(fresh, info.project.name + '-branch')
    expect(alt.samples.some((sample, i) => Math.abs(sample - after.samples[i]) > 0.05)).toBe(true)
    console.log(
      'Portable bytes',
      buffer.length,
      'revisions',
      p.revisions.length,
      'matching stereo frames',
      after.frames,
    )
    expect(newErrors).toEqual([])
  } finally {
    await other.close()
  }
  expect(errors).toEqual([])
})
