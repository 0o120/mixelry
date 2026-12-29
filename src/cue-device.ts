import type { Studio } from './studio'
import { clamp } from './domain'
import type { CueBus } from './engine/protocol'

type Sink = HTMLAudioElement & { sinkId: string; setSinkId: (deviceId: string) => Promise<void> }
type Devices = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> }

const usableId = (value: string) => value !== '' && value !== 'default' && value !== 'communications'
/** A browser-local monitor only. Never publish an output identifier into
 * a project, a preference or a diagnostic report. */
export class CueDevice {
  private element?: Sink
  private generation = 0
  private checkRevision = 0
  private selected = ''
  private group = ''
  private stream?: MediaStream
  private context?: AudioContext
  private guard?: ReturnType<typeof setInterval>
  private verifyTimer?: ReturnType<typeof setTimeout>
  pending = false
  trim = -12
  constructor(
    private u: Studio,
    readonly bus: CueBus = 'a',
  ) {
    window.addEventListener('pagehide', () => this.disconnect())
  }
  get supported() {
    return (
      !!globalThis.AudioContext &&
      typeof HTMLMediaElement !== 'undefined' &&
      typeof HTMLMediaElement.prototype.setSinkId === 'function' &&
      !!navigator.mediaDevices?.enumerateDevices
    )
  }
  get supportsChooser() {
    return typeof (navigator.mediaDevices as Devices | undefined)?.selectAudioOutput === 'function'
  }
  get active() {
    return !!this.element && !this.pending
  }
  get attached() {
    return this.pending || this.active
  }
  get device() {
    return this.selected
  }
  private isMain(id: string) {
    return (this.u.transport.context as (AudioContext & { sinkId?: string }) | null)?.sinkId === id
  }
  private occupied(id: string) {
    const other = this.bus === 'a' ? this.u.cueDeviceB : this.u.cueDevice
    return other?.attached && other.device === id
  }
  async outputs() {
    if (!this.supported) return []
    const outputs = (await navigator.mediaDevices.enumerateDevices()).filter((v) => v.kind === 'audiooutput')
    const main = outputs.find((v) => this.isMain(v.deviceId)) ?? outputs.find((v) => v.deviceId === 'default')
    return outputs.filter(
      (v) =>
        usableId(v.deviceId) &&
        !this.isMain(v.deviceId) &&
        !this.occupied(v.deviceId) &&
        (!main?.groupId || !v.groupId || main.groupId !== v.groupId),
    )
  }
  async choose() {
    const device = await (navigator.mediaDevices as Devices).selectAudioOutput?.()
    if (
      !device ||
      !usableId(device.deviceId) ||
      this.isMain(device.deviceId) ||
      this.occupied(device.deviceId)
    )
      throw Error('Choose an unused headphone output other than the main device.')
    return device
  }
  gain = (db: number) => {
    this.trim = clamp(db, -60, 0)
    if (this.element) this.element.volume = 10 ** (this.trim / 20)
    this.u.notify()
  }
  private lost = () => {
    if (!this.attached) return
    this.disconnect()
    this.u.warn(
      'Separate cue ' +
        (this.bus === 'b' ? 'B ' : '') +
        'output disconnected. Check the device before routing it again.',
    )
  }
  private valid() {
    const el = this.element
    return !!(
      el &&
      this.selected &&
      el.sinkId === this.selected &&
      !this.isMain(this.selected) &&
      !this.occupied(this.selected) &&
      this.stream?.active &&
      this.context === this.u.transport.context &&
      this.context?.state !== 'closed' &&
      !el.paused &&
      !el.error &&
      el.srcObject === this.stream
    )
  }
  private check = async () => {
    const token = ++this.checkRevision
    const el = this.element
    if (!el) return
    el.muted = true
    if (this.pending || !this.valid()) return this.lost()
    clearTimeout(this.verifyTimer)
    this.verifyTimer = setTimeout(() => {
      if (token === this.checkRevision) this.lost()
    }, 2000)
    try {
      const devices = await this.outputs()
      if (token !== this.checkRevision) return
      clearTimeout(this.verifyTimer)
      if (
        !devices.some((v) => v.deviceId === this.selected && (!this.group || v.groupId === this.group)) ||
        !this.valid()
      )
        this.lost()
      else if (this.active) el.muted = false
    } catch {
      if (token === this.checkRevision) this.lost()
    }
  }
  disconnect = () => {
    this.generation++
    this.checkRevision++
    clearInterval(this.guard)
    clearTimeout(this.verifyTimer)
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.check)
    this.context?.removeEventListener('sinkchange', this.check)
    this.context = undefined
    const el = this.element
    this.element = undefined
    if (el) {
      el.removeEventListener('error', this.lost)
      el.muted = true
      el.pause()
      el.srcObject = null
    }
    this.stream?.removeEventListener('inactive', this.lost)
    this.stream?.getTracks().forEach((t) => t.removeEventListener('ended', this.lost))
    this.stream = undefined
    this.u.transport.releaseCueStream(this.bus)
    this.pending = false
    this.selected = ''
    this.group = ''
    this.u.notify()
  }
  async connect(id: string) {
    const u = this.u
    if (!this.supported) throw Error('Separate cue output is unavailable here. Use Listen to cue.')
    if (!u.song[this.bus === 'a' ? 'cue' : 'cueB']) throw Error('Create a cue first.')
    if (!usableId(id) || this.isMain(id)) throw Error('Choose a separate output.')
    if (this.occupied(id)) throw Error('This output is already assigned to the other cue.')
    if (u.audition || u.capture.busy || u.midi.recording || u.scrub.active || u.playing)
      throw Error('Stop transport and preview before choosing a separate output.')
    if (this.attached) this.disconnect()
    const token = ++this.generation
    const el = (this.element = new Audio() as Sink)
    this.selected = id
    this.pending = true
    u.notify()
    try {
      el.muted = true
      el.volume = 10 ** (this.trim / 20)
      if (Math.abs(el.volume - 10 ** (this.trim / 20)) > 0.001)
        throw Error('This device cannot apply the cue safety trim.')
      await u.transport.resume()
      if (token !== this.generation) return
      const target = (await this.outputs()).find((v) => v.deviceId === id)
      if (token !== this.generation) return
      if (!target)
        throw Error('The output is unavailable or assigned to another mix. Refresh the device list.')
      this.group = target.groupId
      this.context = u.transport.context ?? undefined
      this.context?.addEventListener('sinkchange', this.check)
      navigator.mediaDevices.addEventListener?.('devicechange', this.check)
      if (u.transport.auditioningCue) await u.transport.auditionCue(false)
      if (token !== this.generation) return
      await el.setSinkId(id)
      if (token !== this.generation) return
      if (el.sinkId !== id || this.isMain(id))
        throw Error('Browser output selection did not match the requested cue.')
      const stream = await u.transport.cueStream(this.bus)
      if (token !== this.generation) {
        if (!this.attached) u.transport.releaseCueStream(this.bus)
        return
      }
      this.stream = stream
      el.srcObject = stream
      el.addEventListener('error', this.lost)
      stream.addEventListener('inactive', this.lost)
      stream.getTracks().forEach((t) => t.addEventListener('ended', this.lost))
      await el.play()
      if (token !== this.generation) return
      if (!this.valid() || u.playing || u.capture.busy || u.midi.recording || u.audition)
        throw Error('The selected output did not start. Stop playback and verify the destination.')
      el.muted = false
      this.pending = false
      this.guard = setInterval(() => {
        if (token === this.generation && !this.valid()) this.lost()
      }, 150)
      u.notify()
    } catch (error) {
      if (token !== this.generation) return
      this.disconnect()
      const kind = (error as Error)?.name
      if (kind === 'NotAllowedError')
        throw Error(
          'The browser denied speaker access. Use Listen to cue or authorize an available output.',
          { cause: error },
        )
      if (kind === 'NotFoundError')
        throw Error('The requested output is no longer present. Refresh the device list.', { cause: error })
      throw error
    }
  }
}
