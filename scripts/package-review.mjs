/**
 * Make a local, deterministic static bundle for review. No network, Git,
 * environment secrets, model weights or media inputs. Run after the matched
 * codec source helper. The Pages job opts into a fresh deployment directory.
 */
import assert from 'node:assert/strict'
import { verifySite } from './verify-site.mjs'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js/lib/zip-core-native.js'

const sha = (data) => createHash('sha256').update(data).digest('hex')
const json = (obj) => Buffer.from(JSON.stringify(obj, null, 2) + '\n')
const index = (files) =>
  Array.from(files, ([path, bytes]) => ({ path, bytes: bytes.byteLength, sha256: sha(bytes) })).sort(
    (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  )
const buildRoots = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vite.config.ts',
  'eslint.config.js',
  'playwright.config.ts',
  '.prettierrc.json',
  '.gitattributes',
  'index.html',
  'THIRD_PARTY.md',
  'public/icon.svg',
  'public/manifest.webmanifest',
  'docs/GUIDE.md',
  'docs/WORKFLOWS.md',
  'docs/ENGINE.md',
  'docs/PORTABLE_PRINT.md',
  'docs/PICTURE_CHANGES.md',
  'docs/GAME_ASSETS.md',
  'docs/AAF.md',
  'docs/ADR.md',
  'docs/PATCHES.md',
  'docs/SPATIAL.md',
  'docs/ARTICULATIONS.md',
  'docs/COMPING.md',
  'docs/CUE_MIXES.md',
  'docs/DAWPROJECT.md',
  'docs/HARMONY.md',
  'docs/SCENE_FOLLOWS.md',
  'docs/MEDIA.md',
  'docs/PACKS.md',
  'docs/LIBRARY.md',
  'docs/MIDI.md',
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
  'docs/SCORE.md',
  'docs/SEPARATION.md',
  'docs/STORAGE.md',
  'docs/RELEASE.md',
]
const legalFiles = [
  'src/media/mpg123-COPYING.txt',
  'src/media/emscripten-LICENSE.txt',
  'src/media/musl-COPYRIGHT.txt',
  'src/media/compiler-rt-LICENSE.txt',
  'docs/licenses/signalsmith-linear.txt',
  'docs/licenses/signalsmith-stretch.txt',
  'docs/licenses/onnx-third-party.txt',
  'docs/licenses/onnxruntime.txt',
]
export function sourceAllowed(path) {
  if (buildRoots.includes(path) || legalFiles.includes(path)) return true
  // Developer checks for generated fixtures. Keep their exact filenames
  // explicit. No external validation packages or test media are bundled.
  if (path === 'tests/aaf-fixture.py' || path === 'tests/dawproject-validate.py') return true
  return /^(?:src|scripts|tests)\/(?:[a-zA-Z0-9_@-][\w@.-]*\/)*[a-zA-Z0-9_@-][\w@.-]*\.(ts|tsx|css|mjs)$/.test(
    path,
  )
}
export function staticAllowed(path) {
  return (
    ['index.html', 'manifest.webmanifest', 'icon.svg', 'THIRD_PARTY.txt', 'mixelry-sw.js'].includes(path) ||
    /^assets\/[\w@-][\w@.-]*\.(js|css|woff2|svg|wasm)$/.test(path)
  )
}

async function file(path) {
  const stats = await lstat(path)
  assert(
    stats.isFile() && !stats.isSymbolicLink() && stats.size > 0 && stats.size < 100 * 1024 ** 2,
    'Unexpected release file ' + path,
  )
  return readFile(path)
}
async function walk(root) {
  assert((await lstat(root)).isDirectory(), 'Unexpected source directory ' + root)
  const paths = []
  async function visit(path) {
    const entries = await readdir(path, { withFileTypes: true })
    for (const entry of entries) {
      const child = join(path, entry.name)
      assert(!entry.isSymbolicLink(), 'Not including a link: ' + child)
      if (entry.isDirectory()) await visit(child)
      else if (entry.isFile()) paths.push(relative(root, child).split(sep).join('/'))
      else throw new Error('Unexpected entry ' + child)
    }
  }
  await visit(root)
  return paths.sort()
}

async function archive(files) {
  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    level: 6,
    useWebWorkers: false,
    extendedTimestamp: false,
    bufferedWrite: false,
    zip64: false,
    lastModDate: new Date(2000, 0, 1),
  })
  for (const path of [...files.keys()].sort()) {
    await writer.add(path, new Uint8ArrayReader(files.get(path)), { unixMode: 0o644 })
  }
  const bytes = await writer.close()
  await verifyZip(bytes, index(files))
  return bytes
}

// Compare every archived payload to the original byte count and hash, including
// path casing and CRC, before publishing a local folder or the outer archive.
export async function verifyZip(bytes, expected) {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  try {
    const entries = await reader.getEntries()
    assert.equal(entries.length, expected.length, 'Unexpected archive file count')
    const remaining = new Map(expected.map((f) => [f.path, f]))
    for (const e of entries) {
      const item = remaining.get(e.filename)
      assert(item && !e.directory && !e.symlink && !e.encrypted, 'Unexpected archive entry ' + e.filename)
      assert.equal(e.uncompressedSize, item.bytes, e.filename)
      const body = await e.getData(new Uint8ArrayWriter(), { checkSignature: true })
      assert.equal(sha(body), item.sha256, 'Digest mismatch for ' + e.filename)
      remaining.delete(e.filename)
    }
    assert.equal(remaining.size, 0, 'Missing archive files')
  } finally {
    await reader.close()
  }
}

async function codecSources() {
  const supplement = await file('artifacts/media-codec-kit.zip')
  const root = 'media-codec-kit/'
  const record = await file('artifacts/media-codec-kit/source-index.json')
  const native = JSON.parse(record)
  assert(native.version === 1 && native.files.length >= 300)
  const additional = new Map([
    [root + 'source-index.json', record],
    [root + 'README.md', await file('docs/MEDIA.md')],
    [root + 'THIRD_PARTY.txt', await file('dist/THIRD_PARTY.txt')],
  ])
  for (const path of [
    'scripts/media-provenance.ts',
    'scripts/media-codec-kit.ts',
    'scripts/media-relink.ts',
    'scripts/media-browser.ts',
    'scripts/media-entry.ts',
    'package.json',
    'package-lock.json',
  ]) {
    additional.set(root + 'integration/' + path, await file(path))
  }
  const sources = native.files.map(({ path, bytes, sha256 }) => {
    assert(
      !path.includes('\\') &&
        !path.startsWith('/') &&
        !path.split('/').some((p) => !p || p === '.' || p === '..'),
    )
    return { path: root + path, bytes, sha256 }
  })
  await verifyZip(supplement, [...index(additional), ...sources])
  return { supplement, modules: native.wasm, inputs: native.files.length }
}

/** Keep links in the included guides useful even outside the checkout. */
export function verifyGuideLinks(files) {
  for (const [path, body] of files) {
    if (!path.endsWith('.md')) continue
    for (const [, href] of body.toString('utf8').matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|mailto:|#)/i.test(href)) continue
      const target = posix.join(posix.dirname(path), href.split('#')[0])
      assert(files.has(target), 'Missing guide link from ' + path + ' to ' + target)
    }
  }
}

async function buildSources() {
  const files = new Map()
  for (const path of [...buildRoots, ...legalFiles]) files.set(path, await file(path))
  for (const root of ['src', 'tests', 'scripts']) {
    for (const sub of await walk(root)) {
      const path = root + '/' + sub
      assert(sourceAllowed(path), 'Review the source allowlist before including ' + path)
      files.set(path, await file(path))
    }
  }
  // Only explicitly selected guides accompany the sources. Keep working
  // notes, private paths and local verification output out of the package.
  verifyGuideLinks(files)
  const manifest = index(files)
  files.set('BUILD-INPUTS.json', json(manifest))
  return { bytes: await archive(files), count: manifest.length }
}

const sourcePage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>mixelry · Source files and credits</title>
<style>body{margin:10vh auto;padding:0 24px;max-width:44rem;background:#15181e;color:#f1f4f8;font:1rem/1.65 system-ui}h1{font-size:clamp(1.6rem,5vw,2.4rem);line-height:1.15}li{margin:1.2rem 0}a{color:#c2f67a;text-underline-offset:.18em}small{color:#c4ccd6}</style>
</head><body><main>
<a href="../">Back to mixelry</a>
<h1>Source files and credits</h1>
<p>These downloads match this build. They contain code, build instructions and notices. Projects, audio recordings and optional model weights are excluded.</p>
<ul>
<li><a download href="mixelry-application.zip">Application build sources</a><br>Unzip and read docs/RELEASE.md to build the studio.</li>
<li><a download href="mixelry-codecs.zip">Matching codec sources and relinking files</a><br>See the enclosed README for native build recipes and replacing the local codec modules.</li>
<li><a href="../THIRD_PARTY.txt">Third-party notices and license texts</a></li>
<li><a href="manifest.json">Build inventory and SHA-256 digests</a></li>
</ul>
<small>The terms for each third-party component are listed in the notices.</small>
</main></body></html>\n`

async function ensureDirectory(folder) {
  const target = resolve(folder)
  const base = resolve('artifacts')
  assert(target === base || target.startsWith(base + sep))
  for (const segment of [
    base,
    ...relative(base, target)
      .split(sep)
      .filter(Boolean)
      .map((_, i, all) => join(base, ...all.slice(0, i + 1))),
  ]) {
    try {
      await mkdir(segment)
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
    const info = await lstat(segment)
    assert(!info.isSymbolicLink() && info.isDirectory(), 'Unsafe review directory ' + segment)
  }
}
async function publishFile(path, bytes) {
  await ensureDirectory(dirname(path))
  try {
    await writeFile(path, bytes, { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  assert.equal(
    sha(await file(path)),
    sha(bytes),
    'Output differs from the reviewed file. Preserve or rename ' + path,
  )
}

async function stage(directory, files) {
  await ensureDirectory(directory)
  for (const [name, body] of files) await publishFile(join(directory, name), body)
  assert.deepEqual(
    await walk(directory),
    [...files.keys()].sort(),
    'Unreviewed files in the target directory',
  )
}

export async function buildReview(pages = false) {
  const site = new Map()
  for (const path of await walk('dist')) {
    assert(staticAllowed(path), 'Unrecognized asset ' + path)
    site.set(path, await file(join('dist', path)))
  }
  for (const name of ['index.html', 'THIRD_PARTY.txt', 'mixelry-sw.js', 'manifest.webmanifest', 'icon.svg'])
    assert(site.has(name))
  const packageInfo = JSON.parse(await file('package.json'))
  const inputs = await buildSources()
  const native = await codecSources()
  site.set('sources/mixelry-application.zip', inputs.bytes)
  site.set('sources/mixelry-codecs.zip', native.supplement)
  site.set('sources/index.html', Buffer.from(sourcePage))
  const payload = index(site)
  const digest = sha(json(payload))
  const manifest = {
    format: 1,
    app: 'mixelry',
    version: packageInfo.version,
    payloadSHA256: digest,
    lockSHA256: sha(await file('package-lock.json')),
    applicationInputs: inputs.count,
    codecInputs: native.inputs,
    codecModules: native.modules,
    files: payload,
  }
  site.set('sources/manifest.json', json(manifest))
  const bytes = await archive(site)
  const folder = join('artifacts', 'review', digest.slice(0, 16))
  const zip = 'mixelry-site.zip'
  await publishFile(join(folder, zip), bytes)
  await publishFile(join(folder, 'SHA256SUMS.txt'), Buffer.from(sha(bytes) + '  ' + zip + '\n'))
  await stage(join(folder, 'site'), site)
  if (pages) await stage(join('artifacts', 'pages-site'), site)
  await verifySite(pages ? join('artifacts', 'pages-site') : join(folder, 'site'))
  console.log(
    JSON.stringify({
      folder,
      siteFiles: site.size,
      applicationInputs: inputs.count,
      codecInputs: native.inputs,
      siteBytes: index(site).reduce((n, f) => n + f.bytes, 0),
      archiveBytes: bytes.length,
      sha256: sha(bytes),
    }),
  )
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await buildReview(process.argv.includes('--pages'))
