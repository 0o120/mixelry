/** Keep audio parameters unchanged when a device or feeder reports a
 * discontinuity. Reduce the observer message rate until a clean interval
 * has elapsed. Values are counters, never inferred CPU percentages. */
export class PlaybackPressure {
  private device = 0
  private feeder = 0
  private capture = 0
  private until = 0
  update(now: number, device: number, feeder: number, capture: number) {
    if (device > this.device || feeder > this.feeder || capture > this.capture) this.until = now + 8000
    this.device = device
    this.feeder = feeder
    this.capture = capture
    return now < this.until ? 12 : 25
  }
}
