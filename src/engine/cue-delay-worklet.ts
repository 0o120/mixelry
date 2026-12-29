// A reference and a digital return, both generated inside the same
// AudioContext. The output is intentionally left at digital silence.
declare const currentFrame: number
declare const sampleRate: number
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, ctor: typeof BridgeProbe): void

class BridgeProbe extends AudioWorkletProcessor {
  private next = -1
  private pulse = -1
  private received = -1
  private count = 0
  private data = new Int32Array(4)
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const expected = outputs[0]?.[0]?.length ?? 0
    if (this.count && this.next !== currentFrame) {
      this.port.postMessage({ error: 'The audio clock moved during the test. Run the measurement again.' })
      return false
    }
    this.next = currentFrame + expected
    const ref = inputs[0]?.[0],
      returned = inputs[1]?.[0]
    for (let i = 0; i < expected; i++) {
      const frame = currentFrame + i
      if (ref && ref[i] > 0.01 && (!i || ref[i - 1] <= 0.01) && frame - this.pulse > sampleRate * 0.2)
        this.pulse = frame
      if (!returned || returned[i] <= 0.01 || this.pulse < 0 || this.received === this.pulse) continue
      const lag = frame - this.pulse
      if (lag < 0 || lag >= sampleRate * 0.2) continue
      this.received = this.pulse
      this.data[this.count++] = lag
      if (this.count === this.data.length) {
        this.port.postMessage({ data: this.data })
        return false
      }
    }
    return true
  }
}
registerProcessor('mixelry-cue-delay', BridgeProbe)
export {}
