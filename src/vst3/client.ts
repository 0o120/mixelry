import type { Controls } from '../webclap/device'
import { maxPasses } from './kit'
import type { Reply, JobRequest, LabInfo, RenderResult } from './packets'

/** Terminating the dedicated worker tears down the guest and its RAM
 * filesystem together. Retain only plain settings and completed audio. */
export class Lab {
  private worker?: Worker
  private pending = false
  private reject?: (reason: unknown) => void
  private serial = 0
  get remaining() {
    return this.worker ? maxPasses - this.serial : 0
  }
  close() {
    const cancel = this.reject
    this.reject = undefined
    this.worker?.terminate()
    this.worker = undefined
    this.pending = false
    cancel?.(new DOMException('Windows test host stopped', 'AbortError'))
  }
  private run<T>(
    task: JobRequest | { op: 'open'; kit: Blob; device: Blob },
    signal: AbortSignal,
    notify: (label: string) => void,
  ) {
    return new Promise<T>((resolve, reject) => {
      signal.throwIfAborted()
      const w = this.worker
      if (!w || this.pending) throw Error('Start the lab and finish the current action.')
      this.pending = true
      const stop = () => this.close()
      const timed = window.setTimeout(
        () => failed(Error('The test host stopped responding. Restart the lab.')),
        task.op === 'open' ? 330000 : 135000,
      )
      const done = () => {
        signal.removeEventListener('abort', stop)
        clearTimeout(timed)
        w.onmessage = w.onerror = w.onmessageerror = null
        this.pending = false
        this.reject = undefined
      }
      const failed = (e: unknown) => {
        done()
        this.close()
        reject(e)
      }
      this.reject = failed
      signal.addEventListener('abort', stop, { once: true })
      w.onerror = (e) => {
        e.preventDefault()
        failed(Error('This browser could not run the emulated guest. Check memory and browser capabilities.'))
      }
      w.onmessageerror = () => failed(Error('The Windows test host returned invalid data.'))
      w.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (data.op === 'opening') return notify(data.step)
        if (data.op === 'error') return failed(Error(data.message))
        if (task.op === 'open' && data.op === 'ready') {
          done()
          resolve({ info: data.info, elapsed: data.elapsed } as T)
        } else if (task.op === 'render' && data.op === 'done' && data.result.serial === task.serial) {
          done()
          resolve(data.result as T)
        } else failed(Error('The Windows test host did not complete this request.'))
      }
      try {
        w.postMessage(task)
      } catch (e) {
        failed(e)
      }
    })
  }
  async start(kit: Blob, device: Blob, signal: AbortSignal, notify: (text: string) => void) {
    this.close()
    signal.throwIfAborted()
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry offline VST3 lab',
    })
    this.serial = 0
    return this.run<{ info: LabInfo; elapsed: number }>({ op: 'open', kit, device }, signal, notify)
  }
  render(audio: Float32Array[], values: Controls, ramp: Controls, signal: AbortSignal) {
    signal.throwIfAborted()
    if (this.pending || !this.remaining) throw Error('Restart the guest for another pass.')
    return this.run<RenderResult>(
      { op: 'render', audio, values, ramp, serial: ++this.serial },
      signal,
      () => {},
    )
  }
}
