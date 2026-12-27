import { scanSelection, type Report, type ScanRequest } from './scan'
const send = (data: Report, transfer: Transferable[] = []) => self.postMessage(data, { transfer })
self.onmessage = async (event: MessageEvent<ScanRequest>) => {
  let last = -Infinity
  try {
    const result = await scanSelection(event.data, {
      progress(fraction) {
        const now = performance.now()
        if (fraction < 1 && now - last < 65) return
        last = now
        send({ progress: fraction })
      },
    })
    const buffers = result.media.flatMap((file) => file.pcm.channels.map((ch) => ch.buffer as ArrayBuffer))
    for (const entry of result.entries) buffers.push(entry.peaks.buffer as ArrayBuffer)
    send({ result }, [...new Set(buffers)])
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'Could not index the selected audio.' })
  }
}
