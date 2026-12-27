import { compileKernel } from './engine-compile'
import { signal } from './engine-fixtures'
import { writeFileSync } from 'node:fs'

// Compile the regular phase-grid case. Allocate the coefficient bank
// after static scratch space, once before the first render call.
// Evaluate scalar and SIMD Float64 accumulators against direct JS sums.
const source = `
typedef float F2 __attribute__((vector_size(8), aligned(1), may_alias));
typedef double D2 __attribute__((vector_size(16)));
extern unsigned char __heap_base;
static float left[4864], right[4864];
static double outL[1024], outR[1024];
float *coefficients(void) { return (float*)&__heap_base; }
float *a(void) { return left; }
float *b(void) { return right; }
double *l(void) { return outL; }
double *r(void) { return outR; }
static inline D2 read2(float *p) { return __builtin_convertvector(*(F2*)p, D2); }
void process(int n, double first, double step, int phases, int taps) {
  float *table = coefficients();
  for (int i=0; i<n; ++i) {
    const double pos = first + i*step;
    const int start = (int)pos;
    const int phase = (int)((pos-start)*phases + 0.5);
    const int base = phase*taps;
    #ifdef LANES
    D2 x={0,0}, y={0,0};
    #pragma clang loop unroll_count(4)
    for (int j=0; j<taps; j+=2) {
      const D2 w=read2(table+base+j);
      x+=read2(left+start+j)*w;
      y+=read2(right+start+j)*w;
    }
    outL[i]=x[0]+x[1]; outR[i]=y[0]+y[1];
    #else
    double x=0, y=0;
    for (int j=0; j<taps; ++j) {
      double w=table[base+j];
      x+=left[start+j]*w;
      y+=right[start+j]*w;
    }
    outL[i]=x; outR[i]=y;
    #endif
  }
}
`

const symbols = ['coefficients', 'a', 'b', 'l', 'r', 'process']
const scalar = compileKernel(source, false, symbols)
const simd = compileKernel(source, true, symbols)
if (process.argv.includes('--emit')) {
  const contents = [
    '// First-party DSP generated with Clang 21.1.1 from scripts/engine-fir.ts.',
    '// Regenerate with npx tsx scripts/engine-fir.ts --emit. No runtime compiler required.',
    'export const scalar = new Uint8Array([' + scalar.join(',') + '])',
    'export const simd = new Uint8Array([' + simd.join(',') + '])',
    '',
  ].join('\n')
  writeFileSync(new URL('../src/engine/fir-built.ts', import.meta.url), contents)
}
if (process.argv.includes('--check')) {
  const built = await import('../src/engine/fir-built')
  if (!Buffer.from(built.scalar).equals(scalar) || !Buffer.from(built.simd).equals(simd)) {
    throw new Error(
      'The generated FIR byte arrays differ. Check the Clang 21.1.1 toolchain before updating them.',
    )
  }
}
// Load the reference only after emission so a clean regeneration works
// without an existing copy of the generated module.
const { kernelFor } = await import('../src/engine/sample')
const step = 44100 / 48000
const table = kernelFor(step).values
const left = signal(131072),
  right = signal(131072, 74997)
const a = new Float64Array(1024),
  b = new Float64Array(1024)
function reference(size: number, offset: number) {
  for (let i = 0; i < size; i++) {
    const pos = i * step,
      first = Math.floor(pos)
    const base = 192 * Math.round((pos - first) * 640)
    let x = 0,
      y = 0
    for (let j = 0; j < 192; j++) {
      const weight = table[base + j]
      x += left[offset + first + j] * weight
      y += right[offset + first + j] * weight
    }
    a[i] = x
    b[i] = y
  }
}

function instance(code: Uint8Array<ArrayBuffer>) {
  const before = performance.now()
  const module = new WebAssembly.Module(code)
  const exports = new WebAssembly.Instance(module).exports as unknown as {
    memory: WebAssembly.Memory
    a(): number
    b(): number
    l(): number
    r(): number
    coefficients(): number
    process(size: number, first: number, step: number, phases: number, taps: number): void
  }
  const bytes = exports.coefficients() + table.byteLength
  if (exports.memory.buffer.byteLength < bytes)
    exports.memory.grow(Math.ceil((bytes - exports.memory.buffer.byteLength) / 65536))
  const memory = exports.memory.buffer
  const x = new Float32Array(memory, exports.a(), 1216)
  const y = new Float32Array(memory, exports.b(), 1216)
  const outL = new Float64Array(memory, exports.l(), 1024)
  const outR = new Float64Array(memory, exports.r(), 1024)
  new Float32Array(memory, exports.coefficients(), table.length).set(table)
  const startupMs = performance.now() - before
  return {
    startupMs,
    bytes: code.byteLength,
    memory: memory.byteLength,
    run(size: number, offset: number) {
      for (let i = 0; i < size + 192; i++) {
        x[i] = left[offset + i]
        y[i] = right[offset + i]
      }
      exports.process(size, 0, step, 640, 192)
      for (let i = 0; i < size; i++) {
        a[i] = outL[i]
        b[i] = outR[i]
      }
    },
  }
}

for (const size of [128, 1024]) {
  const frames = 2 ** 18
  const test = [
    { name: 'js', run: reference, bytes: 0, memory: 0, startupMs: 0 },
    { name: 'scalar', ...instance(scalar) },
    { name: 'simd', ...instance(simd) },
  ]
  let targetA = a.slice(),
    targetB = b.slice()
  for (const processor of test) {
    const times = []
    for (let pass = 0; pass < 6; pass++) {
      const before = performance.now()
      for (let i = 0; i < frames; i += size) processor.run(size, i % 117243)
      if (pass) times.push(performance.now() - before)
    }
    times.sort((a, b) => a - b)
    if (processor.name === 'js') {
      targetA = a.slice()
      targetB = b.slice()
    }
    let maxError = 0
    for (let i = 0; i < size; i++)
      maxError = Math.max(maxError, Math.abs(a[i] - targetA[i]), Math.abs(b[i] - targetB[i]))
    if (maxError > 1e-12) throw new Error('FIR mismatch ' + maxError)
    console.log(
      JSON.stringify({ ...processor, size, frames, nsPerFrame: (1e6 * times[2]) / frames, maxError }),
    )
  }
}
