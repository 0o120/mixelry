import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { wave } from './signals'
import { watch } from './support'
import { audioClip, newProject, newTrack, songTemplate } from '../../src/domain'
import { hashBlob, packProject, unpackProject } from '../../src/storage'
import type { Project, Revision } from '../../src/model'

type Timings = { frames: number[]; keys: number[]; post: number[]; saved: number[]; longTasks?: number[] }
type Instrumented = Window & { dense: { start: () => void; stop: () => Timings; count: () => number } }

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const file = (p: Page) => p.getByLabel('Choose audio or project files', { exact: true })
const status = (p: Page) => p.locator('.save-status')
const level = (p: Page) => p.getByRole('slider', { name: 'Volume Input 1', exact: true })

async function fixture(short: boolean) {
  const song = songTemplate('Dense autosave fixture')
  const source = new Blob([new Uint8Array(wave(48000, 1, 7891, 1))], { type: 'audio/wav' })
  const id = await hashBlob(source)
  const asset = {
    id,
    frames: 48000,
    rate: 48000,
    channels: 1,
    size: source.size,
    codec: 'WAV PCM',
    name: 'Probe.wav',
    bits: 16,
  }
  const tracks = short ? 12 : 24,
    clips = short ? 48 : 96,
    points = short ? 128 : 320,
    count = short ? 48 : 192
  song.tracks = Array.from({ length: tracks }, (_, i) => {
    const track = newTrack('audio', 'Input ' + (i + 1), i)
    track.clips = Array.from({ length: clips }, (_, j) => ({
      ...audioClip(asset, j * 4800),
      length: 1900,
      offset: j * 401,
    }))
    track.automation = [
      {
        param: 'pan',
        points: Array.from({ length: points }, (_, j) => ({
          frame: j * 1024,
          value: (((j + i) % 21) - 10) / 20,
          curve: (j % 8) / 10,
        })),
      },
    ]
    return track
  })
  let project = newProject(song)
  project.assets[id] = asset
  for (let i = 1; i < count; i++) {
    const branch = i === Math.floor(count / 2)
    const previous = branch ? project.revisions[6] : project.revisions.at(-1)!
    const tracks = previous.song.tracks.slice()
    const k = 1 + ((i * 7) % (tracks.length - 1))
    tracks[k] = { ...tracks[k], gainDb: -i / 32 }
    const revision: Revision = {
      id: 'level-' + i,
      parent: previous.id,
      branch: branch ? 'Parallel' : previous.branch,
      label: 'Set volume',
      time: previous.time + i,
      song: { ...previous.song, tracks },
      ...(branch ? { snapshot: 'Other mix' } : {}),
    }
    project = { ...project, head: revision.id, revisions: [...project.revisions, revision] }
  }
  const archive = await packProject(project, new Map([[id, source]]), true)
  const buffer = Buffer.from(await archive.arrayBuffer())
  expect(buffer.readUInt16LE(8)).toBe(2)
  return {
    project,
    archive: { name: 'Dense.mixelry', mimeType: 'application/x-mixelry', buffer },
    tracks,
    clips,
    points,
    count,
  }
}
function summary(input: number[]) {
  const values = input.slice().sort((a, b) => a - b)
  const at = (p: number) => Number((values[Math.floor(values.length * p)] ?? 0).toFixed(2))
  return {
    n: values.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: Number((values.at(-1) ?? 0).toFixed(2)),
  }
}
async function installProbe(p: Page) {
  await p.addInitScript(() => {
    const samples: Timings = { frames: [], keys: [], post: [], saved: [] }
    const observer =
      typeof PerformanceObserver === 'function' &&
      PerformanceObserver.supportedEntryTypes.includes('longtask')
        ? new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) samples.longTasks?.push(entry.duration)
          })
        : undefined
    let enabled = false,
      last = 0
    const now = () => performance.now()
    const frame = (at: number) => {
      if (!enabled) return
      if (last) samples.frames.push(at - last)
      last = at
      requestAnimationFrame(frame)
    }
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (
      message: unknown,
      transfer?: Transferable[] | StructuredSerializeOptions,
    ) {
      const request = message as { op?: string; id?: number }
      const measure = enabled && request?.op === 'commit'
      const initial = now()
      if (measure) {
        const receive = (event: MessageEvent) => {
          if (event.data?.id !== request.id || 'progress' in event.data) return
          this.removeEventListener('message', receive)
          samples.saved.push(now() - initial)
        }
        this.addEventListener('message', receive)
      }
      if (Array.isArray(transfer)) post.call(this, message, { transfer })
      else post.call(this, message, transfer)
      if (measure) samples.post.push(now() - initial)
    }
    document.addEventListener(
      'keydown',
      (event) => {
        if (enabled && event.key === 'ArrowLeft') {
          const before = now()
          requestAnimationFrame(() => samples.keys.push(now() - before))
        }
      },
      true,
    )
    Object.defineProperty(window, 'dense', {
      value: {
        start() {
          enabled = true
          last = 0
          if (observer) {
            samples.longTasks = []
            observer.observe({ type: 'longtask' })
          }
          requestAnimationFrame(frame)
        },
        count() {
          return samples.saved.length
        },
        stop() {
          enabled = false
          for (const entry of observer?.takeRecords() ?? []) samples.longTasks?.push(entry.duration)
          observer?.disconnect()
          return samples
        },
      },
    })
  })
}

async function download(p: Page, full: boolean) {
  await button(p, 'Save portable project').click()
  const event = p.waitForEvent('download', { timeout: 90000 })
  await button(p, full ? 'Download full history' : 'Download current revision only').click()
  const bytes = readFileSync(await (await event).path())
  expect(bytes.readUInt16LE(8)).toBe(full ? 2 : 1)
  const decoded = await unpackProject(new Blob([new Uint8Array(bytes)]))
  return { project: decoded.project, bytes: bytes.length }
}

function verify(candidate: Project, initial: Project, changes: number) {
  expect(candidate.revisions).toHaveLength(initial.revisions.length + changes)
  for (let i = 0; i < initial.revisions.length; i++) {
    if (JSON.stringify(candidate.revisions[i]) !== JSON.stringify(initial.revisions[i]))
      throw Error('Prior revision changed at ' + i)
  }
  let parent = initial.head
  for (let i = 1; i <= changes; i++) {
    const revision = candidate.revisions[initial.revisions.length + i - 1]
    expect(revision.parent).toBe(parent)
    expect(revision.song.tracks[0].gainDb).toBeCloseTo(-i / 10, 5)
    parent = revision.id
  }
  expect(candidate.head).toBe(parent)
}

if (process.env.MX_STORAGE_DENSE_UI === '1')
  test('dense timeline autosaves reopen, undo, redo and survive both portable layouts and bulk restore', async ({
    page,
  }, info) => {
    test.setTimeout(240000)
    const errors = watch(page)
    const short = process.env.MX_STORAGE_QUICK === '1'
    const changes = short ? 8 : 48
    const data = await fixture(short)
    await installProbe(page)
    await page.goto('./')
    await expect(page.locator('.busy')).toHaveCount(0)
    const start = performance.now()
    await file(page).setInputFiles(data.archive)
    await expect(status(page)).toHaveText('Saved in this browser', { timeout: 90000 })
    await expect(level(page)).toHaveValue('0')
    const initial = performance.now() - start
    await level(page).focus()
    await page.evaluate(() => (window as unknown as Instrumented).dense.start())
    for (let i = 1; i <= changes; i++) {
      await page.keyboard.press('ArrowLeft')
      await page.waitForFunction(
        (expected) =>
          (window as unknown as Instrumented).dense.count() >= expected &&
          document.querySelector('.save-status')?.textContent === 'Saved in this browser',
        i,
        { timeout: 12000 },
      )
      expect(Number(await level(page).inputValue())).toBeCloseTo(-i / 10, 5)
    }
    const timings = await page.evaluate(() => (window as unknown as Instrumented).dense.stop())
    expect(timings.saved).toHaveLength(changes)
    expect(timings.keys).toHaveLength(changes)
    await button(page, 'Undo').click()
    await expect(status(page)).toHaveText('Saved in this browser')
    expect(Number(await level(page).inputValue())).toBeCloseTo((1 - changes) / 10, 5)
    await button(page, 'Redo').click()
    await expect(status(page)).toHaveText('Saved in this browser')
    expect(Number(await level(page).inputValue())).toBeCloseTo(-changes / 10, 5)
    const reopen = performance.now()
    await page.reload()
    await expect(status(page)).toHaveText('Saved in this browser', { timeout: 90000 })
    const reopened = performance.now() - reopen
    expect(Number(await level(page).inputValue())).toBeCloseTo(-changes / 10, 5)
    const all = await download(page, true)
    verify(all.project, data.project, changes)
    const one = await download(page, false)
    expect(one.project.revisions).toHaveLength(1)
    expect(one.project.revisions[0].parent).toBeNull()
    expect(one.project.head).toBe(all.project.head)
    await button(page, 'Project menu').click()
    await button(page, 'Backups').click()
    const event = page.waitForEvent('download', { timeout: 90000 })
    await button(page, 'Back up all projects').click()
    const backup = readFileSync(await (await event).path())
    expect(backup.readUInt16LE(8)).toBe(2)
    await expect(page.locator('.busy')).toHaveCount(0)
    await file(page).setInputFiles({
      name: 'Dense.mixelry-backup',
      mimeType: 'application/octet-stream',
      buffer: backup,
    })
    await expect(page.getByRole('dialog', { name: 'Projects' })).toContainText('Restored 1 project', {
      timeout: 90000,
    })
    await expect(page.locator('.project-row')).toHaveCount(2)
    await button(page, 'Open Dense autosave fixture').click()
    await expect(status(page)).toHaveText('Saved in this browser', { timeout: 90000 })
    await expect(page.locator('.busy')).toHaveCount(0, { timeout: 90000 })
    const restored = await download(page, true)
    expect(restored.project.id).not.toBe(all.project.id)
    verify(restored.project, data.project, changes)
    console.log(
      'Dense production autosave',
      JSON.stringify({
        browser: info.project.name,
        version: page.context().browser()?.version(),
        isolated: await page.evaluate(() => crossOriginIsolated),
        tracks: data.tracks,
        clips: data.clips * data.tracks,
        automation: data.points * data.tracks,
        revisions: data.count + changes,
        changes,
        initialMs: initial,
        reopenMs: reopened,
        postMs: summary(timings.post),
        workerRoundtripMs: summary(timings.saved),
        keyboardToFrameMs: summary(timings.keys),
        frameIntervalsMs: summary(timings.frames),
        longTasksMs: timings.longTasks ? summary(timings.longTasks) : null,
        fullBytes: all.bytes,
        currentBytes: one.bytes,
        backupBytes: backup.length,
      }),
    )
    expect(errors).toEqual([])
  })
