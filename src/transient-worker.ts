import { detectKit, type DetectionInput, type Reply } from './transient-detect'

function send(message: Reply) {
  self.postMessage(message)
}
self.onmessage = async ({ data }: MessageEvent<DetectionInput>) => {
  try {
    const hits = await detectKit(data, { progress: (fraction) => send({ fraction }) })
    send({ hits })
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'Could not analyze the microphone guide.' })
  }
}
