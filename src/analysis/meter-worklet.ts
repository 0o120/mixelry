declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, ctor: typeof MeterTap): void
/** A private sink with no output. It never delays rendering if the background
 * meter falls behind, and explicitly marks a skipped interval in that case. */
class MeterTap extends AudioWorkletProcessor {
  private portToWorker?: MessagePort
  private pool: Float32Array[][] = []
  private current?: Float32Array[]
  private offset = 0
  private lost = 0
  private ready = false
  private epoch = 0
  private active = false
  constructor() {
    super()
    this.port.onmessage = (e) => {
      const port = e.data as MessagePort
      this.portToWorker = port
      port.onmessage = (event) => {
        if (event.data?.op === 'boundary') {
          this.epoch = event.data.epoch
          this.active = event.data.active
          this.offset = 0
          this.lost = 0
          return
        }
        if (this.pool.length < 8) this.pool.push(event.data)
        this.ready = true
      }
    }
  }
  process(inputs: Float32Array[][]) {
    if (!this.active || !this.portToWorker || !this.ready) return true
    const left = inputs[0]?.[0],
      right = inputs[0]?.[1] ?? left
    if (!left?.length || !right?.length) return true
    for (let i = 0; i < left.length; i++) {
      this.current ??= this.pool.pop()
      if (!this.current) {
        this.lost += left.length - i
        break
      }
      this.current[0][this.offset] = left[i]
      this.current[1][this.offset] = right[i]
      if (++this.offset === this.current[0].length) {
        const [l, r] = this.current
        this.portToWorker.postMessage({ l, r, lost: this.lost, epoch: this.epoch }, [l.buffer, r.buffer])
        this.current = undefined
        this.offset = 0
        this.lost = 0
      }
    }
    return true
  }
}
registerProcessor('mixelry-level-collector', MeterTap)
export {}
