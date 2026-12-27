import { initializeWamHost, WamNode, WebAudioModule } from '@webaudiomodules/sdk'
import processor from './engine-wam-processor.ts?worker&url'

class ProbeModule extends WebAudioModule<WamNode> {
  constructor(group: string, context: BaseAudioContext) {
    super(group, context)
    this._descriptor = {
      ...this._descriptor,
      identifier: 'mixelry.probe.trim',
      name: 'Trim probe',
      vendor: 'mixelry',
      version: '1.0.0',
      hasMidiInput: false,
      hasMidiOutput: false,
    }
  }
  async createAudioNode() {
    await WamNode.addModules(this.audioContext, this.moduleId)
    await this.audioContext.audioWorklet.addModule(processor)
    const node = new WamNode(this, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { useSab: false },
    })
    await node._initialize()
    return node
  }
}

export async function probe() {
  const context = new OfflineAudioContext(2, 4096, 48000)
  const [group] = await initializeWamHost(context, 'mixelry.fixture', 'local-fixture')
  const plugin = new ProbeModule(group, context)
  await plugin.initialize()
  const node = plugin.audioNode
  try {
    const metadata = await node.getParameterInfo('trim')
    await node.setState({ parameterValues: { trim: { id: 'trim', value: 0.5, normalized: false } } })
    const saved = await node.getState()
    if (saved?.parameterValues?.trim?.value !== 0.5 || metadata.trim.defaultValue !== 1)
      throw new Error('WAM state did not round-trip.')
    const data = context.createBuffer(2, 4096, 48000)
    data.getChannelData(0).fill(0.25)
    data.getChannelData(1).fill(-0.125)
    const source = context.createBufferSource()
    source.buffer = data
    source.connect(node)
    node.connect(context.destination)
    node.scheduleEvents({
      type: 'wam-automation',
      time: 1025 / 48000,
      data: { id: 'trim', value: 1.5, normalized: false },
    })
    // Acknowledged state read is an ordering barrier before offline playback.
    await node.getState()
    source.start()
    const result = await context.startRendering()
    const left = result.getChannelData(0),
      right = result.getChannelData(1)
    let changed = -1,
      settled = -1
    for (let i = 0; i < left.length; i++) {
      if (Math.abs(left[i] + 2 * right[i]) > 1e-7) throw new Error('WAM channel mismatch')
      if (left[i] !== 0.125 && changed < 0) changed = i
      if (left[i] === 0.375 && settled < 0) settled = i
    }
    if (changed < 1025 || changed > 1027 || settled < 1025 || settled > 1300 || left[4095] !== 0.375) {
      throw new Error(
        'WAM event timing or gain mismatch ' +
          JSON.stringify({ changed, settled, first: left[0], last: left[4095] }),
      )
    }
    return {
      module: plugin.moduleId,
      frameCount: left.length,
      changed,
      settled,
      initial: left[0],
      final: left[4095],
      isolated: crossOriginIsolated,
    }
  } finally {
    node.destroy()
  }
}
