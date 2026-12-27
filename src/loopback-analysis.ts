import { estimateLoopback } from './calibration'
// Analyze the temporary capture off the UI and audio threads. The owning
// page terminates this worker on resolution, failure, cancellation or timeout.
self.onmessage = (e: MessageEvent<{ samples: Float32Array; rate: number }>) => {
  try {
    self.postMessage({ measurement: estimateLoopback(e.data.samples, e.data.rate) })
  } catch (error) {
    self.postMessage({ error: (error as Error).message })
  }
}
