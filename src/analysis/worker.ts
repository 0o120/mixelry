import { align } from './align'
import { contour, rhythm } from './music'
import { repair, spectrum } from './spectrum'
import type { Request, Reply } from './jobs'

const post = (reply: Reply, transfer: Transferable[] = []) => self.postMessage(reply, { transfer })
self.onmessage = async (e: MessageEvent<Request>) => {
  const msg = e.data
  const job = { progress: (fraction: number) => post({ fraction }) }
  try {
    if (msg.op === 'spectrum') {
      const tile = await spectrum(msg.data.region, msg.data.request, job)
      post({ value: tile }, [tile.values.buffer])
    } else if (msg.op === 'repair') {
      const pcm = await repair(msg.data.pcm, msg.data.settings, job)
      post(
        { value: pcm },
        pcm.channels.map((c) => c.buffer),
      )
    } else if (msg.op === 'pitch') post({ value: await contour(msg.data.region, job, msg.data.options) })
    else if (msg.op === 'rhythm') post({ value: await rhythm(msg.data.region, job, msg.data.options) })
    else if (msg.op === 'align') post({ value: await align(msg.data.ref, msg.data.target, msg.data, job) })
  } catch (e) {
    post({ error: e instanceof Error ? e.message : String(e) })
  }
}
