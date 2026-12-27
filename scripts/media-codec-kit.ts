/** Optional developer release helper. Fetches a fixed source allowlist only
 * when --fetch is explicitly passed. No workspace media, credentials or user
 * paths are read into the kit. Run verification offline without arguments. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { dirname, join, relative, resolve } from 'node:path'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { setTimeout as backoff } from 'node:timers/promises'
import { codecFingerprint, sha256 } from './media-provenance.ts'

type Remote = { repo: string; commit: string }
type TreeNode = { path: string; type: string; mode: string; sha: string }
type Item = { path: string; source: string; git?: string; sha256: string; bytes: number; executable: boolean }
const root = resolve('artifacts/media-codec-kit')
const manifest = join(root, 'source-index.json')
const collect = process.argv.includes('--fetch')
const bundles = {
  mediabunny: { repo: 'Vanilagy/mediabunny', commit: '4a470008c6ec73c0ae614d7446e84374f78770ac' },
  decoder: { repo: 'eshaz/wasm-audio-decoders', commit: '8f2428c1cd96b54dab74836c8471ff75fe35cbee' },
  common: { repo: 'eshaz/wasm-audio-decoders', commit: 'e4f7eef8cda48719a884023582d8efc5b8d76f6c' },
  mpg123: { repo: 'madebr/mpg123', commit: '08247b317163175e62035893af3ff9e71a5dfefd' },
  lame: { repo: 'multimedia-team/lame', commit: '3520ba77d8f1f0d8cbe258b63ee15f153fc4ad7f' },
  vorbis: { repo: 'arseneyr/wasm-media-encoders', commit: '4a45333baadbab312d1cc0911151dfad23157c51' },
}
const gitId = (data: Uint8Array) =>
  createHash('sha1')
    .update('blob ' + data.length + '\0')
    .update(data)
    .digest('hex')
const items: Item[] = []
const names = new Set<string>()
const excluded =
  /\.(?:mp[1-4]|m4a|wav|ogg|oga|aac|aif|flac|raw|pcm|mkv|zip|rar|exe|dll|tar|bin|jpg|png|gif|ico|tif|so|pdf|gz|mov|mid|webm|wasm|a|o)$/i

function target(path: string) {
  assert.ok(
    !excluded.test(path) &&
      path.length <= 240 &&
      path
        .split('/')
        .every((segment) => /^[a-z0-9@._+-]+$/i.test(segment) && segment !== '.' && segment !== '..'),
    'Unexpected source path ' + path,
  )
  return join(root, path)
}
async function fetchBytes(url: string) {
  assert.ok(collect)
  assert.ok(
    ['raw.githubusercontent.com', 'api.github.com', 'salsa.debian.org', 'unpkg.com'].includes(
      new URL(url).hostname,
    ),
  )
  const get = () => fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(30000) })
  let result = await get()
  if (result.status === 429) {
    const seconds = Number(result.headers.get('Retry-After')) || 65
    console.log('Source server rate limit. Retrying after', seconds, 'seconds.')
    await backoff(1000 * seconds)
    result = await get()
  }
  assert.ok(result.ok, url + ' returned ' + result.status)
  const bytes = new Uint8Array(await result.arrayBuffer())
  assert.ok(bytes.length < 6 * 1024 * 1024, 'Review unusually large upstream file ' + url)
  return bytes
}
async function json(url: string) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await fetchBytes(url)))
}

async function tree(source: Remote): Promise<TreeNode[]> {
  const { repo, commit } = source
  if (source === bundles.lame) {
    const files: TreeNode[] = []
    const query =
      'https://salsa.debian.org/api/v4/projects/multimedia-team%2Flame/repository/tree?ref=' +
      commit +
      '&recursive=true&per_page=100&page='
    for (let page = 1; page <= 6; page++) {
      const entries = (await json(query + page)) as (TreeNode & { id: string })[]
      for (const entry of entries) files.push({ ...entry, sha: entry.id })
      if (entries.length < 100) return files
    }
    throw new Error('Unexpected LAME source tree size.')
  }
  const result = await json('https://api.github.com/repos/' + repo + '/git/trees/' + commit + '?recursive=1')
  assert.equal(result.truncated, false)
  return result.tree
}
function origin(source: Remote, path: string) {
  const base =
    source === bundles.lame
      ? 'https://salsa.debian.org/' + source.repo + '/-/raw/'
      : 'https://raw.githubusercontent.com/' + source.repo + '/'
  return base + source.commit + '/' + path.split('/').map(encodeURIComponent).join('/')
}
async function save(path: string, source: string, data: Uint8Array, git?: string, executable = false) {
  if (git) assert.equal(gitId(data), git, 'Source differs from the pinned Git tree · ' + path)
  assert.ok(!names.has(path.toLowerCase()), 'Duplicate source path ' + path)
  names.add(path.toLowerCase())
  const output = target(path)
  await mkdir(dirname(output), { recursive: true })
  const old = await lstat(output).catch(() => undefined)
  if (old) {
    assert.ok(old.isFile() && !old.isSymbolicLink(), 'Unexpected file type ' + path)
    assert.equal(
      sha256(await readFile(output)),
      sha256(data),
      'Existing source differs. Review before updating ' + path,
    )
  } else await writeFile(output, data, { flag: 'wx', mode: executable ? 0o755 : 0o644 })
  items.push({ path, source, ...(git ? { git } : {}), sha256: sha256(data), bytes: data.length, executable })
}

async function gather(
  source: Remote,
  folder: string,
  include: (path: string) => boolean,
  local: (path: string) => string | undefined = () => undefined,
) {
  const nodes = await tree(source)
  if (source === bundles.decoder)
    assert.equal(nodes.find((item) => item.path === 'modules/mpg123')?.sha, bundles.mpg123.commit)
  if (source === bundles.vorbis) {
    assert.equal(
      nodes.find((item) => item.path === 'src/wasm/vorbis/ogg-src')?.sha,
      'bada45718453ac27b56773ae663f7e65112f6a6e',
    )
    assert.equal(
      nodes.find((item) => item.path === 'src/wasm/vorbis/vorbis-src')?.sha,
      '0657aee69dec8508a0011f47f3b69d7538e9d262',
    )
  }
  const requested = nodes.filter(
    (node) => node.type === 'blob' && include(node.path) && !excluded.test(node.path),
  )
  let index = 0
  const task = async () => {
    while (index < requested.length) {
      const node = requested[index++]
      assert.ok(node.mode === '100644' || node.mode === '100755', 'Source contains a symlink · ' + node.path)
      const path = folder + '/' + node.path
      const url = origin(source, node.path)
      const installed = local(node.path)
      const existing = await readFile(target(path)).catch(() => undefined)
      if (!existing && !installed) await backoff(source === bundles.lame ? 750 : 125)
      const data = existing ?? (installed ? await readFile(installed) : await fetchBytes(url))
      await save(path, url, data, node.sha, node.mode === '100755')
    }
  }
  if (source === bundles.lame) await task()
  else await Promise.all([task(), task()])
  console.log(folder, requested.length, 'source files verified')
}

async function fromUpstream() {
  await gather(
    bundles.mediabunny,
    'mediabunny',
    (path) =>
      /^(src|shared)\//.test(path) ||
      /^(LICENSE|package.json|package-lock.json|tsconfig.json)$/.test(path) ||
      /^packages\/(mp3|flac)-encoder\/(src\/|build\/|lib\/|licenses\/|LICENSE|README.md|package.json|tsconfig.json)/.test(
        path,
      ) ||
      /^scripts\/(esbuild\/inlined-workers.ts|bundle.ts|build.sh|write-version.ts)$/.test(path),
    (path) => {
      if (/^src\//.test(path)) return 'node_modules/mediabunny/' + path
      const match = path.match(/^packages\/((?:mp3|flac)-encoder\/src\/.*)$/)
      if (match) return 'node_modules/@mediabunny/' + match[1]
    },
  )
  await gather(
    bundles.decoder,
    'wasm-audio-decoders',
    (path) =>
      /^(Makefile|build.js|package.json|package-lock.json|\.gitmodules)$/.test(path) ||
      /^src\/mpg123-decoder\/(?!dist\/)/.test(path),
    (path) =>
      /^src\/mpg123-decoder\/src\/(EmscriptenWasm|MPEGDecoder|MPEGDecoderWebWorker)\.js$/.test(path)
        ? 'node_modules/mpg123-decoder/src/' + path.split('/').at(-1)
        : undefined,
  )
  await gather(
    bundles.common,
    'wasm-audio-decoders',
    (path) => /^src\/common\/(?!dist\/)/.test(path),
    (path) =>
      path.startsWith('src/common/src/')
        ? 'node_modules/@wasm-audio-decoders/common/' + path.slice(11)
        : undefined,
  )
  await gather(
    bundles.lame,
    'lame-3.100',
    (path) =>
      !path.includes('/') ||
      /^(libmp3lame|include)\//.test(path) ||
      /\/(Makefile\.am|Makefile\.in|[^/]+\.in)$/.test(path),
  )
  await gather(
    bundles.mpg123,
    'wasm-audio-decoders/modules/mpg123',
    (path) =>
      !path.includes('/') ||
      /^(m4|scripts|src\/compat|src\/libmpg123)\//.test(path) ||
      /^src\/[^/]+\.(h|in|am|c)$/.test(path) ||
      /\.(?:am|in)$/.test(path) ||
      path === 'doc/LICENSE',
  )
  await gather(bundles.vorbis, 'wasm-media-encoders', (path) =>
    /^(LICENSE|Makefile|\.gitmodules|src\/wasm\/vorbis\/vorbis_enc.c|src\/wasm\/vorbis\/params.ts)$/.test(
      path,
    ),
  )
  const header = await readFile(target('mediabunny/packages/mp3-encoder/lib/lame.h'))
  const other = await readFile(target('lame-3.100/include/lame.h'))
  assert.equal(sha256(header), sha256(other), 'The LAME bridge and library headers disagree.')
  assert.equal(sha256(header), 'b30e4d3f5bb247bad2781758d90604f29cc44dd5bd79fee130aaef7c7d25bcf0')
  const ogg = await fetchBytes('https://unpkg.com/wasm-media-encoders@0.7.0/wasm/ogg.wasm')
  assert.equal(sha256(ogg), 'cd1f50349e58e650e33e3f0b850a785ed612c4abaa4756e520e50b2583cf07ed')
  for (const pkg of ['@audio/encode-ogg', '@eshaz/web-worker', 'simple-yenc', 'mediabunny']) {
    for (const name of await readdir(join('node_modules', pkg))) {
      if (!/^LICENSE(?:\.|$)/i.test(name)) continue
      const path = pkg + '/' + name
      await save('notices/' + path, 'node_modules/' + path, await readFile('node_modules/' + path))
    }
  }
  for (const name of [
    'emscripten-LICENSE.txt',
    'musl-COPYRIGHT.txt',
    'compiler-rt-LICENSE.txt',
    'mpg123-COPYING.txt',
  ]) {
    await save('notices/' + name, 'src/media/' + name, await readFile('src/media/' + name))
  }
}

await mkdir(root, { recursive: true })
assert.ok(!(await lstat(root)).isSymbolicLink())
const native = await codecFingerprint()
if (collect) {
  await fromUpstream()
  items.sort((a, b) => (a.path < b.path ? -1 : a.path === b.path ? 0 : 1))
  const provenance = { version: 1, bundles, wasm: native, files: items }
  await writeFile(manifest, JSON.stringify(provenance, null, 2) + '\n')
}
const index = JSON.parse(await readFile(manifest, 'utf8')) as {
  files: Item[]
  bundles: typeof bundles
  wasm: unknown
}
assert.deepEqual(index.bundles, bundles)
assert.deepEqual(index.wasm, native)
assert.ok(index.files.length >= 300)
let total = 0
for (const item of index.files) {
  const file = target(item.path)
  assert.ok(!(await lstat(file)).isSymbolicLink())
  const data = await readFile(file)
  assert.equal(sha256(data), item.sha256, 'Source mismatch ' + item.path)
  if (item.git) assert.equal(gitId(data), item.git)
  total += data.length
}
console.log(index.files.length, 'verified files,', total, 'bytes in', relative('.', root))

// Confirm the actual C inputs and configure templates needed by the supplied
// recipes are present even when unrelated demos and test recordings are absent.
const pathSet = new Set(index.files.map((item) => item.path))
const decoder = 'wasm-audio-decoders/modules/mpg123/'
for (const item of index.files) {
  if (item.path.startsWith(decoder) && item.path.endsWith('.am')) {
    const data = await readFile(target(item.path), 'utf8')
    for (const include of data.matchAll(/^include ([\w./+-]+\.am)\s*$/gm))
      assert.ok(pathSet.has(decoder + include[1]), 'Missing automake include ' + include[1])
  }
}
const make = await readFile(target('wasm-audio-decoders/Makefile'), 'utf8')
for (const match of make.matchAll(/\$\(MPG123_SRC\)(src\/[\w./+-]+\.c)\b/g))
  assert.ok(pathSet.has(decoder + match[1]), 'Missing decoder C source ' + match[1])
for (const file of ['src/libmpg123/mpg123.h.in', 'src/libout123/out123.h.in', 'src/libsyn123/syn123.h.in'])
  assert.ok(pathSet.has(decoder + file), 'Missing generated header template ' + file)
const configure = await readFile(target('lame-3.100/configure.in'), 'utf8')
const templates = configure.match(/AC_CONFIG_FILES\(\[([^\]]+)\]\)/)?.[1]
assert.ok(templates)
for (const template of templates.match(/[\w./+-]+/g) ?? [])
  assert.ok(pathSet.has('lame-3.100/' + template + '.in'), 'Missing configure input ' + template)

if (process.argv.includes('--archive')) {
  // Only indexed, verified dependency inputs and this explicit integration
  // allowlist are packaged. Never sweep the workspace or user project files.
  const { ZipWriter, BlobWriter, Uint8ArrayReader, BlobReader, ZipReader } =
    await import('@zip.js/zip.js/lib/zip-core-native.js')
  const archive = new ZipWriter<Blob>(new BlobWriter('application/zip'), {
    level: 0,
    useWebWorkers: false,
    extendedTimestamp: false,
    bufferedWrite: false,
    zip64: false,
    lastModDate: new Date(2000, 0, 1),
  })
  const output = resolve('artifacts/media-codec-kit.zip')
  const hashes = new Map<string, string>()
  async function add(path: string, file: string, executable = false) {
    const data = Uint8Array.from(await readFile(file))
    const name = 'media-codec-kit/' + path
    hashes.set(name, sha256(data))
    await archive.add(name, new Uint8ArrayReader(data), { unixMode: executable ? 0o755 : 0o644 })
  }
  await add('source-index.json', manifest)
  for (const entry of index.files) await add(entry.path, target(entry.path), entry.executable)
  await add('README.md', 'docs/MEDIA.md')
  const notices = await readFile('dist/THIRD_PARTY.txt', 'utf8')
  for (const part of ['puff.h', 'COPYING.Xiph', 'mpg123', 'Emscripten 4.0.21', 'compiler-rt-LICENSE.txt'])
    assert.ok(notices.includes(part), 'Rerun the full build before packaging notices · ' + part)
  await add('THIRD_PARTY.txt', 'dist/THIRD_PARTY.txt')
  for (const file of [
    'scripts/media-provenance.ts',
    'scripts/media-codec-kit.ts',
    'scripts/media-relink.ts',
    'scripts/media-browser.ts',
    'scripts/media-entry.ts',
    'package.json',
    'package-lock.json',
  ])
    await add('integration/' + file, file)
  const saved = await archive.close()
  const verify = new ZipReader(new BlobReader(saved), { useWebWorkers: false })
  try {
    const entries = await verify.getEntries()
    assert.equal(entries.length, hashes.size)
    for (const entry of entries) {
      assert.ok(!entry.directory && !entry.symlink)
      const bytes = await entry.getData(new BlobWriter(), { checkSignature: true })
      assert.equal(sha256(new Uint8Array(await bytes.arrayBuffer())), hashes.get(entry.filename))
    }
  } finally {
    await verify.close()
  }
  const bytes = new Uint8Array(await saved.arrayBuffer())
  await writeFile(output, bytes)
  console.log('Verified supplement', relative('.', output), bytes.length, 'bytes', sha256(bytes))
}
