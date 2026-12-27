// Refresh the local source snapshot for the manual Pages workflow.
// Run the source and provenance checks before producing this archive.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import { verifyZip } from '../scripts/package-review.mjs'

const root = 'artifacts/media-codec-kit/'
const output = 'vendor/codec-sources.zip'
const digest = (data) => createHash('sha256').update(data).digest('hex')
const raw = await readFile(root + 'source-index.json')
const index = JSON.parse(raw)
assert.equal(index.version, 1)
assert.equal(index.files.length, 521, 'Review a change in the upstream source list before repacking.')
const writer = new ZipWriter(new Uint8ArrayWriter(), {
  level: 6,
  useWebWorkers: false,
  extendedTimestamp: false,
  bufferedWrite: false,
  zip64: false,
  lastModDate: new Date(2000, 0, 1),
})
const expected = []
const seen = new Set()
async function add(name, bytes, executable = false) {
  const path = 'media-codec-kit/' + name
  assert(!seen.has(path.toLowerCase()), 'Duplicate file ' + name)
  seen.add(path.toLowerCase())
  expected.push({ path, bytes: bytes.length, sha256: digest(bytes) })
  await writer.add(path, new Uint8ArrayReader(bytes), { unixMode: executable ? 0o755 : 0o644 })
}
await add('source-index.json', raw)
for (const file of index.files) {
  const parts = file.path.split('/')
  assert(parts.every((s) => /^[a-z0-9@._+-]+$/i.test(s) && s !== '.' && s !== '..'))
  assert((await lstat(root + file.path)).isFile())
  const bytes = await readFile(root + file.path)
  assert.equal(bytes.length, file.bytes, file.path)
  assert.equal(digest(bytes), file.sha256, file.path)
  await add(file.path, bytes, file.executable)
}
await add('THIRD_PARTY.txt', await readFile('dist/THIRD_PARTY.txt'))
const archive = await writer.close()
await verifyZip(archive, expected)
await writeFile(output, archive)
await writeFile('vendor/SHA256SUMS', digest(archive) + '  ' + output + '\n')
console.log('Verified source snapshot', expected.length, 'files,', archive.length, 'bytes')
