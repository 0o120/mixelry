import { RATE } from '../../model'
import { median } from '../align'
import type { Candidate, Onset } from '../music'

const limit = (n: number) => Math.max(0, Math.min(1, n))

/** Four envelope followers separate simultaneous attacks from gradual changes
 * in level. Temporal localization is refined on original, non-decimated samples. */
export function detectOnsets(input: Float32Array, rate: number, sensitivity = 0.5): Onset[] {
  if (!input.length || !Number.isFinite(rate) || rate <= 0) return []
  const hop = Math.max(1, Math.round(rate * 0.003))
  const n = Math.ceil(input.length / hop)
  const bands = Array.from({ length: 4 }, () => new Float32Array(n))
  const max = new Float64Array(4)
  const peaks = new Float32Array(n)
  const low = -Math.expm1((-2 * Math.PI * 170) / rate)
  const high = -Math.expm1((-2 * Math.PI * 2100) / rate)
  let lp = 0,
    mid = 0,
    highest = 0
  for (let i = 0; i < n; i++) {
    let sub = 0,
      body = 0,
      air = 0,
      full = 0,
      peak = 0
    const a = i * hop,
      end = Math.min(input.length, a + hop)
    for (let j = a; j < end; j++) {
      const x = input[j]
      if (!Number.isFinite(x)) throw new Error('Beat detection needs finite samples.')
      lp += low * (x - lp)
      mid += high * (x - mid)
      const band = mid - lp
      sub += lp * lp
      body += band * band
      air += (x - mid) ** 2
      full += x * x
      peak = Math.max(peak, Math.abs(x))
    }
    bands[0][i] = Math.sqrt(sub / hop)
    bands[1][i] = Math.sqrt(body / hop)
    bands[2][i] = Math.sqrt(air / hop)
    bands[3][i] = Math.sqrt(full / hop)
    for (let b = 0; b < 4; b++) max[b] = Math.max(max[b], bands[b][i])
    peaks[i] = peak
    highest = Math.max(highest, peak)
  }
  if (highest < 1e-6) return []
  const novelty = new Float32Array(n)
  const tracking = new Float64Array(4)
  const floor = new Float64Array(4)
  const weight = [0.8, 1, 1.15, 1.1]
  for (let i = 0; i < n; i++) {
    let strongest = 0,
      average = 0
    for (let b = 0; b < 4; b++) {
      const energy = bands[b][i]
      const delta = Math.max(0, energy - tracking[b])
      const ratio = delta / (floor[b] + max[b] * 0.005 + max[3] * 0.0002 + 1e-10)
      const score = Math.log1p(ratio) * weight[b]
      strongest = Math.max(strongest, score)
      average += score * 0.25
      tracking[b] = Math.max(tracking[b] * 0.92, energy)
      floor[b] += 0.085 * (energy - floor[b])
    }
    novelty[i] = strongest * 0.7 + average * 0.3
  }
  const hits: Onset[] = []
  const threshold = 1.2 - 0.95 * limit(sensitivity)
  const minimum = Math.max(1e-5, highest * (0.018 * (1 - limit(sensitivity)) ** 2 + 0.001))
  for (let i = 0; i < n; i++) {
    const score = novelty[i]
    if (score < threshold || score <= (novelty[i - 1] ?? 0) || score < (novelty[i + 1] ?? 0)) continue
    let recent = 0,
      peak = 0
    for (let p = Math.max(0, i - 8); p < i; p++) recent = Math.max(recent, peaks[p])
    for (let p = i; p < Math.min(n, i + 4); p++) peak = Math.max(peak, peaks[p])
    if (peak < minimum) continue
    const from = Math.max(0, (i - 1) * hop)
    const to = Math.min(input.length, (i + 3) * hop)
    let frame = i * hop,
      found = false
    const gate = Math.max(peak * 0.12, recent * 1.16)
    // The first excursion beyond the preceding envelope is a better cut than
    // the attack peak itself. A derivative change can expose a masked drum.
    let slope = 0
    for (let j = from; j < to; j++) {
      if (Math.abs(input[j]) >= gate) {
        frame = j
        found = true
        break
      }
      const d = Math.abs(input[j] - (input[j - 1] ?? 0))
      if (j >= i * hop && d > slope) {
        slope = d
        frame = j
      }
    }
    if (!found && score < threshold * 1.2) continue
    const prior = hits.at(-1)
    const strength = limit((peak / highest) ** 0.65)
    if (prior && frame - prior.frame < rate * 0.025) {
      prior.strength = Math.max(prior.strength, strength)
    } else hits.push({ frame, strength })
  }
  return hits
}

type Match = { index: number; event: Onset }

function phaseFor(events: Onset[], period: number) {
  const n = 48
  const bins = new Float64Array(n)
  for (const event of events) {
    const index = Math.round(((event.frame % period) / period) * n) % n
    for (let i = -4; i <= 4; i++) bins[(index + n + i) % n] += (5 - Math.abs(i)) * event.strength
  }
  let best = 0
  for (let i = 1; i < n; i++) if (bins[i] > bins[best]) best = i
  return (best / n) * period
}

function nearest(events: Onset[], phase: number, period: number, tolerance: number) {
  const pairs: Match[] = []
  let best = 0
  for (const event of events) {
    const at = (event.frame - phase) / period
    const index = Math.round(at),
      distance = Math.abs(at - index)
    if (distance > tolerance) continue
    const score = event.strength * (1 - distance / (tolerance * 1.5))
    if (pairs.at(-1)?.index === index) {
      if (score > best) pairs[pairs.length - 1].event = event
      else continue
    } else pairs.push({ index, event })
    best = score
  }
  return pairs
}

function regression(pairs: Match[]) {
  let weight = 0,
    x = 0,
    y = 0
  for (const { index, event } of pairs) {
    weight += event.strength
    x += event.strength * index
    y += event.strength * event.frame
  }
  x /= weight
  y /= weight
  let cross = 0,
    xx = 0
  for (const { index, event } of pairs) {
    cross += event.strength * (index - x) * (event.frame - y)
    xx += event.strength * (index - x) ** 2
  }
  const period = cross / xx
  return { period, phase: y - period * x }
}

/** Locate the first *observed* downbeat. A click after a lead-in must not
 * induce invented beats in the preceding silence. Four-beat accents are
 * suggested only when a repeated contrast is present. */
function origin(pairs: Match[]) {
  const slots = [0, 0, 0, 0],
    counts = [0, 0, 0, 0]
  for (const { index, event } of pairs) {
    const i = ((index % 4) + 4) % 4
    slots[i] += event.strength
    counts[i]++
  }
  const levels = slots.map((level, i) => level / Math.max(1, counts[i]))
  const best = levels.indexOf(Math.max(...levels))
  const accent =
    counts[best] >= 2 && counts.every((c) => c > 0) ? levels[best] - [...levels].sort((a, b) => b - a)[1] : 0
  const first = accent > 0.08 ? (pairs.find((p) => ((p.index % 4) + 4) % 4 === best) ?? pairs[0]) : pairs[0]
  return { first, accent }
}

function subordinate(hits: Match[], meters = [2, 3]) {
  if (hits.length < 12) return 0
  let amount = 0
  for (const meter of meters) {
    const slots = Array.from({ length: meter }, () => [] as number[])
    for (const hit of hits) slots[((hit.index % meter) + meter) % meter].push(hit.event.strength)
    if (slots.some((values) => values.length < 4)) continue
    const levels = slots
      .map((list) => list.sort((a, b) => a - b)[Math.floor(list.length * 0.25)])
      .sort((a, b) => b - a)
    // A steady strong/weak alternation is evidence for a slower pulse.
    // The isolated accent of a four-beat pattern does not satisfy this test.
    const ratio = levels[0] / (levels[1] || 1)
    amount = Math.max(amount, limit((ratio - 1.35) / 0.65))
  }
  return amount
}

/** Fit one proposed period to the observed attack times. A spectral
 * hypothesis may be supported even when most attacks are subdivisions. */
export function measure(
  events: Onset[],
  period: number,
  rate: number,
  mass: number,
  spectral = false,
): Candidate | undefined {
  let phase = phaseFor(events, period)
  for (const tolerance of [0.15, 0.105]) {
    const pairs = nearest(events, phase, period, tolerance)
    if (pairs.length < 3) return
    const fit = regression(pairs)
    if (!(fit.period > 0 && Math.abs(fit.period / period - 1) < 0.05)) return
    phase = fit.phase
    period = fit.period
  }
  let hits = nearest(events, phase, period, 0.105)
  if (hits.length < 3) return
  const { first, accent } = origin(hits)
  // Refine a stable cluster without letting one late first hit or an
  // occasional syncopation move the whole grid. Keep the original support
  // test below for uncorroborated event-only candidates.
  if (hits.length >= 12) {
    const close = nearest(events, phase, period, 0.055)
    if (close.length >= hits.length * 0.8) {
      const fit = regression(close)
      if (Math.abs(fit.period / period - 1) < 0.01) {
        phase = fit.phase
        period = fit.period
        if (spectral) hits = close
      }
    }
  }
  const density = hits.length / (hits[hits.length - 1].index - hits[0].index + 1)
  let amount = 0,
    residual = 0
  for (const { index, event } of hits) {
    amount += event.strength
    residual += event.strength * (event.frame - (phase + index * period)) ** 2
  }
  const rms = Math.sqrt(residual / amount)
  const coverage = amount / mass
  const others = events.length - hits.length
  const contrast = others ? median(hits.map((h) => h.event.strength)) / ((mass - amount) / others || 1) : 1
  // A quieter subdivision should not turn the indicated pulse into eighths
  // or triplets. Reward coherent accent separation only when observed.
  const hierarchy = coverage + (1 - coverage) * 0.86 * limit((contrast - 1.35) / 0.4) * limit(coverage / 0.42)
  const alignment = Math.exp(-0.5 * (rms / Math.max(rate * 0.022, period * 0.052)) ** 2)
  const support = Math.min(1, 0.65 + hits.length / 20)
  const bpm = Math.round((6000 * rate) / period) / 100
  const metrical = 1 - 0.155 * limit((bpm - 180) / 60)
  const hierarchyWeight = 1 - 0.23 * subordinate(hits)
  const score = limit(
    ((0.55 * hierarchy + 0.45 * density) * alignment * support + 0.06 * accent) * metrical * hierarchyWeight,
  )
  if (!(bpm >= 20 && bpm <= 400)) return
  if (!spectral && !(coverage >= 0.18 && density >= 0.28 && score > 0.26)) return
  return {
    bpm,
    beat: period,
    score,
    phase: Math.max(0, Math.round(phase + first.index * period)),
    accent,
    alternation: subordinate(hits, [2]),
    matches: hits.length,
    rmsFrames: rms,
    firstBpm: bpm,
    lastBpm: bpm,
  }
}

/** Follow a coherent tempo ramp. Fit local periods against the beat index
 * and reject suggestions that amount to isolated jitter or missing support. */
function ramp(events: Onset[], rate: number, mass: number): Candidate | undefined {
  if (events.length < 9) return
  let best: Candidate | undefined
  for (let seed = 0; seed < Math.min(7, events.length - 8); seed++) {
    for (let ahead = 1; ahead <= 3; ahead++) {
      let period = events[seed + ahead].frame - events[seed].frame
      if (period < (rate * 60) / 250 || period > (rate * 60) / 45) continue
      const hits: Match[] = [{ index: 0, event: events[seed] }]
      for (let j = seed + ahead; j < events.length; j++) {
        const previous = hits[hits.length - 1]
        const frames = events[j].frame - previous.event.frame
        const count = Math.round(frames / period)
        if (count > 4) break
        if (count < 1 || Math.abs(frames / period - count) > 0.16) continue
        period = period * 0.35 + (frames / count) * 0.65
        hits.push({ index: previous.index + count, event: events[j] })
      }
      if (hits.length < 9) continue
      const last = hits[hits.length - 1].index
      const density = hits.length / (last + 1)
      const coverage = hits.reduce((sum, h) => sum + h.event.strength, 0) / mass
      if (density < 0.65 || coverage < 0.48) continue
      const intervals = hits.slice(1).map(({ index, event }, i) => ({
        index: (index + hits[i].index) / 2,
        event: { strength: 1, frame: (event.frame - hits[i].event.frame) / (index - hits[i].index) },
      }))
      const model = regression(intervals)
      const center = model.phase + (model.period * last) / 2
      const start = model.phase,
        stop = model.phase + model.period * last
      if (Math.min(start, stop) < (rate * 60) / 300 || Math.max(start, stop) > (rate * 60) / 30) continue
      const amount = Math.abs(start - stop) / center
      if (amount < 0.007 || amount > 0.85) continue
      let residual = 0,
        total = 0
      for (const h of intervals) {
        residual += (h.event.frame - model.phase - model.period * h.index) ** 2
        total += (h.event.frame - center) ** 2
      }
      const coherence = 1 - residual / Math.max(total, 1)
      const rmsFrames = Math.sqrt(residual / intervals.length)
      if (coherence < 0.72 || rmsFrames > center * 0.05) continue
      const { first, accent } = origin(hits)
      const grid = [first.event.frame]
      for (let i = hits.indexOf(first) + 1; i < hits.length; i++) {
        const prev = hits[i - 1],
          hit = hits[i],
          steps = hit.index - prev.index
        for (let j = 1; j <= steps; j++) {
          grid.push(Math.round(prev.event.frame + (j * (hit.event.frame - prev.event.frame)) / steps))
        }
      }
      const score =
        limit((0.55 * coverage + 0.45 * density) * Math.sqrt(coherence) + 0.06 * accent) *
        (1 - 0.24 * subordinate(hits))
      const tempo = (length: number) => Math.round((6000 * rate) / length) / 100
      if (!best || score > best.score)
        best = {
          bpm: tempo(center),
          beat: center,
          score,
          phase: grid[0],
          accent,
          grid,
          rmsFrames,
          matches: hits.length,
          firstBpm: tempo(start),
          lastBpm: tempo(stop),
        }
    }
  }
  return best
}

/** Collect hypotheses before the publication gate. A hypothesis is not
 * a detection until validated by the event or multi-band path. */
export function pulseEvidence(input: Onset[], rate = RATE) {
  if (input.length < 4 || !Number.isFinite(rate) || rate <= 0) return
  const events = input
    .filter((e) => Number.isFinite(e.strength) && e.strength > 0 && Number.isFinite(e.frame))
    .sort((a, b) => a.frame - b.frame)
  if (events.length < 4) return
  const mass = events.reduce((sum, e) => sum + e.strength, 0)
  const votes = new Map<number, number>()
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < Math.min(events.length, i + 10); j++) {
      const delta = (events[j].frame - events[i].frame) / rate
      if (delta < 0.08 || delta > 6) continue
      for (let count = 1; count <= 8; count++) {
        const bpm = (60 * count) / delta
        if (bpm < 35 || bpm > 300) continue
        const key = Math.round(bpm * 10)
        const value =
          Math.sqrt(events[i].strength * events[j].strength) /
          (1 + 0.25 * Math.abs(j - i - count) + 0.14 * (count - 1))
        votes.set(key, (votes.get(key) ?? 0) + value)
      }
    }
  }
  const candidates: Candidate[] = []
  const drift = ramp(events, rate, mass)
  if (drift) candidates.push(drift)
  // A quiet division between successive accents can make a real
  // accelerando look twice as fast. Track the accents independently
  // and still require a coherent ramp over a material share of attacks.
  if (events.length >= 18) {
    const levels = events.map((e) => e.strength).sort((a, b) => a - b)
    const floor = levels[Math.floor(0.95 * levels.length)] * 0.63
    const strong = events.filter((e) => e.strength >= floor)
    if (strong.length >= Math.max(9, 0.2 * events.length) && strong.length <= 0.8 * events.length) {
      const weight = strong.reduce((s, e) => s + e.strength, 0)
      if (weight / strong.length > (1.45 * (mass - weight)) / (events.length - strong.length)) {
        const follow = ramp(strong, rate, weight)
        if (follow && follow.matches >= strong.length * 0.6) {
          follow.score *= 0.96
          candidates.push(follow)
        }
      }
    }
  }
  const top = [...votes].sort((a, b) => b[1] - a[1]).slice(0, 42)
  const peak = top[0]?.[1] || 1
  for (const [bucket, votes] of top) {
    const c = measure(events, (600 * rate) / bucket, rate, mass)
    if (!c || c.matches < 4) continue
    c.score = limit(c.score * (0.85 + (0.15 * votes) / peak))
    candidates.push(c)
  }
  candidates.sort((a, b) => b.score - a.score)
  return { candidates, events, mass, peak, votes }
}

export function supported(c: Candidate, events: number) {
  return (
    c.score >= 0.64 &&
    c.matches >= Math.min(9, Math.ceil(events * 0.72)) &&
    (c.matches >= 8 || c.rmsFrames < c.beat * (c.matches <= 5 ? 0.0175 : 0.03))
  )
}
export function tempoCandidates(input: Onset[], rate = RATE): Candidate[] {
  const evidence = pulseEvidence(input, rate)
  if (!evidence) return []
  const { candidates, events, mass, peak, votes } = evidence
  // Testing many periods can fit four random hits inside a much longer
  // series. Require broad support before publishing any tempo. Isolated
  // clicks still remain available for navigation and manual grid editing.
  const main = candidates.find((c) => supported(c, events.length))
  if (!main) return []
  const selected = [main]
  const add = (point: Candidate | undefined) => {
    if (point && !selected.some((c) => Math.abs(c.bpm - point.bpm) < Math.max(1, c.bpm * 0.01)))
      selected.push(point)
  }
  for (const ratio of [2, 0.5]) {
    const candidate = measure(events, main.beat * ratio, rate, mass)
    if (candidate) {
      const bucket = Math.round(candidate.bpm * 10)
      candidate.score *= 0.85 + (0.15 * (votes.get(bucket) ?? 0)) / peak
      add(candidate)
    }
  }
  for (const candidate of candidates) {
    if (candidate.score > 0.42) add(candidate)
    if (selected.length >= 5) break
  }
  return selected.sort((a, b) => (a === main ? -1 : b === main ? 1 : b.score - a.score))
}
