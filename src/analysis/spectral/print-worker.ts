import { printRepair, type Printed } from './engine'
import type { Repair } from './dsp'
import type { PCM } from '../../model'

export type Request = { version: 1; pcm: PCM; settings: Repair; tags?: Record<string, string> }
export type Reply = { progress: number } | { error: string } | { value: Printed }

const scope = self as unknown as DedicatedWorkerGlobalScope
const send = (data: Reply) => scope.postMessage(data)
scope.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.version !== 1) throw new Error('Unknown spectral repair protocol.')
    let last = 0
    const output = await printRepair(
      data.pcm,
      data.settings,
      {
        progress: (fraction) => {
          if (fraction === 1 || performance.now() - last > 40) {
            send({ progress: fraction })
            last = performance.now()
          }
        },
      },
      data.tags,
    )
    send({ value: output })
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'The spectral repair could not finish.' })
  }
}
