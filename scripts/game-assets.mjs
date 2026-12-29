/** Read-only example for game build tools. Validate complete packages before
 * advancing the in-memory index. Never resolve archive paths on the host. */
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BlobReader, ZipReader, Uint8ArrayWriter } from '@zip.js/zip.js/lib/zip-core-native.js'

const digest = (data) => createHash('sha256').update(data).digest('hex')
const safe = (name) =>
  typeof name === 'string' &&
  name.length > 0 &&
  name.length <= 256 &&
  name !== '.' &&
  name !== '..' &&
  !name.includes('\0') &&
  !/[/\\]/.test(name)
const member = 'Game assets.json'
const report = 'Render report.json'
const limit = 24 * 1024 * 1024
const read = async (entry) => {
  assert(entry && entry.uncompressedSize <= limit, 'Missing or oversized game manifest')
  return entry.getData(new Uint8ArrayWriter(), { checkSignature: true })
}
export async function ingest(file, previous) {
  const archive = new ZipReader(new BlobReader(file), { useWebWorkers: false })
  const clips = new Map()
  try {
    let total = 0
    for await (const entry of archive.getEntriesGenerator()) {
      assert(
        !entry.directory && !entry.encrypted && !entry.symlink && entry.compressionMethod === 0,
        'Expected a stored file',
      )
      assert(
        safe(entry.filename) && !clips.has(entry.filename) && clips.size < 4098,
        'Duplicate, invalid or excess entry',
      )
      assert(
        Number.isSafeInteger(entry.uncompressedSize) && entry.compressedSize === entry.uncompressedSize,
        'Invalid entry size',
      )
      total += entry.compressedSize
      assert(total <= file.size, 'Invalid archive size')
      clips.set(entry.filename, entry)
    }
    const utf8 = new TextDecoder('utf8', { fatal: true })
    const manifest = await read(clips.get(member))
    const receipt = JSON.parse(utf8.decode(await read(clips.get(report))))
    assert.equal(digest(manifest), receipt.gameManifest, 'Manifest differs from render report')
    const doc = JSON.parse(utf8.decode(manifest))
    assert(
      doc.format === 'mixelry.game-assets' && doc.version === 1 && doc.projectRate === 48000,
      'Unsupported manifest',
    )
    assert(safe(doc.revision) && doc.revision === receipt.revision, 'Revision mismatch')
    assert.equal(doc.deltaFrom, previous?.revision, 'A delta must follow its original batch')
    assert(
      Array.isArray(doc.assets) && doc.assets.length > 0 && doc.assets.length <= 4096,
      'Invalid game file count',
    )
    const index = new Map(previous?.index)
    const used = new Set()
    for (const value of doc.assets) {
      const { id, variant, platform, loop, sourceRevision, bytes, sha256, frames, rate, channels } = value
      assert(
        /^[a-f0-9]{32}$/.test(id) && Number.isInteger(variant) && variant >= 1 && variant <= 9999,
        'Invalid asset ID or variant',
      )
      assert(
        ['desktop', 'console', 'mobile'].includes(platform) && sourceRevision === doc.revision,
        'Unexpected platform or revision',
      )
      const key = [id, platform, variant].join('/')
      assert(!used.has(key), 'Repeated asset, target and variant')
      used.add(key)
      assert(
        Number.isSafeInteger(frames) &&
          frames > 0 &&
          [1, 2].includes(channels) &&
          [44100, 48000, 88200, 96000].includes(rate),
        'Unsupported audio properties',
      )
      if (loop)
        assert(
          Number.isSafeInteger(loop.start) &&
            Number.isSafeInteger(loop.end) &&
            loop.start >= 0 &&
            loop.start < loop.end &&
            loop.end <= frames,
          'Invalid loop',
        )
      const entry = clips.get(value.file)
      assert(
        entry && value.file !== member && value.file !== report && entry.uncompressedSize === bytes,
        'Missing or truncated asset',
      )
      const hash = createHash('sha256')
      let seen = 0
      await entry.getData(
        new WritableStream({
          write(chunk) {
            seen += chunk.byteLength
            assert(seen <= bytes, 'Overlong asset')
            hash.update(chunk)
          },
        }),
        { checkSignature: true },
      )
      assert.equal(seen, bytes)
      assert.equal(hash.digest('hex'), sha256, 'Asset differs from manifest')
      index.set(key, value)
      clips.delete(value.file)
    }
    return { index, revision: doc.revision, updated: used.size }
  } finally {
    await archive.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , ...paths] = process.argv
  if (!paths.length) throw Error('Use node scripts/game-assets.mjs full.zip [updates.zip]')
  let state
  for (const file of paths) {
    state = await ingest(await openAsBlob(file), state)
    console.log(JSON.stringify({ revision: state.revision, updated: state.updated, total: state.index.size }))
  }
}
