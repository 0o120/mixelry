import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { readFileSync } from 'node:fs'
import type { Project } from '../../src/model'
import { head } from '../../src/domain'
import { decodeDownload, signalFile } from './signals'
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('stop while the browser asks for input does not capture late permission or block a new take', async ({
  page,
  browserName,
  context,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Only the Chromium projects have file-backed virtual inputs and permission injection.',
  )
  const errors = watch(page)
  await context.grantPermissions(['microphone'])
  await page.addInitScript(() => {
    const input = navigator.mediaDevices
    const real = input.getUserMedia.bind(input)
    const root = document.documentElement
    let count = 0
    input.getUserMedia = async (constraints) => {
      const order = ++count
      const stream = await real(constraints)
      if (order === 1) {
        const track = stream.getAudioTracks()[0]
        const stop = track.stop.bind(track)
        track.stop = () => {
          stop()
          document.documentElement.dataset.lateState = track.readyState
        }
        await new Promise<void>((resolve) => {
          window.addEventListener('release-input', () => resolve(), { once: true })
          ;(root ?? document.documentElement).dataset.permission = 'asked'
        })
      }
      return stream
    }
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Record').first().click()
  await expect(page.locator('html')).toHaveAttribute('data-permission', 'asked')
  await expect(page.locator('#transport-state')).toHaveText('Preparing input')
  await btn(page, 'Stop').click()
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await expect(btn(page, 'Arm Audio 1')).toBeVisible()
  await expect(page.locator('.clip')).toHaveCount(0)
  await btn(page, 'Record').first().click()
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await page.evaluate(() => window.dispatchEvent(new Event('release-input')))
  await expect(page.locator('html')).toHaveAttribute('data-late-state', 'ended')
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:0[1-9]/)
  await btn(page, 'Stop').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.toast')).toContainText('Take saved')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await btn(page, 'Disarm Audio 1').click()
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  expect(errors).toEqual([])
})
test('a failed editor module preserves in-flight input, the full archive and subsequent rendering', async ({
  page,
  browserName,
  context,
}, info) => {
  test.skip(browserName !== 'chromium', 'Simulated input permission uses the Chromium test device.')
  await context.grantPermissions(['microphone'])
  let failureCount = 0
  const unexpected: string[] = []
  page.on('pageerror', (e) => unexpected.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().includes('/assets/ClipEditor-')) unexpected.push(r.url())
  })
  page.on('request', (r) => {
    if (/^https?:/.test(r.url()) && (!r.url().startsWith('http://127.0.0.1:') || r.method() !== 'GET'))
      unexpected.push(r.url())
  })
  page.on('console', (m) => {
    if (
      m.type() === 'error' &&
      !m.text().includes('/assets/ClipEditor-') &&
      !m.location().url.includes('/assets/ClipEditor-')
    )
      unexpected.push(m.text())
  })
  // Let a failed module hint finish before the stylesheet resolves. The
  // later dynamic import must not issue a second GET for the missing chunk.
  await page.route('**/assets/ClipEditor-*.css', async (route) => {
    await new Promise((finish) => setTimeout(finish, 150))
    await route.continue()
  })
  await page.route('**/assets/ClipEditor-*.js', (route) => {
    failureCount++
    return route.fulfill({ status: 503, contentType: 'text/plain', body: 'test-only outage' })
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Record').first().click()
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await btn(page, 'Clip editor').click()
  await expect(page.getByRole('alert')).toContainText('Could not open the editor')
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await btn(page, 'Dismiss unavailable editor').click()
  await expect(page.locator('.unavailable')).toHaveCount(0)
  await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:0[1-9]/)
  await btn(page, 'Stop').click()
  await expect(page.locator('.toast')).toContainText('Take saved')
  await btn(page, 'Disarm Audio 1').click()
  await btn(page, 'Save portable project').click()
  const saved = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const bytes = readFileSync(await (await saved).path())
  const { project } = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))) as {
    project: Project
  }
  const recording = Object.values(project.assets)[0]
  expect(recording.incomplete).toBe(false)
  expect(recording.frames).toBeGreaterThan(45000)
  expect(head(project).song.tracks[0].clips[0].start).toBe(0)
  await page.unroute('**/assets/ClipEditor-*.js')
  await page.unroute('**/assets/ClipEditor-*.css')
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Clip editor').click()
  await expect(page.getByRole('spinbutton', { name: 'Clip start' })).toBeVisible()
  await btn(page, 'Export').click()
  const download = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const path = info.outputPath('after-editor-fault.wav')
  await (await download).saveAs(path)
  const { frames, samples } = decodeDownload(path)
  expect(frames).toBe(recording.frames)
  expect(samples.some((v) => Math.abs(v) > 0.02)).toBeTruthy()
  console.log({ failedRequests: failureCount, recordedFrames: recording.frames, exportedFrames: frames })
  expect(failureCount).toBe(1)
  expect(unexpected).toEqual([])
})

test('Stop during a live-cell commit waits for the real save once and produces no second finish error', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on this host.')
  await page.addInitScript(() => {
    const deliver = Worker.prototype.postMessage
    let delayed = false
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (StructuredSerializeOptions | Transferable[])?]
    ) {
      const msg = args[0] as { op?: string; args?: { changed?: { label: string }[] }[] }
      if (
        !delayed &&
        msg?.op === 'commit' &&
        msg.args?.[0]?.changed?.some((r) => r.label === 'Record audio cell')
      ) {
        delayed = true
        document.documentElement.dataset.takePublication = 'pending'
        window.addEventListener('publish-cell', () => Reflect.apply(deliver, this, args), { once: true })
        return
      }
      Reflect.apply(deliver, this, args)
    }
  })
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[aria-label="Choose audio or project files"]')
    .setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.locator('.clip')).toHaveCount(1)
  await btn(page, 'Performance').click()
  await btn(page, 'Create live set').click()
  await page.getByLabel('Launch grid').selectOption('beat')
  await page.getByTitle('Select Scene 1 · Pulse stereo', { exact: true }).click()
  await btn(page, 'Input settings').click()
  await page.getByLabel('Record from').selectOption('master')
  await btn(page, 'Close').click()
  await btn(page, 'Record cell').click()
  await expect(btn(page, 'Finish cell recording')).toBeVisible()
  await page.waitForTimeout(730)
  await btn(page, 'Finish cell recording').click()
  await expect(page.locator('html')).toHaveAttribute('data-take-publication', 'pending')
  await expect(page.locator('.save-status')).toHaveText('Saving…')
  await btn(page, 'Stop').click()
  await btn(page, 'Stop').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.locator('#transport-state')).toHaveText('Saving take')
  await page.evaluate(() => window.dispatchEvent(new Event('publish-cell')))
  await expect(page.locator('.toast')).toContainText('Take saved')
  await expect(page.locator('#transport-state')).toHaveText('Stopped')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await btn(page, 'Save portable project').click()
  const download = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const data = readFileSync(await (await download).path())
  const p = JSON.parse(data.toString('utf8', 48, 48 + data.readUInt32LE(12))).project as Project
  expect(p.revisions.filter((r) => r.label === 'Record audio cell')).toHaveLength(1)
  const c = head(p).song.liveSets![0].scenes[0].cells[0].clips[0]
  expect(c.length).toBeGreaterThanOrEqual(24000)
  expect(c.length % 24000).toBe(0)
  if (c.kind !== 'audio') throw Error('Expected captured audio.')
  expect(p.assets[c.assetId].frames).toBe(c.length)
  expect(p.assets[c.assetId].incomplete).toBeFalsy()
  expect(errors).toEqual([])
})

test('a delayed first import remains in its save stage and an interrupted reopen uses the actual committed revision', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (StructuredSerializeOptions | Transferable[])?]
    ) {
      const msg = args[0] as { op?: string; args?: { changed?: { label: string }[] }[] }
      if (
        msg?.op === 'commit' &&
        msg.args?.[0]?.changed?.some((r) => r.label === 'Import audio') &&
        !sessionStorage.getItem('held-first-save')
      ) {
        sessionStorage.setItem('held-first-save', '1')
        document.documentElement.dataset.importHold = 'yes'
        window.addEventListener('commit-import', () => Reflect.apply(post, this, args), { once: true })
        return
      }
      Reflect.apply(post, this, args)
    }
  })
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[aria-label="Choose audio or project files"]')
    .setInputFiles(signalFile('Pulse stereo.flac'))
  await expect(page.locator('html')).toHaveAttribute('data-import-hold', 'yes')
  await expect(page.locator('.busy')).toContainText('Saving imported project')
  await expect(page.locator('.save-status')).toHaveText('Saving…')
  await expect(btn(page, 'Cancel')).toHaveCount(0)
  const pending = await page.evaluate(() => sessionStorage.getItem('mixelry:pending'))
  expect(pending).toBeTruthy()
  await page.keyboard.press('Escape')
  await expect(page.locator('.busy')).toContainText('Saving imported project')
  await page.evaluate(() => window.dispatchEvent(new Event('commit-import')))
  await expect(page.locator('.busy')).toHaveCount(0)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  expect(await page.evaluate(() => sessionStorage.getItem('mixelry:pending'))).toBeNull()
  // Simulate a crash between publication and writing the last-open pointer.
  await page.evaluate((token) => {
    localStorage.removeItem('mixelry:open')
    sessionStorage.setItem('mixelry:pending', token!)
  }, pending)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await page.evaluate(() => sessionStorage.getItem('mixelry:pending'))).toBeNull()
  // No publication of the newer revision must never be mistaken for success.
  await page.evaluate(
    (token) =>
      sessionStorage.setItem(
        'mixelry:pending',
        JSON.stringify({ ...JSON.parse(token!), head: 'interrupted-newer' }),
      ),
    pending,
  )
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.getByRole('alert')).toContainText('before a browser save was confirmed')
  expect(errors).toEqual([])
})
