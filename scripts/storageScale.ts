import assert from 'node:assert/strict'
import type { Browser, Page } from '@playwright/test'
import type { Project } from '../src/model'
import { waveHeader } from '../src/media/pcm'

type Heap = { usedSize: number; backingStorageSize: number; embedderHeapUsedSize: number }
export type Stage =
  | 'hash'
  | 'save'
  | 'load'
  | 'edits'
  | 'undo'
  | 'inventory'
  | 'recheck'
  | 'archive'
  | 'import'
  | 'capture'
  | 'finalize'
  | 'backup'
  | 'restore'
  | 'interrupt'
  | 'cleanup'

/** Only attach to ephemeral fixture workers in this test browser. V8's
 * backing-storage metric is separate from Blob backing and OS caches. */
export async function monitor(browser: Browser, page: Page, includePage = false) {
  const cdp = await browser.newBrowserCDPSession()
  const tab = includePage ? await page.context().newCDPSession(page) : undefined
  let tabRequest: Promise<void> | undefined
  const pageStats = new Map<Stage, Heap>()
  const sessions = new Set<string>()
  const stages = new Map<Stage, Heap>()
  let seq = 1
  let phase: Stage = 'hash'
  const pending = new Map<number, Stage>()
  function record(store: Map<Stage, Heap>, key: Stage, result: Heap) {
    const current = store.get(key) ?? { usedSize: 0, backingStorageSize: 0, embedderHeapUsedSize: 0 }
    for (const field of Object.keys(current) as (keyof Heap)[])
      current[field] = Math.max(current[field], result[field] ?? 0)
    store.set(key, current)
  }
  await page.exposeFunction('storagePhase', (stage: Stage) => {
    phase = stage
  })
  cdp.on('Target.targetCreated', async ({ targetInfo: target }) => {
    if (process.env.STORAGE_DEBUG) console.log('CDP target', target.type, target.url)
    if (target.type !== 'worker' || (target.url && !target.url.startsWith(new URL(page.url()).origin + '/')))
      return
    try {
      const { sessionId } = await cdp.send('Target.attachToTarget', {
        targetId: target.targetId,
        flatten: false,
      })
      sessions.add(sessionId)
    } catch (error) {
      if (process.env.STORAGE_DEBUG) console.log('CDP attach ended', error)
    }
  })
  cdp.on('Target.detachedFromTarget', ({ sessionId }) => sessions.delete(sessionId))
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const { id, result } = JSON.parse(message) as { id: number; result: Heap }
    const key = pending.get(id)
    if (!key || !result) return
    pending.delete(id)
    record(stages, key, result)
  })
  await cdp.send('Target.setDiscoverTargets', { discover: true })
  const sample = setInterval(() => {
    if (tab && !tabRequest) {
      const key = phase
      tabRequest = tab
        .send('Runtime.getHeapUsage')
        .then((result) => record(pageStats, key, result))
        .catch((error) => {
          if (process.env.STORAGE_DEBUG) console.log('Page sampling ended', error)
        })
        .finally(() => {
          tabRequest = undefined
        })
    }
    for (const sessionId of sessions) {
      const id = ++seq
      pending.set(id, phase)
      void cdp
        .send('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({ id, method: 'Runtime.getHeapUsage' }),
        })
        .catch((error) => {
          if (process.env.STORAGE_DEBUG) console.log('CDP sampling ended', error)
          sessions.delete(sessionId)
          pending.delete(id)
        })
    }
  }, 100)
  return async () => {
    clearInterval(sample)
    await tabRequest
    if (tab) await tab.detach()
    await cdp.detach()
    return tab
      ? { workers: Object.fromEntries(stages), page: Object.fromEntries(pageStats) }
      : Object.fromEntries(stages)
  }
}

type Bench = Window & {
  fixture: typeof import('../src/storage')
  storagePhase: (stage: Stage) => Promise<void>
}

export async function runScale(browser: Browser, page: Page, template: Project, quick: boolean) {
  const seconds = quick ? 30 : 3600
  const header = [...waveHeader({ rate: 48000, channels: 2, frames: 48000 * seconds, bits: 16 })]
  const stop = await monitor(browser, page)
  try {
    const measurements = await page.evaluate(
      async ({ seconds, template, header, quick }) => {
        const { fixture: s, storagePhase: phase } = window as unknown as Bench
        const track = template.revisions[0].song.tracks[0]
        const rate = 48000,
          frames = rate * seconds
        const frameBytes = 4,
          head = new Uint8Array(header)
        const impulse = new Uint8Array(rate * frameBytes)
        impulse.set([0x00, 0x40, 0x00, 0xe0])
        const second = new Blob([impulse])
        const file = new Blob([head, ...Array<Blob>(seconds).fill(second)], { type: 'audio/wav' })
        const now = () => performance.now()
        let t = now()
        const hash = await s.hashBlob(file)
        const hashMs = now() - t
        const asset = {
          id: hash,
          name: 'Pulse.wav',
          rate,
          channels: 2,
          frames,
          bits: 16,
          codec: 'WAV PCM',
          size: file.size,
        }
        const song = template.revisions[0].song
        const count = 24,
          perTrack = 96,
          points = 256
        song.tracks = Array.from({ length: count }, (_, i) => ({
          ...track,
          id: 'channel-' + i,
          clips: Array.from({ length: perTrack }, (_, j) => ({
            ...track.clips[0],
            kind: 'audio' as const,
            id: 'clip-' + i + '-' + j,
            start: (j * frames) / perTrack,
            offset: (j * frames) / perTrack,
            length: frames / perTrack,
            assetId: hash,
            speed: 1,
          })),
          automation: [
            {
              param: 'gainDb',
              points: Array.from({ length: points }, (_, j) => ({
                frame: Math.floor((j * frames) / points),
                value: -8 + (j % 6),
                curve: 0.5,
              })),
            },
          ],
        }))
        let p: Project = { ...template, assets: { [hash]: asset } }
        const blobs = new Map([[hash, file]])
        await phase('save')
        t = now()
        await s.saveProject(p, blobs)
        const saveMs = now() - t
        const mode = (await window.storeRead<{ mode: string }>('media', hash)).mode
        const incremental: number[] = []
        await phase('edits')
        for (let i = 0; i < 12; i++) {
          const previous = p.revisions.at(-1)!
          const next = {
            ...previous,
            id: 'change-' + i,
            parent: p.head,
            song: {
              ...previous.song,
              tracks: previous.song.tracks.map((track, j) =>
                i === j ? { ...track, gainDb: i - 12 } : track,
              ),
            },
          }
          p = { ...p, head: next.id, revisions: [...p.revisions, next] }
          t = now()
          await s.saveProject(p, blobs)
          incremental.push(now() - t)
        }
        incremental.sort((a, b) => a - b)
        await phase('load')
        t = now()
        const reopened = await s.loadProject(p.id)
        const loadMs = now() - t
        if (reopened.project.revisions.length !== p.revisions.length) throw new Error('History was lost')
        const original = reopened.blobs.get(hash)!
        const markers = [0, Math.floor(seconds / 2), seconds - 1]
        async function verify(blob: Blob) {
          for (const second of markers) {
            const offset = head.byteLength + second * rate * 4
            const sample = new DataView(await blob.slice(offset, offset + 4).arrayBuffer())
            if (sample.getInt16(0, true) !== 16384 || sample.getInt16(2, true) !== -8192) {
              throw new Error('Original samples changed')
            }
          }
        }
        await verify(original)
        await phase('archive')
        let canceled = false
        const ctrl = new AbortController()
        t = now()
        try {
          await s.packProject(reopened.project, reopened.blobs, true, {
            signal: ctrl.signal,
            progress: (f) => {
              if (f >= 0.02) ctrl.abort()
            },
          })
        } catch (error) {
          canceled = (error as Error).name === 'AbortError'
        }
        const cancelMs = now() - t
        if (!canceled) throw new Error('Cancel did not interrupt a large archive')
        t = now()
        const archive = await s.packProject(reopened.project, reopened.blobs, true)
        const archiveMs = now() - t
        const envelope = new DataView(await archive.slice(0, 48).arrayBuffer())
        const layout = envelope.getUint16(8, true)
        const metadataBytes = envelope.getUint32(12, true)
        if (layout !== 2 || archive.size !== 48 + metadataBytes + file.size)
          throw new Error('Unexpected portable history layout')
        await phase('import')
        t = now()
        const imported = await s.unpackProject(archive)
        const importMs = now() - t
        if (imported.project.head !== p.head || imported.project.revisions.length !== p.revisions.length)
          throw new Error('Incorrect restored head or revision count')
        for (let i = 0; i < p.revisions.length; i++) {
          if (JSON.stringify(imported.project.revisions[i]) !== JSON.stringify(p.revisions[i]))
            throw new Error('Portable version changed')
        }
        await verify(imported.blobs.get(hash)!)
        await phase('capture')
        const capturedSeconds = quick ? 8 : 600
        const take = await s.beginTake({
          projectId: p.id,
          trackId: 'channel-0',
          start: 0,
          rate,
          channels: 2,
          name: 'Packets.wav',
        })
        const left = new Float32Array(rate),
          right = new Float32Array(rate)
        left[0] = 0.125
        right[rate - 1] = -0.25
        const gapAt = Math.floor(capturedSeconds / 2)
        t = now()
        for (let i = 0; i < capturedSeconds; i += 8) {
          const batch: Promise<void>[] = []
          for (let j = i; j < Math.min(i + 8, capturedSeconds); j++) {
            if (j !== gapAt) batch.push(s.appendTake(take, j * rate, [left, right]))
          }
          await Promise.all(batch)
        }
        const captureMs = now() - t
        await phase('finalize')
        t = now()
        const result = await s.finalizeTake(take)
        const finalizeMs = now() - t
        if (result.info.gaps !== rate || result.blob.size !== 56 + capturedSeconds * rate * 8)
          throw new Error('Duration changed')
        for (const index of [0, gapAt - 1, gapAt, gapAt + 1, capturedSeconds - 1]) {
          const at = 56 + index * rate * 8
          const data = new DataView(await result.blob.slice(at, at + rate * 8).arrayBuffer())
          if (
            data.getFloat32(0, true) !== (index === gapAt ? 0 : 0.125) ||
            data.getFloat32(data.byteLength - 4, true) !== (index === gapAt ? 0 : -0.25)
          )
            throw new Error('Capture drift')
        }
        await s.discardTake(take)
        return {
          mode,
          isolated: crossOriginIsolated,
          seconds,
          fileBytes: file.size,
          hashMs,
          tracks: count,
          clips: count * perTrack,
          automation: count * points,
          revisions: p.revisions.length,
          saveMs,
          loadMs,
          editMedianMs: incremental[6],
          editMaxMs: incremental.at(-1),
          archiveBytes: archive.size,
          layout,
          metadataBytes,
          cancelMs,
          archiveMs,
          importMs,
          capturedSeconds,
          captureMs,
          finalizeMs,
          takeBytes: result.blob.size,
        }
      },
      { seconds, template, header, quick },
    )
    assert.equal(measurements.mode, 'opfs')
    assert.equal(measurements.isolated, false)
    console.log('Storage scale', browser.version(), JSON.stringify(measurements))
  } finally {
    console.log('Peak sampled V8 bytes per worker by stage', JSON.stringify(await stop()))
  }
}
