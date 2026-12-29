import type { Browser } from '@playwright/test'

const processName = 'AudioWorkletProcessor::Process'
const scriptName = processName + ' (author script execution)'
type Timings = { wall: number[]; cpu: number[] }

/** Native Chromium profiler events measured in microseconds. No project,
 * audio, web request or raw trace content is retained by the harness. */
export async function startWorkletTrace(browser: Browser) {
  const api = await browser.newBrowserCDPSession()
  const groups = new Map<string, Timings>([
    [processName, { wall: [], cpu: [] }],
    [scriptName, { wall: [], cpu: [] }],
  ])
  api.on('Tracing.dataCollected', ({ value }) => {
    for (const event of value) {
      if (event.ph !== 'X') continue
      const group = groups.get(event.name)
      if (!group || typeof event.dur !== 'number' || !Number.isFinite(event.dur)) continue
      group.wall.push(event.dur / 1000)
      if (typeof event.tdur === 'number' && Number.isFinite(event.tdur)) group.cpu.push(event.tdur / 1000)
    }
  })
  await api.send('Tracing.start', {
    categories: '-*,disabled-by-default-audio-worklet',
    options: 'record-continuously',
    transferMode: 'ReportEvents',
  })
  return async (quantum: number, rate: number, seconds: number) => {
    const done = new Promise<void>((resolve, reject) => {
      api.once('Tracing.tracingComplete', (event) =>
        event.dataLossOccurred ? reject(new Error('Trace data loss')) : resolve(),
      )
    })
    await api.send('Tracing.end')
    await done
    await api.detach()
    const budget = (1000 * quantum) / rate
    function stats(values: number[]) {
      if (!values.length) return null
      const sorted = values.slice().sort((a, b) => a - b)
      const percentile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1]
      return {
        count: sorted.length,
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
        max: percentile(1),
        misses: sorted.filter((x) => x > budget).length,
        peakCallback: values.indexOf(sorted[sorted.length - 1]),
        firstOverBudget: values.findIndex((x) => x > budget),
        p99Percent: +((100 * percentile(0.99)) / budget).toFixed(2),
      }
    }
    const out: Record<string, unknown> = {}
    for (const [name, times] of groups) {
      if (times.wall.length < ((seconds * rate) / quantum) * 0.98)
        throw new Error('Incomplete trace for ' + name + ', captured ' + times.wall.length)
      out[name] = {
        wallMs: stats(times.wall),
        cpuMs: stats(times.cpu),
        wallAfterOneSecondMs: stats(times.wall.slice(Math.ceil(rate / quantum))),
      }
    }
    return { quantum, rate, budget, groups: out }
  }
}
