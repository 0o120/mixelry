import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const candidates = [process.env.CLANG, 'clang']
if (process.platform === 'win32' && process.env.ProgramFiles)
  candidates.push(join(process.env.ProgramFiles, 'LLVM', 'bin', 'clang.exe'))
const clang = candidates.find(
  (name): name is string =>
    !!name &&
    !!spawnSync(name, ['--print-targets'], {
      windowsHide: true,
      encoding: 'utf8',
    }).stdout?.includes('wasm32'),
)
if (!clang) throw new Error('Set CLANG to a clang build with the wasm32 target and wasm-ld.')

export function compileKernel(kernel: string, simd: boolean, symbols: string[]) {
  const folder = mkdtempSync(join(tmpdir(), 'mixelry-kernel-'))
  const output = join(folder, 'kernel.wasm')
  try {
    const compiler = spawnSync(
      clang!,
      [
        '--target=wasm32-unknown-unknown',
        '-O3',
        '-ffp-contract=off',
        '-nostdlib',
        ...(simd ? ['-msimd128', '-DLANES=1'] : []),
        '-Wl,--no-entry',
        '-Wl,--strip-all',
        ...symbols.map((name) => '-Wl,--export=' + name),
        '-x',
        'c',
        '-',
        '-o',
        output,
      ],
      { input: kernel, encoding: 'utf8', windowsHide: true },
    )
    if (compiler.status !== 0) throw new Error(compiler.error?.message ?? compiler.stderr)
    return new Uint8Array(readFileSync(output))
  } finally {
    try {
      unlinkSync(output)
    } catch {}
    rmdirSync(folder)
  }
}
