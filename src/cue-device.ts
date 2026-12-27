import type { Studio } from './studio'
import { clamp } from './domain'

type Sink = HTMLAudioElement & { sinkId: string; setSinkId: (deviceId: string) => Promise<void> }
type Devices = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> }

const usableId = (value: string) => value !== '' && value !== 'default' && value !== 'communications'
/** A browser-local monitor only. Never publish an output identifier into
 * a project, a preference or a diagnostic report. */
export class CueDevice {
  private element?: Sink
  private generation = 0
  private selected = ''
  private stream?: MediaStream
  pending = false
  trim = -12
  constructor(private u: Studio) {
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
  async outputs() {
    if (!this.supported) return []
    return (await navigator.mediaDevices.enumerateDevices()).filter(
      (v) => v.kind === 'audiooutput' && usableId(v.deviceId) && !this.isMain(v.deviceId),
    )
  }
  async choose() {
    const device = await (navigator.mediaDevices as Devices).selectAudioOutput?.()
    if (!device || !usableId(device.deviceId) || this.isMain(device.deviceId))
      throw Error('Choose an output other than the main device.')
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
    this.u.warn('Separate cue output disconnected. Check the device before routing it again.')
  }
  private check = async () => {
    const token = this.generation
    const el = this.element
    if (el) el.muted = true
    try {
      const devices = await this.outputs()
      if (token !== this.generation) return
      if (!devices.some((v) => v.deviceId === this.selected) || el?.sinkId !== this.selected) this.lost()
      else if (el && this.active) el.muted = false
    } catch {
      if (token === this.generation) this.lost()
    }
  }
  disconnect = () => {
    this.generation++
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.check)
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
    this.u.transport.releaseCueStream()
    this.pending = false
    this.selected = ''
    this.u.notify()
  }
  async connect(id: string) {
    const u = this.u
    if (!this.supported) throw Error('Separate cue output is unavailable here. Use Listen to cue.')
    if (!u.song.cue) throw Error('Create a cue first.')
    if (!usableId(id) || this.isMain(id)) throw Error('Choose a separate output.')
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
      if (u.transport.auditioningCue) await u.transport.auditionCue(false)
      if (token !== this.generation) return
      await el.setSinkId(id)
      if (token !== this.generation) return
      if (el.sinkId !== id || this.isMain(id))
        throw Error('Browser output selection did not match the requested cue.')
      const stream = await u.transport.cueStream()
      if (token !== this.generation) {
        if (!this.attached) u.transport.releaseCueStream()
        return
      }
      this.stream = stream
      el.srcObject = stream
      el.addEventListener('error', this.lost)
      stream.addEventListener('inactive', this.lost)
      stream.getTracks().forEach((t) => t.addEventListener('ended', this.lost))
      navigator.mediaDevices.addEventListener('devicechange', this.check)
      await el.play()
      if (token !== this.generation) return
      if (!stream.active || el.paused || el.sinkId !== id) throw Error('The selected output did not start.')
      el.muted = false
      this.pending = false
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
