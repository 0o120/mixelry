import { compileKernel } from './engine-compile'
import { filterCoefficients } from '../src/engine/effects'
import { signal } from './engine-fixtures'

// Standalone representative four-band EQ. Requires Clang with the wasm32
// target and wasm-ld at development time only. No prebuilt binary is needed.
// Each invocation includes copies into and out of private WASM memory.
const kernel = `
typedef struct { double a1, a2, b0, b1, b2; } Coefficients;
static Coefficients filters[4];
static double left[1024], right[1024];
extern double *leftPtr(void) { return left; }
extern double *rightPtr(void) { return right; }
extern Coefficients *filterPtr(void) { return filters; }
#ifdef LANES
typedef double Pair __attribute__((vector_size(16)));
static Pair first[4], second[4];
void process(int size) {
  for (int band = 0; band < 4; ++band) {
    Pair z1 = first[band], z2 = second[band];
    Coefficients c = filters[band];
    for (int i = 0; i < size; ++i) {
      Pair input = { left[i], right[i] };
      Pair y = input*c.b0 + z1;
      z1 = input*c.b1 - y*c.a1 + z2;
      z2 = input*c.b2 - y*c.a2;
      left[i] = y[0]; right[i] = y[1];
    }
    first[band] = z1; second[band] = z2;
  }
}
#else
static double l1[4], r1[4], l2[4], r2[4];
void process(int size) {
  for (int band = 0; band < 4; ++band) {
    double a = l1[band], b = r1[band], c = l2[band], d = r2[band];
    Coefficients f = filters[band];
    for (int i = 0; i < size; ++i) {
      double x = left[i], y = right[i];
      double u = x*f.b0 + a, v = y*f.b0 + b;
      a = f.b1*x - f.a1*u + c;
      b = f.b1*y - f.a1*v + d;
      c = f.b2*x - f.a2*u;
      d = f.b2*y - f.a2*v;
      left[i] = u; right[i] = v;
    }
    l1[band] = a; r1[band] = b; l2[band] = c; r2[band] = d;
  }
}
#endif
`

type Run = (left: Float64Array, right: Float64Array) => void
type Processor = { name: string; run: Run; bytes: number; memory: number; startupMs: number }
const coefficients = [85, 500, 2800, 12000].map((f) =>
  filterCoefficients('eq', 48000, f, 1, f > 1000 ? 2 : -3),
)

const compile = (simd: boolean) =>
  compileKernel(kernel, simd, ['leftPtr', 'rightPtr', 'filterPtr', 'process'])
function wasm(input: Uint8Array<ArrayBuffer>, name: string, n: number): Processor {
  const start = performance.now()
  const api = new WebAssembly.Instance(new WebAssembly.Module(input)).exports as unknown as {
    memory: WebAssembly.Memory
    leftPtr(): number
    rightPtr(): number
    filterPtr(): number
    process(n: number): void
  }
  const heap = api.memory.buffer
  const l = new Float64Array(heap, api.leftPtr(), n)
  const r = new Float64Array(heap, api.rightPtr(), n)
  const values = new Float64Array(heap, api.filterPtr(), 20)
  let offset = 0
  for (const c of coefficients) {
    values.set([c.a1, c.a2, c.b0, c.b1, c.b2], offset)
    offset += 5
  }
  const run: Run = (left, right) => {
    l.set(left)
    r.set(right)
    api.process(n)
    left.set(l)
    right.set(r)
  }
  return { name, run, bytes: input.length, memory: heap.byteLength, startupMs: performance.now() - start }
}

function js(): Processor {
  const start = performance.now()
  const state = new Float64Array(16)
  const run: Run = (left, right) => {
    for (let band = 0; band < 4; band++) {
      const index = 4 * band,
        f = coefficients[band]
      let a = state[index],
        b = state[index + 1],
        c = state[index + 2],
        d = state[index + 3]
      for (let i = 0; i < left.length; i++) {
        const x = left[i],
          y = right[i]
        const u = x * f.b0 + a,
          v = y * f.b0 + b
        a = f.b1 * x - f.a1 * u + c
        b = f.b1 * y - f.a1 * v + d
        c = f.b2 * x - f.a2 * u
        d = f.b2 * y - f.a2 * v
        left[i] = u
        right[i] = v
      }
      state[index] = a
      state[index + 1] = b
      state[index + 2] = c
      state[index + 3] = d
    }
  }
  return { name: 'js', bytes: 0, memory: state.byteLength, startupMs: performance.now() - start, run }
}

const scalar = compile(false),
  simd = compile(true)
for (const n of [128, 1024]) {
  const total = 2 ** 22
  const blocks = total / n
  const a = Float64Array.from(signal(n)),
    b = Float64Array.from(signal(n, 2814))
  const left = a.slice(),
    right = b.slice()
  let reference: Float64Array | undefined
  const processors = [js(), wasm(scalar, 'wasm', n)]
  if (WebAssembly.validate(simd)) processors.push(wasm(simd, 'simd', n))
  for (const engine of processors) {
    const duration: number[] = []
    for (let pass = 0; pass < 6; pass++) {
      const start = performance.now()
      for (let i = 0; i < blocks; i++) {
        left.set(a)
        right.set(b)
        engine.run(left, right)
      }
      if (pass) duration.push(performance.now() - start)
    }
    duration.sort((a, b) => a - b)
    const actual = Float64Array.from([...left, ...right])
    reference ??= actual
    let error = 0
    for (let i = 0; i < actual.length; i++) error = Math.max(error, Math.abs(actual[i] - reference[i]))
    if (error !== 0) throw new Error('Kernel mismatch ' + error)
    console.log(
      JSON.stringify({
        name: engine.name,
        size: n,
        frames: total,
        bytes: engine.bytes,
        heap: engine.memory,
        error,
        startupMs: +engine.startupMs.toFixed(4),
        medianMs: +duration[2].toFixed(3),
        nsPerFrame: +((duration[2] * 1e6) / total).toFixed(3),
      }),
    )
  }
}
