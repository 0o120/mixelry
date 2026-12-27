import { Spectrum } from './fft'
export type DisplayFrame = { left: Float32Array; right: Float32Array; rate: number }
export type PowerFrame = { db: Float32Array; rate: number; hz: number; level: number }

/** Average channel power to keep opposite polarity stereo content visible.
 * The spectrum is Hann coherent-gain corrected for a centered sine. */
export class ChannelSpectrum {
  private readonly plan: Spectrum
  private readonly power: Float64Array
  constructor(n = 4096) {
    this.plan = new Spectrum(n)
    this.power = new Float64Array(n / 2 + 1)
  }
  measure({ left, right, rate }: DisplayFrame): PowerFrame {
    if (left.length !== this.plan.size || right.length !== left.length || !Number.isFinite(rate) || rate <= 0)
      throw Error('Invalid channel spectrum window.')
    this.power.fill(0)
    for (const plane of [left, right]) {
      this.plan.transform(plane, 0)
      this.plan.addPower(this.power, 0.5)
    }
    const db = Float32Array.from(this.power, (x) => 10 * Math.log10(Math.max(1e-18, x)))
    let index = 1
    for (let i = 2; i < db.length - 1; i++) if (db[i] > db[index]) index = i
    const leftDB = db[index - 1],
      rightDB = db[index + 1],
      y = db[index]
    const den = leftDB + rightDB - 2 * y
    const sub = den < -1e-4 ? Math.max(-0.5, Math.min(0.5, ((leftDB - rightDB) * 0.5) / den)) : 0
    const level = y - (leftDB - rightDB) * 0.25 * sub
    const hz = level < -150 ? 0 : ((index + sub) * rate) / left.length
    return { db, rate, hz, level }
  }
}
