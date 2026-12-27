import source from 'signalsmith-stretch?raw'
import { correctPitch, type Request } from './tuning'

self.onmessage = async (event: MessageEvent<Request>) => {
  try {
    const result = await correctPitch(source, event.data, {
      progress: (fraction) => self.postMessage({ fraction }),
    })
    self.postMessage({ result }, { transfer: result.pcm.channels.map((c) => c.buffer) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
