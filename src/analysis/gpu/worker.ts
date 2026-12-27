import type { PCM } from '../../model'
import { stereoClip } from '../../channels'
import { spectrum } from '../spectrum'
import { SpectralDevice } from './device'
import { matchedCpu } from './packed'
import { reliableTile } from './plan'
import { eligible, waitForSetup } from './policy'
import type { Draw, Message, Preview, Reply } from './protocol'

const scope = self as unknown as DedicatedWorkerGlobalScope
let active: { id: number; controller: AbortController } | undefined
let media: { token: number; pcm: PCM } | undefined
let acceleration: SpectralDevice | undefined

async function visual(data: Draw, signal: AbortSignal): Promise<Preview> {
  if (data.pcm) media = { token: data.token, pcm: data.pcm }
  if (!media || media.token !== data.token) throw new Error('The source was replaced. Reopen the spectrum.')
  const region = { pcm: media.pcm, clip: data.clip }
  const { request, gpu, floor } = data
  const stereo = stereoClip(data.clip, media.pcm.stream?.channels ?? media.pcm.channels.length)
  const policyRequest =
    request.channel === 'power' && !stereo ? { ...request, channel: 'left' as const } : request
  if (!gpu && acceleration) {
    acceleration.dispose()
    acceleration = undefined
  }
  let backend = 'CPU'
  if (gpu && eligible(policyRequest, floor)) {
    acceleration ??= new SpectralDevice()
    const wait = waitForSetup(request, acceleration.warm)
    const entry = acceleration.get(request.fft)
    const plan = entry?.plan ?? (wait ? await entry?.pending : undefined)
    signal.throwIfAborted()
    if (plan) {
      const result = await reliableTile(region, request, plan, { signal })
      if (result.provider === 'gpu') return { tile: result.tile, backend: 'WebGPU' }
      acceleration.dispose()
      return { tile: result.tile, backend: 'CPU · GPU fallback' }
    }
    backend = acceleration.disabled ? 'CPU · no WebGPU' : 'CPU · first preview'
  } else if (gpu && floor < -90) backend = 'CPU · full precision'

  try {
    const tile = await matchedCpu(region, request, { signal })
    signal.throwIfAborted()
    return { tile, backend: acceleration?.disabled && gpu && floor >= -90 ? 'CPU · no WebGPU' : backend }
  } catch {
    signal.throwIfAborted()
    // Canonical worker uses shorter reads for unusual, heavily warped
    // multichannel media that may exceed the fast path's read budget.
    return { tile: await spectrum(region, request, { signal }), backend: 'CPU · reference' }
  }
}

function reply(data: Reply) {
  scope.postMessage(data, 'result' in data ? [data.result.tile.values.buffer as ArrayBuffer] : [])
}

scope.onmessage = async ({ data }: MessageEvent<Message>) => {
  const { id } = data
  if (data.version !== 1) {
    reply({ version: 1, id, error: 'Unexpected spectrum protocol.' })
    return
  }
  if (data.op === 'cancel') {
    if (active?.id === id) active.controller.abort()
    return
  }
  if (active) {
    reply({ version: 1, id, error: 'The spectrum worker is still rendering.' })
    return
  }
  const controller = new AbortController()
  active = { id, controller }
  try {
    const result = await visual(data, controller.signal)
    controller.signal.throwIfAborted()
    reply({ version: 1, id, result })
  } catch (error) {
    if (controller.signal.aborted) reply({ version: 1, id, canceled: true })
    else
      reply({
        version: 1,
        id,
        error: error instanceof Error ? error.message : 'Could not analyze this clip.',
      })
  } finally {
    active = undefined
  }
}
