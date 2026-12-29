import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyRebuild } from '../scripts/verify-rebuild.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js/lib/zip-core-native.js'
import { sourceAllowed, staticAllowed, verifyGuideLinks, verifyZip } from '../scripts/package-review.mjs'

test('the site and build-source allowlists keep workspaces, local media and private models separate', () => {
  for (const path of [
    '.env',
    '.env.local',
    '../src/studio.ts',
    'src/../capture.ts',
    'src/notes.wav',
    'tests/user.mixelry',
    'tests/unreviewed.py',
    'scripts/unreviewed.py',
    'src/secret/.env',
    'src/test.wav',
    'src/code.js.map',
    'scripts/private.key',
    'public/song.flac',
    'artifacts/run.txt',
    'src/.local/other.ts',
    'docs/HANDOFF.md',
    'node_modules/foo/README.md',
    'MIXELRY_MASTER_PROMPT.md',
    'HANDOFF.md',
    'test-results/report.js',
    'models/net.onnx',
    '/src/work.ts',
    'scripts/../tests/file.ts',
    'src\\media\\example.ts',
    'assets/.hidden.js',
    'src/webclap/vendor.wclap',
    'src/webclap/vendor.h',
    'src/webclap/host.cpp',
    'scripts/vst3/extra.c',
    'scripts/vst3/shell.sh',
    'scripts/vst3/host.exe',
    'scripts/vst3/mixelry-x64.mxvm',
    'assets/Windows.vst3',
    'assets/mixelry-x64.mxvm',
    'assets/../../data.js',
  ]) {
    assert.equal(sourceAllowed(path), false, path)
    assert.equal(staticAllowed(path), false, path)
  }
  for (const path of [
    'scripts/serve.mjs',
    'tests/engine-stream.test.ts',
    'tests/aaf-fixture.py',
    'tests/dawproject-validate.py',
    'docs/WORKFLOWS.md',
    'src/ui/Timeline.tsx',
    'tsconfig.json',
    'docs/licenses/onnxruntime.txt',
    'src/media/mpg123-COPYING.txt',
    'docs/GUIDE.md',
    'docs/SCORE.md',
    'docs/MUSICAL.md',
    'docs/VOCAL_STUDIO.md',
    'docs/VOCAL_DSP.md',
    'docs/VOCAL_EDITING.md',
    'docs/VOCAL_BACKING.md',
    'docs/WEBCLAP.md',
    'docs/VST3_LAB.md',
    'scripts/vst3/build.py',
    'scripts/vst3/guest-init.sh',
    'scripts/vst3/host.c',
    'scripts/vst3/inputs.json',
    'src/vocal/dsp/vocal.h',
    'src/webclap/abi.h',
    'src/webclap/memory.h',
    'src/webclap/vocal.cpp',
    'src/webclap/bridge.cpp',
    'docs/STORAGE.md',
    'docs/SEPARATION.md',
  ]) {
    assert.equal(sourceAllowed(path), true, path)
    assert.equal(staticAllowed(path), false, path)
  }
  for (const path of [
    'assets/voice-4f8KeuQ9.js',
    'assets/index-abcd1234.css',
    'assets/subset-12345678.woff2',
    'assets/src-12345678.wasm',
    'icon.svg',
    'mixelry-sw.js',
    'manifest.webmanifest',
    'THIRD_PARTY.txt',
  ]) {
    assert.equal(staticAllowed(path), true, path)
    assert.equal(sourceAllowed(path), false, path)
  }
})

test('review guides keep every linked local file in the application archive', () => {
  const files = new Map([
    [
      'docs/GUIDE.md',
      Buffer.from('[Read](STORAGE.md#save) [Terms](../THIRD_PARTY.md) [Site](https://example.org/)'),
    ],
    ['docs/STORAGE.md', Buffer.from('[Save](#save)')],
    ['THIRD_PARTY.md', Buffer.from('[Guide](docs/GUIDE.md)')],
  ])
  verifyGuideLinks(files)
  files.delete('docs/STORAGE.md')
  assert.throws(() => verifyGuideLinks(files), /Missing guide link from docs\/GUIDE.md to docs\/STORAGE.md/)
})

test('archive validation checks individual names, sizes, CRC and digests', async () => {
  const data = Buffer.from('Independent fixture input')
  const expected = {
    path: 'folder/example.txt',
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  }
  const writer = new ZipWriter(new Uint8ArrayWriter(), { level: 0, useWebWorkers: false })
  await writer.add(expected.path, new Uint8ArrayReader(data))
  const archive = await writer.close()
  await verifyZip(archive, [expected])
  await assert.rejects(verifyZip(archive, []), /file count/)
  await assert.rejects(verifyZip(archive, [{ ...expected, path: 'other.txt' }]), /entry/)
  await assert.rejects(verifyZip(archive, [{ ...expected, bytes: data.length - 1 }]))
  await assert.rejects(verifyZip(archive, [{ ...expected, sha256: '00'.repeat(32) }]), /Digest mismatch/)
  const offset = Buffer.from(archive).indexOf(data)
  assert.ok(offset > 0)
  archive[offset] ^= 8
  await assert.rejects(verifyZip(archive, [expected]))
})

test('a clean rebuild requires matching files, lock and complete output without extra paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mixelry-rebuild-'))
  const folders = ['site', 'site/sources', 'dist']
  const testFiles = new Set()
  const put = async (path, data) => {
    const file = join(root, path)
    await writeFile(file, data)
    testFiles.add(file)
  }
  t.after(async () => {
    for (const path of testFiles)
      await unlink(path).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    for (const name of folders.reverse()) await rmdir(join(root, name))
    await rmdir(root)
  })
  for (const name of folders) await mkdir(join(root, name))
  const sha = (s) => createHash('sha256').update(s).digest('hex')
  const html = '<!doctype html>'
  const files = [{ path: 'index.html', bytes: html.length, sha256: sha(html) }]
  async function manifest(rows) {
    await put(
      'site/sources/manifest.json',
      JSON.stringify({
        app: 'mixelry',
        format: 1,
        files: rows,
        payloadSHA256: sha(JSON.stringify(rows, null, 2) + '\n'),
        lockSHA256: sha('lock'),
      }),
    )
  }
  await manifest(files)
  await put('site/index.html', html)
  await put('dist/index.html', html)
  await put('package-lock.json', 'lock')
  const compare = () => verifyRebuild(join(root, 'site'), root)
  assert.equal((await compare()).runtimeFiles, 1)
  await put('dist/index.html', html.toUpperCase())
  await assert.rejects(compare(), /Digest mismatch/)
  await unlink(join(root, 'dist/index.html'))
  await assert.rejects(compare(), /Different runtime file set/)
  await put('dist/index.html', html)
  await put('dist/private.wav', 'fixture')
  await assert.rejects(compare(), /Different runtime file set/)
  await unlink(join(root, 'dist/private.wav'))
  await put('package-lock.json', 'edit')
  await assert.rejects(compare(), /lock mismatch/)
  await put('package-lock.json', 'lock')
  await manifest([...files, files[0]])
  await assert.rejects(compare(), /Duplicate path/)
  await manifest([{ ...files[0], path: '../secret' }])
  await assert.rejects(compare(), /Unexpected inventory path/)
})
