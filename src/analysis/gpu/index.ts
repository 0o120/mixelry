import type { PCM } from '../../model'
import type { Region } from '../read'
import type { TileRequest } from '../spectrum'
import type { Draw, Message, Preview, Reply } from './protocol'

export type Options = { gpu: boolean; floor: number; signal: AbortSignal }
export type { Preview } from './protocol'

type Work = {
  id: number
  region: Region
  request: TileRequest
  options: Options
  resolve: (value: Preview) => void
  reject: (error: unknown) => void
  cancel: () => void
  settled: boolean
  fallback?: AbortController
}

let worker: Worker | undefined
let inFlight: Work | undefined
let pending: Work | undefined
let previous: PCM | undefined
let serial = 0,
  token = 0
let watchdog: ReturnType<typeof setTimeout> | undefined
const canceled = () => new DOMException('Spectrum request canceled.', 'AbortError')

function settle(work: Work, preview?: Preview, reason?: unknown) {
  if (work.settled) return
  work.settled = true
  work.options.signal.removeEventListener('abort', work.cancel)
  if (preview) work.resolve(preview)
  else work.reject(reason ?? canceled())
}

function done(work: Work) {
  if (inFlight !== work) return
  clearTimeout(watchdog)
  watchdog = undefined
  inFlight = undefined
  pump()
}

function shutdown() {
  clearTimeout(watchdog)
  watchdog = undefined
  worker?.terminate()
  worker = undefined
  previous = undefined
}

async function retry(work: Work) {
  if (work.settled) {
    done(work)
    return
  }
  const controller = new AbortController()
  work.fallback = controller
  try {
    const { analyze } = await import('../jobs')
    controller.signal.throwIfAborted()
    const result = await analyze(
      'spectrum',
      { region: work.region, request: work.request },
      { signal: controller.signal },
    )
    settle(work, { tile: result, backend: 'CPU · reference' })
  } catch (error) {
    settle(work, undefined, error)
  } finally {
    done(work)
  }
}

function start() {
  if (worker) return worker
  const owner = new Worker(new URL('./worker.ts', import.meta.url), {
    type: 'module',
    name: 'mixelry spectrogram',
  })
  owner.onmessage = ({ data }: MessageEvent<Reply>) => {
    const work = inFlight
    if (!work || owner !== worker || data.version !== 1 || data.id !== work.id) return
    if ('result' in data) settle(work, data.result)
    else if ('error' in data) settle(work, undefined, new Error(data.error))
    else settle(work)
    done(work)
  }
  function failed() {
    if (worker !== owner) return
    shutdown()
    if (inFlight) void retry(inFlight)
  }
  owner.onerror = (event) => {
    event.preventDefault()
    failed()
  }
  owner.onmessageerror = failed
  worker = owner
  return owner
}

function pump() {
  if (inFlight || !pending) return
  const work = (inFlight = pending)
  pending = undefined
  if (work.settled) {
    done(work)
    return
  }
  const { region, request, id, options } = work
  const source = region.pcm
  const changed = source !== previous
  if (changed) token++
  const message: Draw = {
    version: 1,
    op: 'tile',
    id,
    token,
    request,
    clip: region.clip,
    gpu: options.gpu,
    floor: options.floor,
    pcm: changed
      ? source.stream
        ? { rate: source.rate, stream: source.stream, channels: [] }
        : source
      : undefined,
  }
  try {
    // The editor can keep playing this original. Transfer only the result.
    start().postMessage(message)
    previous = source
  } catch {
    shutdown()
    void retry(work)
  }
}

function cancel(work: Work) {
  if (work.settled) return
  settle(work, undefined, work.options.signal.reason)
  if (work === pending) pending = undefined
  if (work !== inFlight) return
  if (work.fallback) work.fallback.abort()
  else if (worker) {
    const message: Message = { version: 1, op: 'cancel', id: work.id }
    worker.postMessage(message)
    // Give a warm worker a chance to retire its current dispatch. A stalled
    // driver or synchronous decoder cannot monopolize subsequent previews.
    watchdog = setTimeout(() => {
      if (inFlight === work) {
        shutdown()
        done(work)
      }
    }, 750)
  }
}

/** Latest visual request wins. At most one active and one pending tile
 * are retained. Launching the studio alone creates no worker or GPU device. */
export function tile(region: Region, request: TileRequest, options: Options): Promise<Preview> {
  return new Promise((resolve, reject) => {
    options.signal.throwIfAborted()
    if (pending) cancel(pending)
    if (inFlight) cancel(inFlight)
    const work: Work = {
      id: ++serial,
      region,
      request,
      options,
      resolve,
      reject,
      cancel: () => cancel(work),
      settled: false,
    }
    options.signal.addEventListener('abort', work.cancel, { once: true })
    pending = work
    pump()
  })
}

export function dispose() {
  if (pending) cancel(pending)
  if (inFlight) cancel(inFlight)
  pending = inFlight = undefined
  shutdown()
}
