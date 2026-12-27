import type { Transport } from '../src/engine/live'
import probeURL from './probe-worklet.ts?worker&url'

/** Observation only. A trusted UI gesture starts the browser audio context.
 * No editor, project, transport or private user data is exposed to the test. */
export function attachProbe(transport: Transport) {
  const result: {
    ready: boolean
    first?: number
    midpoint?: boolean
    release?: number
    delay?: number
    sampleRate?: number
    quantum?: number
    samples?: number[]
    error?: string
  } = { ready: false }
  Object.assign(window, { __mixelryBusEvidence: result })
  const start = document.createElement('button')
  start.textContent = 'Prepare signal observer'
  start.style.cssText = 'position:fixed;bottom:5px;right:10px;background:#111;z-index:100;padding:6px'
  document.body.appendChild(start)
  start.onclick = async () => {
    try {
      await transport.resume()
      const ctx = transport.context!
      await ctx.audioWorklet.addModule(probeURL)
      const stretch = new URL(location.href).searchParams.get('probe') === 'stretch'
      const node = new AudioWorkletNode(ctx, 'mixelry-bus-probe', { processorOptions: { stretch } })
      const pointer = (e: PointerEvent) => {
        if ((e.ctrlKey || e.metaKey) && result.first !== undefined && result.release === undefined)
          result.release = Math.round(ctx.currentTime * ctx.sampleRate) - result.first
      }
      if (stretch) document.addEventListener('pointerup', pointer, true)
      transport.output!.connect(node)
      node.connect(ctx.destination)
      let click = 0
      document.addEventListener(
        'click',
        () => {
          click = performance.now()
        },
        { capture: true, once: true },
      )
      node.port.onmessage = (e) => {
        if ('first' in e.data) {
          result.first = e.data.first
          result.delay = performance.now() - click
        }
        if (e.data.midpoint) result.midpoint = true
        if (e.data.samples) {
          document.removeEventListener('pointerup', pointer, true)
          result.sampleRate = e.data.sampleRate
          result.quantum = e.data.quantum
          result.samples = Array.from(e.data.samples)
          node.disconnect()
        }
      }
      start.remove()
      result.ready = true
    } catch (e) {
      result.error = String(e)
    }
  }
}
