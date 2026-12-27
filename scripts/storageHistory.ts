import assert from 'node:assert/strict'
import type { Browser, Page } from '@playwright/test'
import type { Project, Revision } from '../src/model'
import { waveHeader } from '../src/media/pcm'
import { monitor, type Stage } from './storageScale'

/** Production worker entry, synthetic projects and isolated browser storage.
 * Failure injection is restricted to the loopback harness in storageBrowser. */
export async function runHistory(browser: Browser, page: Page, template: Project, quick: boolean) {
  const sample = browser.browserType().name() === 'chromium'
  const stop = sample ? await monitor(browser, page) : undefined
  const header = [...waveHeader({ channels: 1, frames: 48000, rate: 48000, bits: 16 })]
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    const result = await page.evaluate(
      async ({ template, quick, header }) => {
        const s = window.fixture
        const phase = (value: Stage) =>
          (window as Window & { storagePhase?: (phase: Stage) => Promise<void> }).storagePhase?.(value)
        const now = () => performance.now()
        const file = new Blob([new Uint8Array(header), new Int16Array(48000).fill(1500)])
        const id = await s.hashBlob(file)
        const blobs = new Map([[id, file]])
        const asset = {
          id,
          name: 'Generated.wav',
          rate: 48000,
          channels: 1,
          bits: 16,
          codec: 'WAV PCM',
          size: file.size,
          frames: 48000,
        }
        const small: Project = { ...template, id: 'A-small', assets: { [id]: asset } }
        const root = small.revisions[0]
        const source = root.song.tracks[0]
        source.clips = [
          {
            ...source.clips[0],
            kind: 'audio',
            name: 'Source',
            assetId: id,
            offset: 0,
            length: 48000,
            speed: 1,
          },
        ]
        await s.saveProject(small, blobs)
        const channels = quick ? 16 : 24,
          clips = quick ? 48 : 96,
          points = quick ? 128 : 320,
          count = quick ? 48 : 192
        const song = {
          ...root.song,
          name: 'Generated',
          future: { unknown: ['x', 'y', null, { future: true }], payload: 'α'.repeat(12000) },
          tracks: Array.from({ length: channels }, (_, k) => ({
            ...source,
            id: 'channel-' + k,
            clips: Array.from({ length: clips }, (_, j) => ({
              ...source.clips[0],
              kind: 'audio' as const,
              id: 'item-' + k + '-' + j,
              assetId: id,
              start: j * 4000,
              offset: (j % 12) * 4000,
              length: 4000,
              speed: 1,
            })),
            automation: [
              {
                param: 'gainDb',
                points: Array.from({ length: points }, (_, j) => ({
                  frame: j * 1000,
                  value: -8 + (j % 6),
                  curve: 0.5,
                })),
              },
            ],
          })),
        }
        const revisions: Revision[] = [{ ...root, song }]
        let branch = 'Main'
        for (let i = 1; i < count; i++) {
          if (i % 32 === 0) branch = 'Alternative ' + i
          const prior = revisions[i % 32 === 0 ? i - 15 : i - 1]
          const tracks = prior.song.tracks.slice()
          const j = (i % (channels - 1)) + 1
          tracks[j] = { ...tracks[j], gainDb: -i * 0.05 }
          if (i % 7 === 0) {
            const clips = tracks[j].clips.slice()
            clips[4] = { ...clips[4], gainDb: -3 + i * 0.01 }
            tracks[j] = { ...tracks[j], clips }
          }
          revisions.push({
            id: 'step-' + i,
            parent: prior.id,
            time: prior.time + 500,
            label: i === Math.floor(count / 2) ? 'PermitStep' : 'Gain ' + i,
            branch,
            ...(i % 32 === 0
              ? { snapshot: 'Checkpoint ' + i, note: 'Retain ancestry', tags: ['A', 'B'] }
              : {}),
            song: { ...prior.song, tracks, name: i === count - 1 ? 'HistoryLab' : 'Generated' },
          })
        }
        const last = revisions.pop()!
        const project: Project = { ...small, id: 'B-long', head: last.id, revisions: [last, ...revisions] }
        const verify = (candidate: Project) => {
          if (candidate.head !== project.head || candidate.revisions.length !== count)
            throw Error('Missing head or version')
          if (!Object.isFrozen(candidate.revisions[0].song.tracks[0]))
            throw Error('Shared tree lost immutability')
          if (candidate.revisions[0].song.tracks[0] !== candidate.revisions[count - 1].song.tracks[0])
            throw Error('Lost structural sharing')
          for (let i = 0; i < count; i++) {
            if (JSON.stringify(candidate.revisions[i]) !== JSON.stringify(project.revisions[i]))
              throw Error('Version ' + i + ' changed')
          }
        }
        const meta = async (file: Blob, offset = 0) => {
          const bytes = new Uint8Array(await file.slice(offset, offset + 48).arrayBuffer())
          const header = new DataView(bytes.buffer)
          const size = header.getUint32(12, true),
            version = header.getUint16(8, true)
          const start = offset + 48 + size
          const text = await file.slice(offset + 48, start).text()
          return { bytes, size, start, version, text }
        }
        await phase('save')
        let t = now()
        await s.saveProject(project, blobs)
        const save = now() - t
        await phase('load')
        t = now()
        const local = await s.loadProject(project.id)
        const load = now() - t
        verify(local.project)
        await phase('archive')
        t = now()
        const archive = await s.packProject(local.project, local.blobs, true)
        const encode = now() - t
        const single = await meta(archive)
        if (single.version !== 2) throw Error('Large history selected version ' + single.version)
        const { expanded, logical } = JSON.parse(single.text) as { expanded: number; logical: number }
        const current = await meta(await s.packProject(local.project, local.blobs, false))
        if (current.version !== 1) throw Error('Current-only must stay readable by layout 1')
        await phase('import')
        t = now()
        const portable = await s.unpackProject(archive)
        const decode = now() - t
        verify(portable.project)
        await phase('backup')
        t = now()
        const backup = await s.backupAll()
        const backupMs = now() - t
        const index = await meta(backup)
        if (index.version !== 2) throw Error('Wrong library layout')
        const first = await meta(backup, index.start)
        const second = await meta(backup, first.start)
        if (first.version !== 1 || second.version !== 2 || second.start + file.size !== backup.size)
          throw Error('Bad mixed library or media duplication')

        await phase('interrupt')
        const originals = JSON.stringify(await s.recentProjects())
        const reject = async (file: Blob, match: RegExp, cancel = false) => {
          const controller = new AbortController()
          try {
            await s.restoreAll(file, {
              signal: controller.signal,
              progress: (f) => {
                if (cancel && f > 0.18) controller.abort()
              },
            })
          } catch (e) {
            const error = e as Error
            if (!match.test(error.name + ' ' + error.message)) throw error
            if (JSON.stringify(await s.recentProjects()) !== originals)
              throw Error('Partial catalog publication', { cause: e })
            return error.name
          }
          throw Error('Accepted invalid or cancelled backup')
        }
        const alter = async (before: string, after: string) => {
          const entry = first.start
          const header = second.bytes.slice()
          const wire = second.text.replace(before, after)
          if (wire === second.text) throw Error('Missing fault marker')
          const bytes = new TextEncoder().encode(wire)
          if (bytes.length !== second.size) throw Error('Fault changed wire length')
          header.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), 16)
          return new Blob([backup.slice(0, entry), header, bytes, backup.slice(second.start)])
        }
        const corrupt = second.bytes.slice()
        corrupt[16] ^= 255
        await reject(
          new Blob([backup.slice(0, first.start), corrupt, backup.slice(first.start + 48)]),
          /checksum mismatch/,
        )
        const cancellation = await reject(backup, /AbortError/, true)
        await reject(await alter('PermitStep', 'FaultStage'), /staged revision readback/)
        const quota = await reject(await alter('HistoryLab', 'DenyCommit'), /QuotaExceededError/)
        const lowVersion = index.bytes.slice()
        lowVersion[8] = 1
        await reject(new Blob([lowVersion, backup.slice(48)]), /backup project version/)
        if (JSON.stringify(await s.recentProjects()) !== originals) throw Error('Published failed restore')
        await phase('cleanup')
        const detached = await s.cleanup()
        if (!detached.revisions || !detached.generations) throw Error('Expected detached staging')
        if ((await s.previewCleanup()).bytes !== 0) throw Error('Leftover staging')
        verify((await s.loadProject(project.id)).project)
        await phase('restore')
        t = now()
        const added = await s.restoreAll(backup)
        const restore = now() - t
        if (added.length !== 2 || added.some((p) => p.id === small.id || p.id === project.id))
          throw Error('Original IDs reused')
        if ((await s.recentProjects()).length !== 4) throw Error('Incomplete library publication')
        const copy = await s.loadProject(added.find((p) => p.name === 'HistoryLab')!.id)
        verify(copy.project)
        if ((await s.hashBlob(copy.blobs.get(id)!)) !== id) throw Error('Restored original differs')
        return {
          version: index.version,
          channels,
          clips: channels * clips,
          points: channels * points,
          revisions: count,
          expanded,
          logical,
          wire: single.size,
          ratio: expanded / single.size,
          archive: archive.size,
          library: backup.size,
          isolated: crossOriginIsolated,
          save,
          load,
          encode,
          decode,
          backupMs,
          restore,
          cancellation,
          quota,
          detached,
        }
      },
      { template, quick, header },
    )
    assert.equal(result.isolated, false)
    assert.equal(result.cancellation, 'AbortError')
    assert.equal(result.quota, 'QuotaExceededError')
    if (!quick) {
      assert.ok(result.expanded > 64 * 1024 ** 2)
      assert.ok(result.logical > 10_000_000)
    }
    assert.ok(result.ratio > 20)
    assert.deepEqual(errors, [])
    console.log('Shared history', browser.browserType().name(), browser.version(), JSON.stringify(result))
  } finally {
    if (stop) console.log('Peak sampled worker bytes', JSON.stringify(await stop()))
  }
}
