/** Repeated low-level broadband pulse. The two arrivals must agree before
 * suggesting a delay. No microphone samples are written to the session. */
export function excitation(rate: number) {
  const start = Math.round(rate * 0.1),
    spacing = Math.round(rate * 0.45)
  const pulse = new Float32Array(511)
  let seed = 987432
  for (let i = 0; i < pulse.length; i++) {
    seed = (1664525 * seed + 1013904223) >>> 0
    pulse[i] = (seed / 2147483648 - 1) * 0.02 * Math.min(1, i / 18, (pulse.length - i) / 18)
  }
  return { pulse, start, spacing }
}
export function estimateLoopback(input: Float32Array, rate: number) {
  if (!Number.isFinite(rate) || rate < 8000 || rate > 384000 || input.length < rate * 0.6)
    throw Error('Invalid loopback capture. Check the recording device.')
  for (let i = 0; i < input.length; i++) {
    if (!Number.isFinite(input[i])) throw Error('Invalid input during calibration. Reconnect the device.')
    if (Math.abs(input[i]) >= 0.99999)
      throw Error('Loopback input clipped. Lower the input level and try again.')
  }
  const { pulse, start, spacing } = excitation(rate)
  const energy = pulse.reduce((s, x) => s + x * x, 0)
  const reports = [start, start + spacing].map((spot) => {
    let best = 0,
      lag = 0,
      runner = 0
    const scores = new Float32Array(Math.floor(0.4 * rate))
    for (let delay = 0; delay < scores.length; delay++) {
      const at = spot + delay
      if (at + pulse.length > input.length) break
      let cross = 0,
        level = 0
      for (let i = 0; i < pulse.length; i++) {
        const x = input[at + i]
        cross += pulse[i] * x
        level += x * x
      }
      const r = level > 1e-8 ? cross / Math.sqrt(energy * level) : 0
      scores[delay] = r
      if (Math.abs(r) > Math.abs(best)) {
        best = r
        lag = delay
      }
    }
    for (let i = 0; i < scores.length; i++)
      if (Math.abs(i - lag) > 8) runner = Math.max(runner, Math.abs(scores[i]))
    return { lag, best, runner }
  })
  const [a, b] = reports
  if (
    Math.abs(a.lag - b.lag) > 3 ||
    a.best * b.best <= 0 ||
    reports.some((r) => Math.abs(r.best) < 0.45 || Math.abs(r.best) - r.runner < 0.12)
  )
    throw Error('No reliable repeated pulse. Check the cable and gain, or use a manual offset.')
  const lag = Math.round((a.lag + b.lag) / 2)
  return {
    deviceFrames: lag,
    offset: Math.round((lag * 48000) / rate),
    ms: (lag / rate) * 1000,
    inverted: a.best < 0,
    difference: Math.abs(a.lag - b.lag),
    correlation: Math.min(Math.abs(a.best), Math.abs(b.best)),
  }
}
