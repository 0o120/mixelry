/** Visual FFT code generation. N and the leaf size are validated powers
 * of two. No project strings or URLs become executable shader source. */
export function planGeometry(size: number, memoryLimit = 16384) {
  if (!Number.isSafeInteger(size) || size < 64 || size > 32768 || size & (size - 1)) {
    throw new Error('Choose a spectral FFT size from 64 through 32768.')
  }
  if (memoryLimit < 16384) throw new Error('Insufficient WebGPU workgroup memory.')
  const leaf = Math.min(size, memoryLimit >= 32768 ? 4096 : 2048)
  const threads = Math.min(256, leaf / 2)
  const merges: number[] = []
  for (let n = leaf * 2; n <= size; n *= 2) merges.push(n)
  return { size, leaf, threads, merges, groups: size / leaf }
}

export function shader(size: number, memoryLimit = 16384) {
  const { leaf, threads, merges } = planGeometry(size, memoryLimit)
  const source = merges.length ? 'scratch[column * N + k]' : 'tile[k]'
  const mirror = merges.length ? 'scratch[column * N + twin]' : 'tile[twin]'
  const fold = [
    'for (var row = lane; row < params.rows; row += THREADS) {',
    '  let edges = bands[row];',
    '  var peak = 0.0;',
    '  for (var k = edges.x; k < edges.y; k++) {',
    '    let z = ' + source + ';',
    '    var power = dot(z, z);',
    // z=L+iR. Both inputs are real, hence power(L)+power(R) is half
    // the sum of the two mirrored complex magnitudes squared.
    '    if (params.channel == 1u) {',
    '      let twin = (N - k) & (N - 1u);',
    '      let p = ' + mirror + ';',
    '      power = 0.25 * (power + dot(p, p));',
    '    }',
    '    if (k != 0u && k != N / 2u) { power *= 4.0; }',
    '    peak = max(peak, power);',
    '  }',
    '  result[row * params.columns + column] = log2(max(1e-20, peak * taper[N])) * 3.01029995664;',
    '}',
  ].join('\n')
  const stages = merges.map((span) =>
    [
      '@compute @workgroup_size(' + threads + ')',
      'fn stage' + span + '(@builtin(global_invocation_id) id: vec3u) {',
      '  let i = id.x;',
      '  let offset = id.y * N;',
      '  let j = i & ' + (span / 2 - 1) + 'u;',
      '  let a = offset + 2u * i - j;',
      '  let b = a + ' + span / 2 + 'u;',
      '  let z = multiply(scratch[b], roots[j * ' + size / span + 'u]);',
      '  let y = scratch[a];',
      '  scratch[b] = y - z;',
      '  scratch[a] = y + z;',
      '}',
    ].join('\n'),
  )
  return [
    'const N = ' + size + 'u;',
    'const LEAF = ' + leaf + 'u;',
    'const THREADS = ' + threads + 'u;',
    'struct Params { columns: u32, rows: u32, plane: u32, channel: u32 }',
    '@group(0) @binding(0) var<storage,read> input: array<f32>;',
    '@group(0) @binding(1) var<storage,read> taper: array<f32>;',
    '@group(0) @binding(2) var<storage,read> roots: array<vec2f>;',
    '@group(0) @binding(3) var<storage,read> offsets: array<u32>;',
    '@group(0) @binding(4) var<storage,read> bands: array<vec2u>;',
    '@group(0) @binding(5) var<storage,read_write> scratch: array<vec2f>;',
    '@group(0) @binding(6) var<storage,read_write> result: array<f32>;',
    '@group(0) @binding(7) var<uniform> params: Params;',
    'var<workgroup> tile: array<vec2f, ' + leaf + '>;',
    'fn multiply(a: vec2f, b: vec2f) -> vec2f {',
    '  return vec2f(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x);',
    '}',
    '@compute @workgroup_size(' + threads + ')',
    'fn transform(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) lane: u32) {',
    '  let column = g.y;',
    '  let start = offsets[column];',
    '  for (var i = lane; i < LEAF; i += THREADS) {',
    '    let j = reverseBits(g.x * LEAF + i) >> ' + (32 - Math.log2(size)) + 'u;',
    '    let a = input[start + j];',
    '    let b = input[start + j + params.plane];',
    '    var value = vec2f(a, 0.0);',
    '    if (params.channel == 1u) { value = vec2f(a, b); }',
    '    if (params.channel == 2u) { value.x = 0.5 * (a + b); }',
    '    if (params.channel == 3u) { value.x = 0.5 * (a - b); }',
    '    tile[i] = value * taper[j];',
    '  }',
    '  workgroupBarrier();',
    '  for (var span = 2u; span <= LEAF; span *= 2u) {',
    '    let width = span / 2u;',
    '    for (var i = lane; i < LEAF / 2u; i += THREADS) {',
    '      let j = i & (width - 1u);',
    '      let a = 2u * i - j;',
    '      let b = a + width;',
    '      let z = multiply(tile[b], roots[j * (N / span)]);',
    '      let y = tile[a];',
    '      tile[b] = y - z;',
    '      tile[a] = y + z;',
    '    }',
    '    workgroupBarrier();',
    '  }',
    merges.length
      ? [
          '  for (var i = lane; i < LEAF; i += THREADS) {',
          '    scratch[column * N + g.x * LEAF + i] = tile[i];',
          '  }',
        ].join('\n')
      : fold,
    '}',
    ...stages,
    merges.length
      ? [
          '@compute @workgroup_size(' + threads + ')',
          'fn aggregate(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) lane: u32) {',
          '  let column = g.y;',
          fold,
          '}',
        ].join('\n')
      : '',
  ].join('\n')
}
