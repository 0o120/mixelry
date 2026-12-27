import { ProgramMeter } from '../media/meter'
let meter: ProgramMeter | undefined
let skip = true
let interval = 0
let gaps = 0
let port: MessagePort
let epoch = 0
function boundary() {
  if (!skip) meter?.liveBoundary()
  port?.postMessage({ op: 'boundary', epoch: ++epoch, active: !skip })
}
self.onmessage = (e) => {
  if (e.data.op === 'attach') {
    const rate: number = e.data.rate
    meter = new ProgramMeter(rate, 2)
    port = e.data.port
    port.onmessage = (event) => {
      const { l, r, lost } = event.data
      if (!skip && meter && event.data.epoch === epoch) {
        if (lost > 0) meter.liveBoundary()
        meter.add(l, r, l.length)
        gaps += lost
        interval += l.length
        if (interval >= rate * 0.15) {
          postMessage({ stats: meter.snapshot(), gaps })
          interval = 0
        }
      }
      port.postMessage([l, r], [l.buffer, r.buffer])
    }
    for (let i = 0; i < 8; i++) {
      const l = new Float32Array(4096),
        r = new Float32Array(4096)
      port.postMessage([l, r], [l.buffer, r.buffer])
    }
    boundary()
  } else if (e.data.op === 'reset') {
    meter?.reset()
    boundary()
    gaps = interval = 0
    postMessage({ gaps })
  } else if (e.data.op === 'listen') {
    if (skip === !!e.data.active) {
      skip = !e.data.active
      boundary()
      if (skip && meter) postMessage({ stats: meter.snapshot(), gaps })
    }
  }
}
