import type { AafRequest, AafReply } from './types'
import { inspectLocal } from './inspect'
import { scanLocal } from './scan'
const scope = self as unknown as DedicatedWorkerGlobalScope
const send = (response: AafReply) => scope.postMessage(response)
scope.onmessage = async ({ data }: MessageEvent<AafRequest>) => {
  try {
    let last = -Infinity
    const job = {
      progress: (progress: number) => {
        const now = performance.now()
        if (progress === 1 || now - last > 65) {
          last = now
          send({ progress })
        }
      },
    }
    const result =
      data.op === 'inspect' ? await inspectLocal(data.input, job) : await scanLocal(data.files, job)
    send({ result })
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'Cannot inspect this AAF or linked audio.' })
  }
}
