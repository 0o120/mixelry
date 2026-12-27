/** Compare a trusted extracted build with its matching local review site.
 * Read-only. This command never installs dependencies or executes an archive. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sourceAllowed, staticAllowed, verifyZip } from './package-review.mjs'

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function exact(root, name, item) {
  let path = root
  for (const key of name.split('/')) {
    assert(key && key !== '.' && key !== '..' && !/[\\:]/.test(key), 'Invalid path in inventory')
    path = join(path, key)
    assert(!(await lstat(path)).isSymbolicLink(), 'Unexpected link ' + name)
  }
  const state = await lstat(path)
  assert(state.isFile() && state.size > 0 && state.size <= 100 * 1024 ** 2, 'Invalid file ' + name)
  if (item) assert.equal(state.size, item.bytes, 'Size mismatch ' + name)
  const bytes = await readFile(path)
  if (item) assert.equal(digest(bytes), item.sha256, 'Digest mismatch ' + name)
  return bytes
}
async function tree(root, sub = '') {
  const files = []
  for (const entry of await readdir(join(root, sub), { withFileTypes: true })) {
    const name = sub + entry.name
    assert(!entry.isSymbolicLink(), 'Unexpected link ' + name)
    if (entry.isDirectory()) files.push(...(await tree(root, name + '/')))
    else {
      assert(entry.isFile(), 'Unexpected entry ' + name)
      files.push(name)
    }
  }
  return files
}
function checkRows(rows, allow) {
  assert(Array.isArray(rows) && rows.length, 'Missing file inventory')
  const seen = new Set()
  for (const item of rows) {
    assert(typeof item.path === 'string' && allow(item.path), 'Unexpected inventory path ' + item.path)
    assert(!seen.has(item.path.toLowerCase()), 'Duplicate path ' + item.path)
    seen.add(item.path.toLowerCase())
    assert(
      Number.isSafeInteger(item.bytes) && item.bytes > 0 && /^[a-f0-9]{64}$/.test(item.sha256),
      'Malformed entry ' + item.path,
    )
  }
}
export async function verifyRebuild(site, studio = process.cwd()) {
  const output = join(studio, 'dist')
  assert((await lstat(output)).isDirectory(), 'Build the application before comparing it')
  const info = JSON.parse(await exact(site, 'sources/manifest.json'))
  assert(info.app === 'mixelry' && info.format === 1, 'Invalid release metadata')
  const companions = ['sources/mixelry-application.zip', 'sources/mixelry-codecs.zip', 'sources/index.html']
  checkRows(info.files, (path) => staticAllowed(path) || companions.includes(path))
  assert.equal(
    digest(JSON.stringify(info.files, null, 2) + '\n'),
    info.payloadSHA256,
    'Inventory digest mismatch',
  )
  assert.equal(digest(await exact(studio, 'package-lock.json')), info.lockSHA256, 'Dependency lock mismatch')
  const runtime = info.files.filter((row) => staticAllowed(row.path))
  assert.ok(
    runtime.some((row) => row.path === 'index.html'),
    'Missing index.html',
  )
  assert.deepEqual(
    (await tree(output)).sort(),
    runtime.map((i) => i.path).sort(),
    'Different runtime file set',
  )
  for (const row of runtime) {
    await exact(site, row.path, row)
    await exact(output, row.path, row)
  }
  let sourceCount = 0
  const raw = await exact(studio, 'BUILD-INPUTS.json').catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (raw) {
    const inputs = JSON.parse(raw)
    checkRows(inputs, sourceAllowed)
    assert.equal(inputs.length, info.applicationInputs, 'Different source count')
    for (const row of inputs) await exact(studio, row.path, row)
    const archive = info.files.find((row) => row.path === companions[0])
    assert(archive, 'No application sources')
    await verifyZip(await exact(site, archive.path, archive), [
      ...inputs,
      { path: 'BUILD-INPUTS.json', bytes: raw.byteLength, sha256: digest(raw) },
    ])
    sourceCount = inputs.length
  }
  return {
    payload: info.payloadSHA256,
    runtimeFiles: runtime.length,
    checksummedBuildInputs: sourceCount,
    matched: true,
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert(
    process.argv[2],
    'Usage: npm run verify:rebuild -- <extracted site directory> [application directory]',
  )
  console.log(
    JSON.stringify(await verifyRebuild(resolve(process.argv[2]), resolve(process.argv[3] ?? '.')), null, 2),
  )
}
