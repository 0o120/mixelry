import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format } from 'prettier'

const root = fileURLToPath(new URL('../', import.meta.url))
const out = join(root, 'artifacts/vocal/plugins')
const source = join(root, 'src/webclap')
mkdirSync(out, { recursive: true })
const options = { encoding: 'utf8', windowsHide: true, cwd: root }
const suffix = process.platform === 'win32' ? '.exe' : ''
const candidates = [
  process.env.CLANGXX,
  process.platform === 'win32'
    ? join(process.env.ProgramFiles || 'C:/Program Files', 'LLVM/bin/clang++.exe')
    : '',
  'clang++',
]
const clang = candidates.find(
  (bin) => bin && spawnSync(bin, ['--print-targets'], options).stdout?.includes('wasm32'),
)
if (!clang) throw Error('Install Clang and wasm-ld with a wasm32 target or set CLANGXX and WASM_LD.')
const linker =
  process.env.WASM_LD ||
  (dirname(clang) === '.' ? 'wasm-ld' + suffix : join(dirname(clang), 'wasm-ld' + suffix))
function run(bin, args) {
  const result = spawnSync(bin, args, options)
  if (result.status !== 0) throw Error(result.error?.message || result.stderr)
  return result.stdout.trim()
}
console.log(run(clang, ['--version']).split('\n')[0], run(linker, ['--version']))
async function build(name, filename, symbols, plugin = true) {
  const wasm = join(out, filename)
  const obj = join(out, name + '.o')
  run(clang, [
    '--target=wasm32-unknown-unknown',
    '-std=c++17',
    '-O3',
    '-ffp-contract=off',
    '-ffreestanding',
    '-fno-exceptions',
    '-fno-rtti',
    '-fno-threadsafe-statics',
    '-fno-builtin',
    '-mbulk-memory',
    '-nostdlib',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-Wframe-larger-than=1024',
    '-c',
    join(source, name + '.cpp'),
    '-o',
    obj,
  ])
  run(linker, [
    '--no-entry',
    '--strip-all',
    ...(plugin
      ? [
          '--export-memory',
          '--export-table',
          '--growable-table',
          '--max-memory=67108864',
          '--initial-memory=262144',
          '-z',
          'stack-size=32768',
        ]
      : ['--allow-undefined', '-z', 'stack-size=4096']),
    ...symbols.map((k) => '--export=' + k),
    obj,
    '-o',
    wasm,
  ])
  const bytes = readFileSync(wasm),
    mod = new WebAssembly.Module(bytes)
  if (plugin) {
    if (WebAssembly.Module.imports(mod).length)
      throw Error('A standalone plug-in may not use ambient imports.')
    const api = new WebAssembly.Instance(mod).exports
    if (!(api.clap_entry?.value > 0)) throw Error('Expected the CLAP entry point.')
    api.__indirect_function_table.grow(1)
  }
  const chunks = bytes.toString('base64').match(/.{1,96}/g)
  const result = await format(
    [
      '// Generated with node scripts/webclap.mjs --emit. See docs/WEBCLAP.md.',
      'export const ' + name + 'Module=Uint8Array.from(atob(',
      chunks.map((chunk) => JSON.stringify(chunk)).join(' +\n'),
      '),c=>c.charCodeAt(0))',
    ].join('\n'),
    { parser: 'typescript', singleQuote: true, semi: false, printWidth: 110 },
  )
  const dest = join(source, name + '-built.ts')
  if (process.argv.includes('--emit')) writeFileSync(dest, result)
  if (process.argv.includes('--check') && readFileSync(dest, 'utf8').replaceAll('\r\n', '\n') !== result)
    throw Error('Regenerate ' + name + ' using the pinned Clang and wasm-ld versions.')
  console.log(filename, bytes.byteLength, 'bytes')
}
const exports = ['clap_entry', 'malloc', 'free', '_initialize']
await build('vocal', 'mixelry-vocal-tune.wclap', exports)

await build(
  'bridge',
  'host-bridge.wasm',
  [
    'query',
    'restart',
    'wake',
    'callback',
    'main_thread',
    'audio_thread',
    'event_size',
    'event_get',
    'event_push',
    'rescan',
    'clear',
    'flush',
    'changed',
    'log_message',
    'read_stream',
    'write_stream',
  ],
  false,
)
