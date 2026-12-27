/** Developer-only relinking path. These inputs are developer-controlled build
 * sources. The studio never loads code from a project, archive or media URL. */
import { build as bundle, type Plugin } from 'esbuild'
import { build as vite } from 'vite'
import { strict as assert } from 'node:assert'
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sha256 } from './media-provenance.ts'

const out = resolve('artifacts/media-relinked')
export function relinkAliases() {
  return {
    '@mediabunny/mp3-encoder': join(out, 'mp3.mjs'),
    '@mediabunny/flac-encoder': join(out, 'flac.mjs'),
    'mpg123-decoder': join(out, 'mpg123.mjs'),
  }
}

export function auditAliases(aliases: Record<string, string>) {
  const names = Object.values(aliases).map((path) => path.replaceAll('\\', '/'))
  const seen = new Set<string>()
  return {
    plugins: () => [
      {
        name: 'verify-local-codec-replacement',
        load(id: string) {
          if (names.includes(id)) seen.add(id)
          return null
        },
      },
    ],
    check() {
      for (const name of names)
        assert.ok(seen.has(name), 'Replacement was omitted from the worker bundle · ' + name)
    },
  }
}

async function encoder(root: string, name: 'mp3' | 'flac') {
  const src = join(root, 'mediabunny', 'packages', name + '-encoder', 'src')
  const worker = await bundle({
    entryPoints: [join(src, 'encode.worker.ts')],
    write: false,
    bundle: true,
    target: 'es2022',
    format: 'esm',
    platform: 'browser',
    legalComments: 'inline',
  })
  const module = worker.outputFiles[0].text
  const factory = [
    'export default function createWorker() {',
    '  const url = URL.createObjectURL(new Blob([' + JSON.stringify(module) + '], {type:"text/javascript"}))',
    '  const worker = new Worker(url, {type:"module"})',
    '  const release = () => URL.revokeObjectURL(url)',
    '  worker.addEventListener("message", release, {once:true})',
    '  worker.addEventListener("error", release, {once:true})',
    '  return worker',
    '}',
  ].join('\n')
  const local: Plugin = {
    name: 'local-encoder-worker',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/encode\.worker$/ }, () => ({ path: 'worker', namespace: 'codec' }))
      builder.onLoad({ filter: /.*/, namespace: 'codec' }, () => ({ contents: factory }))
    },
  }
  await bundle({
    entryPoints: [join(src, 'index.ts')],
    bundle: true,
    target: 'es2022',
    format: 'esm',
    platform: 'browser',
    external: ['mediabunny'],
    plugins: [local],
    legalComments: 'inline',
    outfile: join(out, name + '.mjs'),
  })
}

async function run() {
  const root = resolve(process.env.MX_CODEC_KIT ?? 'artifacts/media-codec-kit')
  const index = JSON.parse(await readFile(join(root, 'source-index.json'), 'utf8'))
  assert.equal(index.version, 1, 'Prepare a media codec source kit first.')
  await mkdir(out, { recursive: true })
  await encoder(root, 'mp3')
  await encoder(root, 'flac')
  const wrapper = join(root, 'wasm-audio-decoders', 'src')
  await bundle({
    entryPoints: [join(wrapper, 'mpg123-decoder/index.js')],
    bundle: true,
    target: 'es2022',
    alias: { '@wasm-audio-decoders/common': join(wrapper, 'common/index.js') },
    external: ['simple-yenc', '@eshaz/web-worker'],
    format: 'esm',
    platform: 'browser',
    legalComments: 'inline',
    outfile: join(out, 'mpg123.mjs'),
  })
  const aliases = relinkAliases()
  const files = []
  for (const [name, path] of Object.entries(aliases)) {
    const data = await readFile(path)
    files.push({ name, path: relative('.', path), sha256: sha256(data), bytes: data.length })
  }
  await writeFile(join(out, 'replacement-index.json'), JSON.stringify(files, null, 2) + '\n')
  console.log(JSON.stringify(files))
  if (process.argv.includes('--studio')) {
    const directory = await mkdtemp(join(out, 'studio-'))
    const audit = auditAliases(aliases)
    await vite({
      resolve: { alias: aliases },
      worker: { format: 'es', plugins: audit.plugins },
      build: { outDir: directory, emptyOutDir: false, reportCompressedSize: false },
      logLevel: 'warn',
    })
    audit.check()
    await copyFile('dist/THIRD_PARTY.txt', join(directory, 'THIRD_PARTY.txt'))
    const shell = 'import {buildShell} from "./scripts/storage-shell.mjs";await buildShell(process.argv[1])'
    execFileSync(process.execPath, ['--input-type=module', '-e', shell, directory], { stdio: 'inherit' })
    console.log('Isolated, locally relinked studio at', relative('.', directory))
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await run()
