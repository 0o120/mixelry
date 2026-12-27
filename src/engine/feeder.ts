import { readBlock } from '../media/stream'
import { DEFAULT_CACHE_BYTES, PagePlan, PageWindowTooWide, type PageKey } from './pages'
import type { FeederControl, FeederReport, Refill } from './protocol'

type Timeline = Extract<FeederControl, { op: 'plan' }>
type Position = Extract<Refill, { op: 'position' }>

let output: MessagePort
let timeline: Timeline | undefined
let plans: PagePlan[] = []
let scheduled: PagePlan | undefined
let audition: PagePlan | undefined
let request: Position | undefined
let busy = false
const sent = new Map<string, Set<number>>()
const spare: Float32Array[][] = []

function send(message: FeederReport, transfer: Transferable[] = []) {
  output.postMessage(message, transfer)
}

function targets(plan: Timeline, position: Position, ahead: number) {
  const { frame, scrubRate } = position
  if (audition && scrubRate !== undefined) {
    const delta = ahead * scrubRate
    const lo = Math.max(0, frame + Math.min(0, delta) - 512)
    const hi = frame + Math.max(0, delta) + 512
    return audition.required(lo, hi - lo)
  }
  const loop = plan.song.loopEnabled ? plan.song.loop : undefined
  const slots = plans[0].playback(frame, ahead + position.latency, loop)
  if (plans[1]) slots.push(...plans[1].playback(frame, ahead + position.referenceLatency, loop))
  return slots
}

function obsolete(job: Position) {
  return job.revision !== timeline?.revision || (request?.token && request.token !== job.token)
}

/** Give every active stream its first block before reading ahead. Each
 * transferred block remains in the worklet until explicitly recycled. */
async function refill(plan: Timeline, job: Position) {
  const low = Math.ceil(plan.song.rate * 0.15)
  const high = Math.ceil(plan.song.rate * 0.85)
  const streams = plan.sources
  for (const horizon of [low, high]) {
    let bytes = 0
    const seen = new Set<string>()
    async function offer(wanted: PageKey[]) {
      // The audio thread may be at its LRU limit. Refresh the held part
      // of the imminent window before the first new transfer can evict
      // a block that this pass would otherwise assume is still present.
      if (horizon === low && (job.token || job.cachePressure || plan.stretchPreview?.size)) {
        const pages = wanted.filter((key) => sent.get(key.id)?.has(key.index))
        if (pages.length) send({ op: 'retain', pages, revision: plan.revision, token: job.token })
      }
      for (const { id, index } of wanted) {
        const key = id + '/' + index
        if (seen.has(key)) continue
        seen.add(key)
        const stream = streams[id]?.stream
        if (!stream) throw new Error('A streamed source disappeared. Reopen or relink the project.')
        bytes += stream.channels * stream.blockSize * 4
        if (bytes > DEFAULT_CACHE_BYTES * 0.9) {
          if (horizon === low)
            throw new Error('Too many simultaneous streamed sources. Freeze tracks or reduce overlap.')
          return false
        }
        let resident = sent.get(id)
        if (!resident) {
          resident = new Set()
          sent.set(id, resident)
        }
        if (resident.has(index)) continue
        if (obsolete(job)) return false
        const recycled = spare.pop()
        const channels = await readBlock(stream, index, recycled)
        if (obsolete(job)) return false
        send(
          { op: 'block', page: { id, index, channels }, revision: plan.revision },
          channels.map((c) => c.buffer),
        )
        resident.add(index)
      }
      return !obsolete(job)
    }
    try {
      if (!(await offer(targets(plan, job, horizon)))) return
    } catch (cause) {
      if (horizon === high && cause instanceof PageWindowTooWide) return
      throw cause
    }
    if (scheduled && plan.launch && job.scrubRate === undefined) {
      try {
        const launch = plan.launch.song
        const frame = Math.max(job.frame, plan.launch.frame)
        const loop = launch.loopEnabled ? launch.loop : undefined
        if (!(await offer(scheduled.playback(frame, horizon + job.launchLatency, loop)))) return
      } catch (cause) {
        if (obsolete(job) || (horizon === high && cause instanceof PageWindowTooWide)) return
        // An unavailable pending scene must not stop a healthy live mix.
        scheduled = undefined
        send({
          op: 'error',
          revision: plan.revision,
          launch: true,
          message: cause instanceof Error ? cause.message : 'Could not stream the pending scene.',
        })
      }
    }
    if (horizon === low && job.token) send({ op: 'ready', token: job.token, revision: plan.revision })
  }
}

async function pump() {
  if (busy) return
  busy = true
  try {
    while (request && timeline && request.revision <= timeline.revision) {
      const job: Position = request
      request = undefined
      if (job.revision !== timeline.revision) continue
      try {
        await refill(timeline, job)
      } catch (cause) {
        send({
          op: 'error',
          message: cause instanceof Error ? cause.message : 'Could not stream an audio source.',
          revision: job.revision,
        })
      }
    }
  } finally {
    busy = false
  }
}

self.onmessage = (event: MessageEvent<FeederControl>) => {
  const message = event.data
  if (message.op === 'connect') {
    output = message.port
    output.onmessage = (event: MessageEvent<Refill>) => {
      const m = event.data
      if (m.op === 'recycle') {
        sent.get(m.page.id)?.delete(m.page.index)
        if (spare.length < 12) spare.push(m.page.channels)
      } else {
        request = m
        void pump()
      }
    }
  } else {
    timeline = message
    plans = [new PagePlan(message.song, message.sources, message.rate, message.stretchPreview)]
    scheduled = message.launch ? new PagePlan(message.launch.song, message.sources, message.rate) : undefined
    if (message.scrubClips) {
      const selection = new Set(message.scrubClips)
      const tracks = message.song.tracks.map((t) => ({
        ...t,
        muted: false,
        clips: t.clips.filter((c) => selection.has(c.id)),
      }))
      audition = new PagePlan({ ...message.song, tracks }, message.sources, message.rate)
    } else audition = undefined
    if (message.reference) plans.push(new PagePlan(message.reference, message.sources, message.rate))
    for (const id of sent.keys()) if (!message.sources[id]?.stream) sent.delete(id)
    void pump()
  }
}
