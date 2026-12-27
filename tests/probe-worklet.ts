// Test-only sink. Never connected to any input source other than the live mix.
// It records the first non-silent frame and outputs silence.
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare const currentFrame: number
declare const sampleRate: number
declare function registerProcessor(name: string, type: typeof Probe): void
class Probe extends AudioWorkletProcessor {
  sample = 0
  start = -1
  size: number
  samples: Float32Array
  constructor(options?: { processorOptions?: { stretch?: boolean } }) {
    super()
    this.size = options?.processorOptions?.stretch ? 336000 : 24000
    this.samples = new Float32Array(this.size * 2)
  }
  process(inputs: Float32Array[][]) {
    const [l, r] = inputs[0]
    if (!l?.length || !r?.length || this.sample >= this.size) return true
    for (let i = 0; i < l.length; i++) {
      if (this.start < 0) {
        if (!l[i] && !r[i]) continue
        this.start = currentFrame + i
        this.port.postMessage({ first: this.start })
      }
      this.samples[this.sample * 2] = l[i]
      this.samples[this.sample * 2 + 1] = r[i]
      this.sample++
      if (this.sample === 168000) this.port.postMessage({ midpoint: true })
      if (this.sample === this.size) {
        this.port.postMessage({ samples: this.samples, quantum: l.length, sampleRate }, [this.samples.buffer])
        return false
      }
    }
    return true
  }
}
registerProcessor('mixelry-bus-probe', Probe)
export {}
