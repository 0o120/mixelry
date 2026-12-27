import { excitation } from './calibration'
declare class AudioWorkletProcessor {}
declare const sampleRate: number
declare function registerProcessor(name: string, ctor: typeof Loopback): void
class Loopback extends AudioWorkletProcessor {
  declare port: MessagePort
  private active = false
  private captured = new Float32Array(Math.ceil(sampleRate * 1.05))
  private pattern = excitation(sampleRate)
  private index = 0
  constructor() {
    super()
    this.port.onmessage = (e) => {
      this.active = e.data === true
    }
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (!this.active) return true
    const out = outputs[0]?.[0],
      input = inputs[0]?.[0]
    if (!out) return true
    const { start, pulse, spacing } = this.pattern
    for (let i = 0; i < out.length; i++) {
      const t = this.index
      this.captured[t] = input?.[i] ?? 0
      out[i] = pulse[t - start] ?? pulse[t - start - spacing] ?? 0
      if (++this.index === this.captured.length) {
        this.port.postMessage(this.captured, [this.captured.buffer])
        return false
      }
    }
    return true
  }
}
registerProcessor('mixelry-wired-test', Loopback)
