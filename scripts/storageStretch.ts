/** Local generation and library retention for repeated Ctrl-edge stretches.
 * Only generated, channel-coded impulse WAVs are used. */
import assert from 'node:assert/strict'
import type { Page } from '@playwright/test'
import { audioClip, newProject, newTrack } from '../src/domain'
import { waveHeader } from '../src/media/pcm'
import type { Asset, AudioClip, Project, Revision } from '../src/model'

export async function runStretch(page: Page, fallback: boolean) {
  const rate = 44100,
    channels = 2
  const frames = [4096, Math.round((5167 * rate) / 48000), 4096, Math.round((6229 * rate) / 48000)]
  const files = frames.map((count) => ({
    frames: count,
    header: [...waveHeader({ rate, channels, frames: count, bits: 32 })],
  }))
  const template = newProject()
  const track = newTrack('audio', 'Impulse')
  const placeholder: Asset = {
    id: 'replace',
    rate,
    channels,
    frames: 4096,
    name: 'test.wav',
    size: 4096 * 8,
    codec: 'wav',
  }
  track.clips = [audioClip(placeholder, 142), audioClip(placeholder, 11024)]
  template.revisions[0].song.tracks = [track]
  const result = await page.evaluate(
    async ({ template, files, placeholder }) => {
      const s = window.fixture
      const assets: Asset[] = []
      const blobs = new Map<string, Blob>()
      for (const [i, file] of files.entries()) {
        const pcm = new Float32Array(file.frames * placeholder.channels)
        pcm[40 + i] = 0.25
        const blob = new Blob([new Uint8Array(file.header), pcm])
        const id = await s.hashBlob(blob)
        const asset = { ...placeholder, id, frames: file.frames, size: blob.size }
        assets.push(asset)
        template.assets[id] = asset
        blobs.set(id, blob)
      }
      const initial = template.revisions[0]
      for (const [i, c] of (initial.song.tracks[0].clips as AudioClip[]).entries()) {
        const root = assets[i * 2],
          print = assets[i * 2 + 1]
        c.assetId = print.id
        c.length = [5167, 6229][i]
        c.stretchSource = {
          assetId: root.id,
          rendered: print.id,
          renderedLength: c.length,
          offset: 17.25,
          length: 3300,
          speed: 1,
          warp: [
            { frame: 0, source: 17.25 },
            { frame: 710.25, source: 915.5 },
            { frame: 3300, source: 3378.25 },
          ],
        }
      }
      const ids = [...blobs.keys()].sort()
      const required = ids.join()
      const clipSignature = JSON.stringify(initial.song.tracks[0].clips)
      const verify = async ({ project, blobs }: { project: Project; blobs: Map<string, Blob> }) => {
        if (
          Object.keys(project.assets).sort().join() !== required ||
          [...blobs.keys()].sort().join() !== required
        )
          throw Error('Lost root files')
        for (const r of project.revisions)
          if (JSON.stringify(r.song.tracks[0].clips) !== clipSignature)
            throw Error('Stretch operation changed in ' + r.id)
        for (const id of ids)
          if ((await s.hashBlob(blobs.get(id)!)) !== id) throw Error('Wrong original bytes')
      }
      const blocked = async (p: Promise<void>, text: string) =>
        p.then(
          () => false,
          (e) => String(e).includes(text),
        )
      async function library(expected: number) {
        const backup = await s.backupAll()
        const header = new DataView(await backup.slice(0, 48).arrayBuffer())
        const start = 48 + header.getUint32(12, true)
        const meta = JSON.parse(await backup.slice(48, start).text()) as { projects: { size: number }[] }
        const payload = backup.size - start - meta.projects.reduce((n, e) => n + e.size, 0)
        if (payload !== assets.reduce((n, a) => n + a.size, 0))
          throw Error('Library lost or duplicated stretch sources')
        const restored = await s.restoreAll(backup)
        if (restored.length !== expected) throw Error('Missing restored projects')
        for (const row of restored) await verify(await s.loadProject(row.id))
        return header.getUint16(8, true)
      }
      await s.saveProject(template, blobs)
      const flat = await library(1)
      const revisions: Revision[] = []
      for (let i = 0; i < 9; i++) {
        const song = { ...initial.song, name: 'Repeated stretch', notes: 'x'.repeat(1 << 20) }
        revisions.push({
          ...initial,
          id: 'edit-' + i,
          parent: revisions.at(-1)?.id ?? null,
          song,
          label: 'Take ' + i,
        })
      }
      const project = { ...template, id: 'stretched', head: revisions.at(-1)!.id, revisions }
      await s.saveProject(project, blobs)
      const { current } = await window.storeRead<{ current: string }>('catalog', project.id)
      const saved = await window.storeRead<{ text: string }>('generations', current)
      const rows = JSON.parse(saved.text).revisions as {
        hash: string
        assets: string[] | { count: number; sameAs: number }
      }[]
      const linked = rows.filter(
        (r) =>
          !Array.isArray(r.assets) &&
          r.assets.count === 4 &&
          r.assets.sameAs === 0 &&
          r.hash.startsWith('delta1:'),
      ).length
      const first = rows[0].assets
      if (!Array.isArray(first) || [...first].sort().join() !== required) throw Error('Untracked root')
      const without = { ...project.assets }
      delete without[assets[0].id]
      const missing = await blocked(s.saveProject({ ...project, assets: without }, blobs), 'media still used')
      const stale = structuredClone(revisions.at(-1)!)
      stale.id = 'replacement'
      stale.parent = project.head
      const clip = stale.song.tracks[0].clips[0] as AudioClip
      clip.assetId = assets[3].id
      const invalid = await blocked(
        s.saveProject({ ...project, head: stale.id, revisions: [...revisions, stale] }, blobs),
        'stale stretch render',
      )
      await s.cleanup()
      const loaded = await s.loadProject(project.id)
      if (loaded.project.head !== project.head || loaded.project.revisions.length !== 9)
        throw Error('Changed current publication')
      await verify(loaded)
      const currentOnly = await s.unpackProject(await s.packProject(loaded.project, loaded.blobs, false))
      await verify(currentOnly)
      const archive = await s.packProject(loaded.project, loaded.blobs, true)
      await verify(await s.unpackProject(archive))
      const mixed = await library(3)
      return {
        flat,
        mixed,
        missing,
        invalid,
        linked,
        version: new DataView(await archive.slice(0, 10).arrayBuffer()).getUint16(8, true),
        current: currentOnly.project.revisions.length,
      }
    },
    { template, files, placeholder },
  )
  assert.deepEqual(result, {
    flat: 1,
    mixed: 2,
    missing: true,
    invalid: true,
    linked: 8,
    version: 2,
    current: 1,
  })
  console.log(
    page.context().browser()?.browserType().name(),
    fallback ? 'fallback' : 'native',
    'stretch sources retained',
    result,
  )
}
