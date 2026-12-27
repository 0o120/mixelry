import type { WamSDKBaseModuleScope, WamProcessor } from '@webaudiomodules/sdk'

declare const registerProcessor: (id: string, Processor: typeof WamProcessor) => void
declare const webAudioModules: { getModuleScope(id: string): WamSDKBaseModuleScope }

const id = 'mixelry.probe.trim'
const scope = webAudioModules.getModuleScope(id)
const Processor = scope.WamProcessor!
const ParameterInfo = scope.WamParameterInfo!

/** Developer fixture authored specifically for the local host test. */
class WamTrim extends Processor {
  _generateWamParameterInfo() {
    return {
      trim: new ParameterInfo('trim', {
        label: 'Trim',
        minValue: 0,
        maxValue: 2,
        defaultValue: 1,
        type: 'float',
      }),
    }
  }
  _process(from: number, to: number, inputs: Float32Array[][], outputs: Float32Array[][]) {
    const gains = this._parameterInterpolators.trim.values
    for (let c = 0; c < outputs[0].length; c++) {
      const source = inputs[0][c],
        out = outputs[0][c]
      if (!source) continue
      for (let i = from; i < to; i++) out[i] = source[i] * gains[i]
    }
  }
}
registerProcessor(id, WamTrim)
