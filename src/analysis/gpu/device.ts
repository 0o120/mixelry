import { SpectralGpu } from './plan'

type Entry = { pending: Promise<SpectralGpu | undefined>; plan?: SpectralGpu }

/** Two recently used transform sizes at most. Invalidating a plan also
 * invalidates pending compilation. The CPU path never requires a device. */
export class SpectralDevice {
  private entries = new Map<number, Entry>()
  private device?: GPUDevice
  private connection?: Promise<GPUDevice | undefined>
  disabled = false
  get warm() {
    return !!this.device
  }

  private async connect() {
    if (!navigator.gpu) return
    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter || adapter.info?.isFallbackAdapter || this.disabled) return
    const memory = Math.min(32768, adapter.limits.maxComputeWorkgroupStorageSize)
    const device = await adapter.requestDevice({ requiredLimits: { maxComputeWorkgroupStorageSize: memory } })
    if (this.disabled) {
      device.destroy()
      return
    }
    this.device = device
    device.lost.then(() => {
      if (this.device === device) this.dispose()
    })
    device.onuncapturederror = (event) => {
      event.preventDefault()
      this.dispose()
    }
    return device
  }

  get(size: number): Entry | undefined {
    if (this.disabled) return
    const cached = this.entries.get(size)
    if (cached) {
      this.entries.delete(size)
      this.entries.set(size, cached)
      return cached
    }
    if (this.entries.size >= 2) {
      const first = this.entries.keys().next().value!
      this.entries.get(first)?.plan?.release()
      this.entries.delete(first)
    }
    const entry: Entry = { pending: Promise.resolve(undefined) }
    this.entries.set(size, entry)
    this.connection ??= this.connect()
    entry.pending = this.connection
      .then(async (device) => {
        if (!device) {
          this.dispose()
          return
        }
        if (this.disabled || this.entries.get(size) !== entry) return
        // 4096 points fit one dispatch on devices with 32 KiB of shared
        // storage. Larger transforms used smaller leaves more efficiently.
        const plan = await SpectralGpu.prepare(device, size, size === 4096 ? 32768 : 16384)
        if (this.disabled || this.entries.get(size) !== entry) {
          plan.release()
          return
        }
        entry.plan = plan
        return plan
      })
      .catch(() => {
        this.dispose()
        return undefined
      })
    return entry
  }

  dispose() {
    if (this.disabled) return
    this.disabled = true
    for (const entry of this.entries.values()) entry.plan?.release()
    this.entries.clear()
    const device = this.device
    this.device = undefined
    this.connection = undefined
    device?.destroy()
  }
}
