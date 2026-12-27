import { Spectrum } from '../fft'
import { stereoClip } from '../../channels'
import type { Region } from '../read'
import type { TileRequest, Tile } from '../spectrum'
import type { Job } from '../../model'
import { bandsFor, tilePlan } from './plan'
import { readPlanes } from './planes'

/** Yield to a worker task so a newer zoom or an AbortSignal can be observed
 * during an otherwise synchronous CPU transform of a long clip. */
function allowCancellation() {
  return new Promise<void>((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      channel.port2.close()
      resolve()
    }
    channel.port2.postMessage(0)
  })
}

/** This CPU path uses exactly the same source spans as WebGPU and
 * one complex FFT for two real planes. This exposes whether a speedup is
 * just improved source batching or channel packing. The canonical oracle
 * remains src/analysis/spectrum.ts, which transforms each plane separately. */
export async function matchedCpu(region: Region, request: TileRequest, job: Job = {}): Promise<Tile> {
  const { fft: n, channel, columns, rows } = request
  const { windows, stride } = tilePlan(request)
  const plan = new Spectrum(n, request.window)
  const { re, im, correction, window } = plan
  const temp = new Float64Array(n / 2 + 1)
  const values = new Float32Array(columns * rows)
  const bands = bandsFor(request)
  let yielded = performance.now()
  const count = region.pcm.stream?.channels ?? region.pcm.channels.length
  const both = channel !== 'left' && channel !== 'right' && stereoClip(region.clip, count)
  for (const batch of windows) {
    job.signal?.throwIfAborted()
    const { base, start, width, length, offsets } = batch
    const planes = await readPlanes(region, base, length, channel === 'right' ? 1 : 0, both)
    const left = planes.left,
      right = planes.right ?? left
    if (channel === 'mid' || channel === 'side') {
      const sign = channel === 'mid' ? 1 : -1
      for (let i = 0; i < length; i++) left[i] = 0.5 * (left[i] + sign * right[i])
    }
    for (let column = 0; column < width; column++) {
      if (job.signal && (column & 7) === 0 && performance.now() - yielded > 16) {
        await allowCancellation()
        yielded = performance.now()
      }
      job.signal?.throwIfAborted()
      const at = offsets[column]
      if (both && channel === 'power') {
        for (let i = 0; i < n; i++) {
          re[i] = left[at + i] * window[i]
          im[i] = right[at + i] * window[i]
        }
        plan.plan.run(re, im)
        for (let k = 0; k <= n / 2; k++) {
          const twin = (n - k) & (n - 1)
          const norm = (k === 0 || k === n / 2 ? 0.25 : 1) * correction * correction
          temp[k] = (re[k] ** 2 + im[k] ** 2 + re[twin] ** 2 + im[twin] ** 2) * norm
        }
      } else {
        temp.fill(0)
        plan.transform(left, at)
        plan.addPower(temp)
      }
      for (let row = 0; row < rows; row++) {
        let peak = 0
        for (let bin = bands[row * 2]; bin < bands[row * 2 + 1]; bin++) peak = Math.max(peak, temp[bin])
        values[columns * row + column + start] = 10 * Math.log10(Math.max(peak, 1e-20))
      }
    }
    job.progress?.((start + width) / columns)
  }
  job.signal?.throwIfAborted()
  return { ...request, stride, values }
}
