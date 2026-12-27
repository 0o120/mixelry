import { strict as a } from 'node:assert'
import { test } from 'node:test'
import { audioClip, mapSource, sliceClip } from '../src/domain'
import { RATE, type Asset, type AudioClip } from '../src/model'
import { TempoMap } from '../src/engine/time'
import {
  printedClip,
  resized,
  trimWindow,
  originalSlice,
  sourceWindow,
  stretchRoot,
} from '../src/stretch-edit'
import { finishHandle } from '../src/stretch-padding'
import { recordingWave, decodePcm } from '../src/media/pcm'
import { handlePlan, handleAudioLength } from '../src/stretch-handles'
import { checkStretchGeometry } from '../src/storage/stretch'
const map = new TempoMap([{ tick: 0, bpm: 120 }])
const asset = (rate: number, frames = rate * 4, id = 'original'): Asset => ({
  id,
  name: 'Pulse.wav',
  frames,
  rate,
  channels: 2,
  codec: 'WAV float',
  bits: 32,
  size: 56 + frames * 8,
})
const near = (a1: number, b: number) => a.ok(Math.abs(a1 - b) < 1e-6, a1 + ' is not close to ' + b)
test('both directions and both edges retain each preceding native sample, with fractional phase on every splice', () => {
  for (const rate of [8000, 22050, 44100, 48000, 88200, 96000, 192000]) {
    const input = asset(rate)
    for (const ratio of [1 / 16, 0.25, 0.5, 0.71, 1.12, 1.25, 1.77, 2, 4, 16]) {
      for (const reverse of [false, true]) {
        const base = { ...audioClip(input, RATE * 40), length: RATE * 2, offset: rate, reverse }
        const length = Math.round(ratio * base.length)
        let file = asset(rate, Math.round((length * rate) / RATE), '0')
        let c = printedClip(resized(base, base.start, length, map) as AudioClip, base, file.id)
        let index = 0
        for (const amount of [1, 2, 3, 13, 92, 431, 2400]) {
          for (const side of ['start', 'end'] as const) {
            const assets = { [file.id]: file, original: input }
            const dest = side === 'start' ? c.start - amount : c.start + c.length + amount
            const view = trimWindow(c, side, dest, map, assets)
            if (view.length === c.length) continue
            const plan = handlePlan(c, view, input, file)!
            a.ok(plan)
            a.equal(plan.reuse.start, 0)
            a.equal(plan.reuse.end, file.frames)
            a.ok(plan.phase >= 0 && plan.phase < 1)
            const shift = reverse ? view.start + view.length - c.start - c.length : c.start - view.start
            const nativeChange = plan.phase + (shift * rate) / RATE - c.offset
            const prefix = plan.additions.find((v) => v.side === 'before')?.frames ?? 0
            near(nativeChange, prefix)
            for (const part of plan.additions) {
              a.ok(part.endNative > part.startNative)
              a.ok(part.startNative >= 0 && part.endNative <= input.frames)
              a.ok(part.frames / (part.endNative - part.startNative) <= 16)
              a.ok(part.frames / (part.endNative - part.startNative) >= 1 / 16)
            }
            const original = originalSlice(c, view)
            checkStretchGeometry(original, input)
            file = asset(rate, plan.total, String(++index))
            c = printedClip(view, original, file.id, plan.phase)
            const restored = sourceWindow(c, { [file.id]: file, original: input })
            near(restored.offset, view.offset)
            near(mapSource(restored, rate, restored.length), mapSource(view, rate, view.length))
            near(restored.speed, view.speed)
            near(stretchRoot(c).offset, original.offset)
          }
        }
      }
    }
  }
})
test('later trims preserve the active clip mapping after a fractional native phase has been introduced', () => {
  const rate = 44100,
    root = asset(rate)
  const input = { ...audioClip(root, 48000), offset: 18127.25, length: 107331 }
  const view = resized(input, 48000, 103031, map) as AudioClip
  const file = asset(rate, Math.round(0.71875 + (view.length * rate) / RATE), 'print')
  const c = printedClip(view, input, file.id, 0.71875)
  const assets = { original: root, print: file }
  const interval = { start: 71000, end: 137901 }
  const a1 = sourceWindow(sliceClip(c, interval, map, assets) as AudioClip, assets)
  const b = sliceClip(view, interval, map, assets) as AudioClip
  near(a1.offset, b.offset)
  near(mapSource(a1, rate, a1.length), mapSource(b, rate, b.length))
})

test('extending a trimmed warp re-exposes anchors beyond both cropped edges and retains the full phase map', () => {
  const input = asset(48000)
  for (const reverse of [false, true]) {
    const root: AudioClip = {
      ...audioClip(input, 48000),
      length: 48000,
      offset: 9600,
      reverse,
      warp: [
        { frame: 0, source: 9600 },
        { frame: 8400, source: 12000 },
        { frame: 21100, source: 32000 },
        { frame: 37600, source: 39600 },
        { frame: 48000, source: 57600 },
      ],
    }
    const previous = resized(root, 48000, 72000, map) as AudioClip
    const render = asset(48000, 72000, 'hq')
    const files = { original: input, hq: render }
    const print = printedClip(previous, root, render.id)
    const cut = sliceClip(print, { start: 70000, end: 86000 }, map, files) as AudioClip
    for (const side of ['start', 'end'] as const) {
      const extended = trimWindow(cut, side, side === 'start' ? 43520 : 126110, map, files)
      a.equal(extended.start, side === 'start' ? 43520 : 70000)
      a.equal(extended.start + extended.length, side === 'end' ? 126110 : 86000)
      const low = reverse
        ? previous.start + previous.length - extended.start - extended.length
        : extended.start - previous.start
      for (let frame = 0; frame <= extended.length; frame++)
        near(mapSource(previous, 48000, low + frame), mapSource(extended, 48000, frame))
      a.equal(extended.warp![0].frame, 0)
      a.equal(extended.warp!.at(-1)!.frame, extended.length)
      checkStretchGeometry(originalSlice(cut, extended), input)
    }
  }
})

test('fractional rounding at 16× holds only the outermost sample, leaving the adjoining edge exact', async () => {
  const root = asset(48000)
  const original = { ...audioClip(root, 1000), offset: 1.4375, length: 100 }
  const view = resized(original, 1000, 1600, map) as AudioClip
  const render = asset(48000, 1600, 'print')
  const file = printedClip(view, original, render.id)
  const extended = trimWindow(file, 'start', 977, map, { print: render, original: root })
  const geometry = handlePlan(file, extended, root, render)!
  const change = geometry.additions[0]
  a.equal(change.frames, 23)
  a.equal(handleAudioLength(change), 16)
  a.equal(change.endNative - change.startNative, 1)
  const data = [
    Float32Array.from({ length: 16 }, (_, i) => i / 32),
    Float32Array.from({ length: 16 }, (_, i) => -i / 31),
  ]
  const source = recordingWave({ rate: 48000, channels: data })
  for (const side of ['before', 'after'] as const) {
    const padded = await finishHandle(source, { ...change, side })
    const { pcm } = await decodePcm(padded)
    for (let ch = 0; ch < 2; ch++) {
      const x = pcm.channels[ch]
      a.equal(x.length, 23)
      for (let i = 0; i < 23; i++)
        a.equal(x[i], data[ch][side === 'before' ? Math.max(0, i - 7) : Math.min(i, 15)])
    }
  }
  a.throws(() => handleAudioLength({ ...change, frames: 10000 }), /exceeds/)
  const cancel = new AbortController()
  cancel.abort()
  await a.rejects(finishHandle(source, change, { signal: cancel.signal }), { name: 'AbortError' })
})
