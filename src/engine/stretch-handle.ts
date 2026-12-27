// A uniform extension can be much shorter than one analysis interval.
// Use native-rate overlapping grains for these fragments. The existing
// print remains outside this operation and is never read for synthesis.
export const SHORT_HANDLE = 2048

type Description = {
  low: number
  high: number
  mean: number
  variance: number
  turns: number
  step: number
}

function describe(input: Float32Array): Description {
  let low = Infinity,
    high = -Infinity,
    sum = 0,
    direction = 0,
    turns = 0,
    step = 0
  for (let i = 0; i < input.length; i++) {
    const v = input[i]
    if (!Number.isFinite(v)) throw new Error('Stretch input contains a non-finite sample.')
    low = Math.min(low, v)
    high = Math.max(high, v)
    sum += v
    if (i && v !== input[i - 1]) {
      step = Math.max(step, Math.abs(v - input[i - 1]))
      const next = v > input[i - 1] ? 1 : -1
      if (direction && direction !== next) turns++
      direction = next
    }
  }
  const mean = sum / input.length
  let variance = 0
  for (let i = 0; i < input.length; i++) variance += (input[i] - mean) ** 2
  return { low, high, mean, variance: variance / input.length, turns, step }
}

function interpolate(x: Float32Array, position: number) {
  const i = Math.floor(position),
    f = position - i
  const a = x[i - 1],
    b = x[i],
    c = x[i + 1],
    d = x[i + 2]
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))
}

/** A repeating waveform can be shorter than a useful synthesis grain.
 * Locate a matching period, then verify the fractional lag against the
 * complete overlap. No oscillator or synthetic continuation is added. */
function periodOf(plane: Float32Array, info: Description, rate: number) {
  const n = plane.length
  if (n < 24 || info.turns < 3) return 0
  const max = Math.min(Math.floor((n - 4) * 0.6), Math.ceil(rate / 35))
  const width = n - max - 2,
    probes = Math.min(width, 64)
  const power = info.variance
  function error(lag: number) {
    let loss = 0
    for (let j = 0; j < probes; j++) {
      const i = Math.floor(((j + 0.1 + (((j * 13) % probes) * 0.8) / probes) * width) / probes)
      loss += (plane[i] - plane[i + lag]) ** 2
    }
    return loss / (probes * power)
  }
  let a = error(2),
    b = error(3)
  let checks = 0
  for (let lag = 4; lag <= max; lag++) {
    const c = error(lag)
    if (b <= a && b <= c && b < 0.065 && a + c > 2 * b) {
      if (++checks > 8) break
      const period = lag - 1 + (0.5 * (a - c)) / (a + c - 2 * b)
      const count = Math.floor(n - period) - 2
      let loss = 0
      for (let i = 0; i < count; i++) {
        loss += (plane[i] - interpolate(plane, i + period)) ** 2
        if (loss > count * power * 1e-4) break
      }
      if (loss <= count * power * 1e-4) return period
    }
    a = b
    b = c
  }
  return 0
}
function repeat(plane: Float32Array, out: Float32Array, period: number, info: Description, rate: number) {
  const n = plane.length,
    m = out.length
  const origin = Math.floor((n - period) / 2)
  const tail = Math.max(1, Math.min(Math.round(rate * 0.0015), Math.floor((Math.min(n, m) - 1) / 4)))
  for (let i = 1; i < m - 1; i++) {
    let value = i < n ? plane[i] : interpolate(plane, origin + ((i - origin) % period))
    const k = m - 1 - i
    if (k < tail) value += (plane[n - 1 - k] - value) * (0.5 + 0.5 * Math.cos((Math.PI * k) / tail))
    out[i] = Math.max(info.low, Math.min(info.high, value))
  }
}

function shape(input: Float32Array, out: Float32Array) {
  const scale = (input.length - 1) / (out.length - 1)
  for (let i = 1; i < out.length - 1; i++) {
    const pos = i * scale,
      a = Math.floor(pos)
    out[i] = input[a] + (input[a + 1] - input[a]) * (pos - a)
  }
}

// For an isolated hit surrounded by silence, move one copy of the dry
// waveform to the mapped instant. All microphones keep their offsets.
function isolated(input: Float32Array[], out: Float32Array[], rate: number) {
  const n = input[0].length,
    m = out[0].length
  const limit = Math.max(1, Math.min(Math.floor(n / 8), Math.round(rate * 0.004)))
  let first = n,
    last = -1,
    peak = 0,
    at = 0
  for (const channel of input) {
    const base = channel[0]
    if (base !== channel[n - 1]) return false
    for (let i = 1; i < n - 1; i++) {
      const a = Math.abs(channel[i] - base)
      if (!a) continue
      first = Math.min(first, i)
      last = Math.max(last, i)
      if (last - first >= limit) return false
      if (a > peak) {
        at = i
        peak = a
      }
    }
  }
  if (!peak) return false
  const mapped = first === 1 ? at : last === n - 2 ? at + m - n : Math.round((at * (m - 1)) / (n - 1))
  const hit = Math.max(1, Math.min(m - 2, mapped))
  const from = Math.max(first, 1 + at - hit),
    to = Math.min(last, m - 2 + at - hit)
  for (let c = 0; c < input.length; c++) {
    out[c].fill(input[c][0])
    out[c].set(input[c].subarray(from, to + 1), hit + from - at)
  }
  return true
}

/** Choose one common placement from the centered channel energies.
 * This retains sign and phase relationships even when a stereo sum
 * would cancel the signal used to find the overlap. */
function grains(
  input: Float32Array[],
  out: Float32Array[],
  info: Description[],
  rate: number,
  active: number[],
) {
  const n = input[0].length,
    m = out[0].length
  const hop = Math.max(
    1,
    Math.min(Math.round(rate * 0.009), Math.floor((n - 1) / 4), Math.floor((m - 1) / 3)),
  )
  const count = Math.ceil((m - 1) / hop)
  const radius = Math.min(Math.round(rate * 0.012), Math.ceil((n - 1) / 4))
  if (!active.length) return
  const probes = new Int32Array(32)
  let start = 0,
    previous = 0
  for (let g = 1; g <= count; g++) {
    const end = Math.round((g * (m - 1)) / count)
    const width = end - start
    let center = n - 1
    if (g < count) {
      const next = Math.round(((g + 1) * (m - 1)) / count) - end
      const ideal = Math.round((end * (n - 1)) / (m - 1))
      const lo = Math.max(width, ideal - radius),
        hi = Math.min(n - 1 - next, ideal + radius)
      center = Math.max(lo, Math.min(hi, ideal))
      const size = Math.min(width, probes.length)
      for (let i = 0; i < size; i++)
        probes[i] = Math.floor(((i + 0.15 + (((i * 13) % size) * 0.7) / size) * width) / size)
      const score = (where: number) => {
        let dot = 0,
          energy = 0
        for (let c = 0; c < active.length; c++) {
          const k = active[c],
            plane = input[k],
            mean = info[k].mean
          for (let j = 0; j < size; j++) {
            const offset = probes[j]
            const a = plane[previous + offset] - mean,
              b = plane[where - width + offset] - mean
            dot += a * b
            energy += a * a + b * b
          }
        }
        return (energy ? (2 * dot) / energy : 0) - (0.025 * Math.abs(where - ideal)) / radius
      }
      let best = score(center)
      let step = Math.max(1, Math.ceil((hi - lo) / 128))
      for (let i = lo; i <= hi; i += step) {
        const q = score(i)
        if (q > best) {
          center = i
          best = q
        }
      }
      while (step > 1) {
        const at = center
        step = Math.floor(step / 2)
        for (const candidate of [at - step, at + step]) {
          if (candidate < lo || candidate > hi) continue
          const q = score(candidate)
          if (q > best) {
            center = candidate
            best = q
          }
        }
      }
    }
    for (let j = 0; j < width; j++) {
      const w = 0.5 - 0.5 * Math.cos((Math.PI * j) / width)
      for (const c of active) {
        const x = input[c]
        out[c][start + j] = (1 - w) * x[previous + j] + w * x[center - width + j]
      }
    }
    start = end
    previous = center
  }
}

function limitSteps(values: Float32Array, step: number) {
  for (let i = 1; i < values.length - 1; i++)
    values[i] = Math.max(values[i - 1] - step, Math.min(values[i - 1] + step, values[i]))
  for (let i = values.length - 2; i > 0; i--)
    values[i] = Math.max(values[i + 1] - step, Math.min(values[i + 1] + step, values[i]))
}

// A uniform offset preserves every existing slope. The two cones from
// the fixed endpoints and the source range bound its permitted value at
// each sample. Projection onto this interval also preserves the slew cap.
function center(values: Float32Array, info: Description, step: number, goal: number) {
  const { low, high } = info,
    m = values.length
  const start = values[0],
    end = values[m - 1]
  let sum = 0
  for (const v of values) sum += v
  if (Math.abs(sum - goal) < (high - low) * m * 1e-7) return
  let a = low - high,
    b = high - low
  for (let pass = 0; pass <= 23; pass++) {
    const shift = (a + b) * 0.5
    sum = start + end
    for (let i = 1; i < m - 1; i++) {
      const left = i * step,
        right = (m - 1 - i) * step
      const value = Math.max(
        low,
        start - left,
        end - right,
        Math.min(high, start + left, end + right, values[i] + shift),
      )
      if (pass === 23) values[i] = value
      sum += value
    }
    if (sum < goal) a = shift
    else b = shift
  }
}

/** Control the short fragment's DC and AC energy while leaving both
 * endpoints untouched. Taper corrections near the join so a smooth
 * native slope stays smooth. Never exceed the original channel range. */
function condition(input: Float32Array, out: Float32Array, info: Description, rate: number) {
  const m = out.length
  const { mean, low, high, variance } = info
  const step = Math.max(1.125 * info.step, (4 * (high - low)) / (m - 1))
  if (m <= 4) {
    const a = out[0],
      b = out[m - 1]
    const middle = Math.max(low, Math.min(high, (m * mean - a - b) / (m - 2)))
    const power = (variance + mean * mean) * m - a * a - b * b
    if (m === 3) {
      // A single interior value cannot match both moments. A zero at
      // both edges must not erase a bipolar fragment completely.
      out[1] = middle * middle < power * 0.1 ? (Math.abs(low) > Math.abs(high) ? low : high) : middle
    } else {
      const delta = Math.min(high - middle, middle - low, Math.sqrt(Math.max(0, power / 2 - middle * middle)))
      const direction = out[1] < out[2] ? -1 : 1
      out[1] = middle + direction * delta
      out[2] = middle - direction * delta
    }
    return
  }
  const edge = Math.max(1, Math.min(Math.floor((m - 1) / 5), Math.round(rate * 0.0008)))
  const weights = new Float64Array(edge)
  let mass = m - 2
  for (let i = 1; i < edge; i++) {
    weights[i] = 0.5 - 0.5 * Math.cos((Math.PI * i) / edge)
    mass -= 2 * (1 - weights[i])
  }
  let printed = describe(out)
  if (printed.variance < variance * 0.05) {
    shape(input, out)
    printed = describe(out)
  }
  if (printed.variance < variance * 0.05 && m < input.length) {
    // A very short edit can sample the same zero crossing at every
    // position. Keep a representative excursion in each interior bin.
    const width = (input.length - 2) / (m - 2)
    for (let i = 1; i < m - 1; i++) {
      const end = 1 + Math.floor(i * width)
      let peak = 1 + Math.floor((i - 1) * width)
      for (let j = peak + 1; j < end; j++)
        if (Math.abs(input[j] - mean) > Math.abs(input[peak] - mean)) peak = j
      out[i] = input[peak]
    }
    printed = describe(out)
  }
  // Retain the exact source slope on each side of the splice where
  // enough interior samples remain to distribute the correction.
  const pin = Math.min(input.length, m) >= 32
  const free = pin ? out.subarray(1, m - 1) : out
  const goal = pin ? m * mean - out[0] - out[m - 1] : m * mean
  function smooth() {
    if (pin) {
      out[1] = input[1]
      out[m - 2] = input[input.length - 2]
    }
    if (step < high - low) limitSteps(free, step)
  }
  for (let pass = 0; pass < 5; pass++) {
    const difference = mean - printed.mean
    const scale = printed.variance > 0 ? Math.sqrt(variance / printed.variance) : 1
    const gain = Math.max(0.7, Math.min(1.4, scale))
    if (Math.abs(difference) < (high - low) * 1e-6 && Math.abs(gain - 1) < 0.004) break
    const shift = (difference * m) / mass
    for (let i = 1; i < m - 1; i++) {
      const d = Math.min(i, m - 1 - i),
        w = d < edge ? weights[d] : 1
      const v = out[i]
      out[i] = Math.max(low, Math.min(high, v + w * ((gain - 1) * (v - printed.mean) + shift)))
    }
    smooth()
    printed = describe(out)
  }
  smooth()
  center(free, info, step, goal)
}

/** Both resident and file print paths call this once per linked group.
 * Under the 16× ratio bound the larger side fits in 1 MiB at 8 channels. */
export function stretchHandle(input: Float32Array[], length: number, rate: number) {
  const n = input[0].length
  const info = input.map(describe)
  const out = input.map((c) => {
    const values = new Float32Array(length)
    values[0] = c[0]
    if (length > 1) values[length - 1] = c[n - 1]
    return values
  })
  if (length < 3 || isolated(input, out, rate)) return out
  const bounded = n < 8 || length < 8
  const active: number[] = []
  for (let c = 0; c < input.length; c++) {
    const state = info[c],
      x = input[c],
      y = out[c]
    if (state.low === state.high) y.fill(state.low)
    else if (!state.turns && Math.min(n, length) >= 32) {
      y[1] = x[1]
      y[length - 2] = x[n - 2]
      shape(x.subarray(1, n - 1), y.subarray(1, length - 1))
    } else if (bounded || state.turns < 3) shape(x, y)
    else {
      const period = periodOf(x, state, rate)
      if (period && length >= period) repeat(x, y, period, state, rate)
      else active.push(c)
    }
  }
  grains(input, out, info, rate, active)
  for (let c = 0; c < input.length; c++) if (info[c].turns) condition(input[c], out[c], info[c], rate)
  return out
}
