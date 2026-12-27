import { ModalSynth, type ModalType } from '../src/engine/modal'

const rate = 48000
const TAU = Math.PI * 2
const isolated = { stiffness: 0, body: 0, spread: 0, hardness: 0, damping: 0, harmonicity: 1 }

/** Separate deterministic oscillator probes. Fixing the harmonicity,
 * spread and damping gives a known integer-frequency rejection test. */
export function probeModal(type: ModalType) {
  const ring = 1.2
  function measure(velocity: number, start: number, brightness = 0.56) {
    const model = new ModalSynth(type, rate, 0, { ...isolated, ring, damping: 0.84, hardness: 0.6 })
    const count = 4800
    const x = new Float64Array(count)
    for (let i = 0; i < count; i++) {
      if (!(i % 128)) model.begin(69, velocity, 1, start + i / rate, start + i / rate)
      model.step(brightness)
      x[i] = (model.left + model.right) * 0.5
    }
    let base = 0,
      upper = 0
    for (let j = 1; j <= 10; j++) {
      let re = 0,
        im = 0
      for (let i = 0; i < count; i++) {
        const phase = (TAU * 440 * j * i) / rate
        re += Math.cos(phase) * x[i]
        im += Math.sin(phase) * x[i]
      }
      const power = re * re + im * im
      if (j === 1) base = power
      else upper += power
    }
    return { level: 10 * Math.log10(base), brightness: 10 * Math.log10(upper / base) }
  }
  const start = measure(1, 0.1)
  const depth = start.level - measure(1, 0.1 + ring).level
  const velocity = start.brightness - measure(0.25, 0.1).brightness
  const brightness = measure(1, 0.1, 1).brightness - measure(1, 0.1, 0).brightness
  const aliasDb = []
  for (const hz of [24000, 44100, 48000, 96000]) {
    const size = 8192,
      bin = 887,
      step = bin / size
    const model = new ModalSynth(type, hz, 0, { ...isolated, ring })
    const pitch = (step * hz) / 440
    const x = new Float64Array(size)
    let energy = 0,
      retained = 0
    for (let i = 0; i < size; i++) {
      if (!(i % 128)) model.begin(69, 1, pitch, (i * pitch) / hz, i / hz)
      model.step(0.56)
      x[i] = model.left * Math.exp((Math.log(1000) * i) / (hz * ring))
      energy += x[i] * x[i]
    }
    for (let j = 1; j * bin < size / 2; j++) {
      let re = 0,
        im = 0
      for (let i = 0; i < size; i++) {
        const phase = TAU * step * j * i
        re += Math.cos(phase) * x[i]
        im += Math.sin(phase) * x[i]
      }
      retained += (2 * (re * re + im * im)) / size
    }
    aliasDb.push(10 * Math.log10(Math.max(1e-15, 1 - retained / energy)))
  }
  return {
    type,
    decayDb: depth,
    velocityTiltDb: velocity,
    brightnessTiltDb: brightness,
    worstResidualDb: Math.max(...aliasDb),
  }
}

if (process.argv[1]?.endsWith('engine-modal.ts')) {
  for (const type of ['piano', 'acoustic', 'mallet'] as const) console.log(JSON.stringify(probeModal(type)))
}
