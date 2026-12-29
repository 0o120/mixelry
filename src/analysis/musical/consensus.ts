import { RATE, type Job } from '../../model'
import type { Candidate } from '../music'
import { measure, pulseEvidence, supported } from './rhythm'
import type { Side, Section } from './scan'
import { frequencyPeaks, lagPeaks, support } from './tempogram'

type Result = { tempos: Candidate[]; suggestions: Candidate[]; varying?: boolean }
const cap = (x: number) => Math.max(0, Math.min(x, 1))
const frequency = (c: Candidate) => (RATE * 60) / c.beat
const close = (a: number, b: number) => Math.abs(a / b - 1) < 0.012
type Option = { candidate: Candidate; rank: number; confirmed: boolean }

/** Detect mutually incompatible stable regions before attempting a
 * single fit through the entire song. Half and double counts agree. */
function sectionPulses(tracks: Side[], sections: Section[], job: Job) {
  const groups: { best: Candidate; count: number }[] = []
  if (sections.length < 2) return groups
  const offsets = tracks.map(() => 0)
  for (const section of sections) {
    job.signal?.throwIfAborted()
    let winner: Candidate | undefined
    for (const [i, track] of tracks.entries()) {
      const from = offsets[i]
      while (offsets[i] < track.events.length && track.events[offsets[i]].frame < section.end) offsets[i]++
      if (offsets[i] - from < 9) continue
      const c = pulseEvidence(track.events.slice(from, offsets[i]))?.candidates[0]
      if (!c || c.grid || c.score < 0.7 || c.matches < 9 || c.rmsFrames > c.beat * 0.02) continue
      if (!winner || c.score > winner.score) winner = { ...c, channel: track.channel }
    }
    if (!winner) continue
    const tempo = winner.bpm
    const g = groups.find((g) => [0.25, 0.5, 1, 2, 4].some((r) => close(tempo, g.best.bpm * r)))
    if (!g) groups.push({ best: winner, count: 1 })
    else g.count++
  }
  return groups.sort((a, b) => b.count - a.count)
}

function distinct(list: Option[], count: number) {
  const chosen: Candidate[] = []
  for (const { candidate } of list) {
    if (!chosen.some((c) => close(c.bpm, candidate.bpm))) chosen.push(candidate)
    if (chosen.length === count) break
  }
  return chosen
}

/** Rank metrical interpretations of the same recording. The score shown to
 * the user measures evidence, while the preference for a comfortable
 * counting level only breaks ambiguity between supported interpretations. */
export function consensus(
  tracks: Side[],
  sections: Section[],
  envelope: Float32Array,
  job: Job = {},
): Result {
  const sources = tracks.flatMap((track) => {
    const e = pulseEvidence(track.events)
    return e ? [{ ...track, ...e }] : []
  })
  const none = { tempos: [], suggestions: [] }
  if (!sources.length) return none
  const local = sectionPulses(tracks, sections, job)
  const stable = local.reduce((n, g) => n + g.count, 0)
  if (local.length > 1 && stable >= sections.length * 0.5 && local[0].count <= stable * 0.6) {
    return {
      tempos: [],
      varying: true,
      suggestions: local.slice(0, 3).map(({ best, count }) => ({
        ...best,
        sections: count,
        tentative: true,
        score: (best.score * count) / stable,
      })),
    }
  }
  const seeds: number[] = []
  function seed(bpm: number) {
    for (const ratio of [1, 0.5, 2]) {
      const t = bpm * ratio
      if (t >= 35 && t <= 300 && !seeds.some((b) => Math.abs(b - t) < 0.007)) seeds.push(t)
    }
  }
  const sectionsWithPulse = sections
    .map((s) => ({ curve: s.curve, peak: lagPeaks(s.curve)[0]?.value ?? 0 }))
    .filter((s) => s.peak >= 0.07)
  const average = new Float32Array(sections[0].curve.length)
  for (const s of sectionsWithPulse)
    for (let i = 0; i < average.length; i++) average[i] += s.curve[i] / sectionsWithPulse.length
  for (const p of frequencyPeaks(envelope).slice(0, 5)) seed(p.bpm)
  for (const g of local.slice(0, 4)) seed(frequency(g.best))
  for (const p of lagPeaks(average).slice(0, 5)) seed(p.bpm)
  const options: Option[] = []
  for (const source of sources) {
    for (const c of source.candidates.slice(0, 8)) {
      if (!c.grid) seed(frequency(c))
    }
  }
  for (const source of sources) {
    job.signal?.throwIfAborted()
    const { events, channel, mass, candidates } = source
    for (const c of candidates) {
      if (c.grid && supported(c, events.length))
        options.push({ candidate: { ...c, channel }, rank: c.score, confirmed: true })
    }
    for (const bpm of seeds) {
      const fit = measure(events, (60 * RATE) / bpm, RATE, mass, true)
      if (!fit || fit.matches < 4) continue
      const tempo = frequency(fit)
      if (tempo < 35 || tempo > 300 || Math.abs(tempo / bpm - 1) > 0.02) continue
      const direct = candidates.find(
        (c) => !c.grid && Math.abs(frequency(c) / tempo - 1) < 0.001 && supported(c, events.length),
      )
      const power = support(average, tempo)
      const votes = sectionsWithPulse.filter((s) => {
        const local = support(s.curve, tempo)
        return local >= 0.085 && local >= s.peak * 0.5
      }).length
      const agreement = votes / Math.max(1, sectionsWithPulse.length)
      const precision = Math.exp(-0.5 * (fit.rmsFrames / Math.min(0.04 * fit.beat, RATE * 0.02)) ** 2)
      const match = cap(fit.matches / 18) * precision
      const repeat = cap(power / 0.45)
      const evidence = 0.32 * repeat + 0.23 * agreement + 0.25 * match + 0.2 * fit.score
      // Preserve the conservative single-stream test for clean click tracks.
      // Dense mixes can instead qualify via independent periodic evidence.
      const verified =
        fit.matches >= 9 &&
        fit.score >= 0.24 &&
        power >= 0.13 &&
        agreement > 0.5 &&
        precision > 0.45 &&
        evidence >= 0.64
      const confirmed = !!direct || verified
      if (
        !confirmed &&
        !(
          fit.matches >= 6 &&
          fit.score >= 0.24 &&
          precision > 0.43 &&
          power >= 0.075 &&
          votes >= 1 &&
          evidence >= 0.39
        )
      )
        continue
      const score = confirmed
        ? Math.max(direct?.score ?? 0, verified ? evidence : 0)
        : Math.min(0.63, evidence)
      const exact = direct && direct.score >= 0.77 && direct.rmsFrames < 0.015 * fit.beat
      const weight = 0.48 * power + 0.24 * fit.score + 0.14 * match + 0.1 * agreement
      const rank = exact ? direct.score : weight
      const candidate = { ...fit, channel, sections: votes, score: cap(score), tentative: !confirmed }
      options.push({ candidate, rank, confirmed })
    }
  }
  // A half/double alternative must have its own matching attacks. Avoid a
  // hard tempo band that would force fast or slow click tracks into 4/4.
  for (const option of options) {
    const c = option.candidate
    if (c.grid) continue
    // If another channel has clear strong/weak accents at the same
    // cadence, let it break a tie with an evenly spaced high hat.
    if (options.some((o) => o.confirmed && close(o.candidate.bpm, c.bpm * 0.5))) {
      const alternating = options.some(
        (o) =>
          o.confirmed &&
          (o.candidate.alternation ?? 0) > 0.7 &&
          o.candidate.matches >= 0.55 * c.matches &&
          close(o.candidate.bpm, c.bpm),
      )
      if (alternating) option.rank *= 0.77
    }
    if (option.rank >= 0.77) continue
    if (
      options.some(
        (o) =>
          o.confirmed === option.confirmed &&
          (close(o.candidate.bpm, c.bpm * 2) || close(o.candidate.bpm, c.bpm * 0.5)),
      )
    )
      option.rank *= Math.max(0.68, 1 - 0.22 * Math.abs(Math.log2(c.bpm / 110)))
  }
  options.sort((a, b) => b.rank - a.rank)
  const main = options.find((o) => o.confirmed)?.candidate
  if (!main) return { ...none, suggestions: distinct(options, 3) }
  const tempos = [main]
  for (const level of [0.5, 2]) {
    const other = options.find((o) => !o.candidate.grid && close(o.candidate.bpm, main.bpm * level))
    if (other && !main.grid) tempos.push(other.candidate)
  }
  return { tempos, suggestions: [] }
}
