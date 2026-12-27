import { ChannelSpectrum, type DisplayFrame } from './channel-spectrum'

let plan: ChannelSpectrum | undefined
let size = 0
self.onmessage = (event: MessageEvent<DisplayFrame>) => {
  const data = event.data
  if (!plan || size !== data.left.length) {
    size = data.left.length
    plan = new ChannelSpectrum(size)
  }
  const frame = plan.measure(data)
  self.postMessage(frame, { transfer: [frame.db.buffer as ArrayBuffer] })
}
