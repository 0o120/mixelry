import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Eraser, RotateCcw, Settings2, Square, ZoomIn, ZoomOut } from 'lucide-react'
import { clamp } from '../domain'
import { nativeChannel, stereoClip } from '../channels'
import { RATE, type AudioClip, type Range } from '../model'
import { modes, type SpectralSettings, type TileRequest, type Repair } from '../analysis/spectrum'
import { tile as createTile, dispose, type Preview } from '../analysis/gpu'
import { message, preference, remember } from '../studio'
import { prepareRepair, region, repairAudio } from '../analysis/render'
import { Canvas } from '../analysis/spectral/Canvas'
import {
  initial,
  restored,
  sizes,
  channels,
  localSelection,
  type Options,
  type Band,
} from '../analysis/spectral/viewport'
import type { Edit, Pair } from '../analysis/spectral/recipe'
import { Btn, Num, type Props } from './common'
import '../analysis/spectral/spectral.css'

const cache = new Map<string, Preview>()
let cachedBytes = 0
function keep(key: string, tile: Preview) {
  const prior = cache.get(key)
  if (prior) {
    cachedBytes -= prior.tile.values.byteLength
    cache.delete(key)
  }
  cache.set(key, tile)
  cachedBytes += tile.tile.values.byteLength
  while (cachedBytes > 24 * 1024 * 1024) {
    const oldest = cache.keys().next().value!
    cachedBytes -= cache.get(oldest)!.tile.values.byteLength
    cache.delete(oldest)
  }
}

type PairMode = 'a' | 'b' | 'difference'
type Active = { key: string; preview: Preview }
const labels: Record<PairMode, string> = {
  a: 'Preview original audio',
  b: 'Preview repaired audio',
  difference: 'Listen to removed signal · Hear removed',
}

export function Spectrogram({ u, c }: Props & { c: AudioClip }) {
  const [options, setOptions] = useState(() => restored(preference('spectralEditor', {})))
  const { display: settings, floor, mode, strength, band, seconds } = options
  const [gpu, setGpu] = useState(preference('spectralGPU', false))
  const [advanced, setAdvanced] = useState(false)
  const [profile, setProfile] = useState<{ id: string; range: Range }>()
  const [active, setActive] = useState<Active>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showBand, setShowBand] = useState(false)
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const lastPrefs = useRef(options)
  const currentKey = useRef('')
  const prepared = useRef<{ key: string; pair: Pair; position: number } | undefined>(undefined)
  const pairActive = u.pairOwner === 'spectral'
  const playingElsewhere = !!u.audition && !pairActive
  const available = !!globalThis.AudioContext
  const from = clamp(u.origin - c.start, 0, c.length)
  const to = clamp(Math.ceil(u.origin - c.start + (u.width * RATE) / u.pps), 0, c.length)
  const time = localSelection({ start: c.start, end: c.start + c.length }, u.range)
  const asset = u.project.assets[c.assetId]
  const sourceIdentity = useMemo(
    () =>
      JSON.stringify([
        c.id,
        c.assetId,
        c.offset,
        c.speed,
        c.length,
        c.channel,
        c.channelRight,
        !!c.reverse,
        c.warp,
        !!c.picture,
      ]),
    [c],
  )
  const print = profile?.id === sourceIdentity ? profile.range : undefined
  const appliedChannel: Repair['channel'] = settings.channel === 'power' ? 'all' : settings.channel
  const stereo = stereoClip(c, asset.channels)
  const pairName = stereo
    ? 'Channels ' +
      (nativeChannel(c, 0, asset.channels) + 1) +
      ' + ' +
      (nativeChannel(c, 1, asset.channels) + 1)
    : 'Channel ' + (nativeChannel(c, 0, asset.channels) + 1)
  const edit: Edit = {
    mode,
    fft: settings.fft,
    strength,
    minHz: band.lo,
    maxHz: band.hi,
    removed: false,
    window: settings.window,
    transitionHz: options.transitionHz,
    edgeMs: options.edgeMs,
    sensitivity: options.sensitivity,
    protect: options.protect,
    profile: mode === 'denoise' ? print : undefined,
    channel: appliedChannel,
  }
  const pairKey = JSON.stringify([sourceIdentity, c.start, time, edit, seconds])
  currentKey.current = pairKey
  lastPrefs.current = options
  const resize = useCallback((w: number, h: number) => {
    const dpr = window.devicePixelRatio || 1
    const width = Math.min(1536, Math.max(32, Math.round(w * dpr)))
    const height = Math.min(640, Math.max(32, Math.round(h * dpr)))
    setDimensions((current) =>
      current.width === width && current.height === height ? current : { width, height },
    )
  }, [])
  const change = useCallback(
    (updates: Partial<Options>) => setOptions((value) => ({ ...value, ...updates })),
    [],
  )
  const changeDisplay = useCallback((display: SpectralSettings) => change({ display }), [change])
  const changeBand = useCallback(
    (band: Band) => {
      change({ band })
      setShowBand(true)
    },
    [change],
  )

  const request = useMemo<TileRequest>(
    () => ({ ...settings, from, to, columns: dimensions.width, rows: dimensions.height }),
    [settings, from, to, dimensions],
  )
  const precise = floor < -90
  const key = useMemo(
    () =>
      JSON.stringify([
        c.assetId,
        c.offset,
        c.length,
        c.speed,
        c.reverse,
        c.warp,
        c.channel,
        c.channelRight,
        request,
        gpu,
        precise,
      ]),
    [c, request, gpu, precise],
  )
  const preview = active?.key === key ? active.preview : undefined

  useEffect(() => {
    const timer = window.setTimeout(() => remember('spectralEditor', options), 70)
    return () => window.clearTimeout(timer)
  }, [options])
  useEffect(
    () => () => {
      currentKey.current = ''
      remember('spectralEditor', lastPrefs.current)
      dispose()
      cache.clear()
      cachedBytes = 0
    },
    [],
  )
  useEffect(
    () => () => {
      prepared.current = undefined
      u.endAudition('spectral')
    },
    [pairKey, u],
  )
  useEffect(() => {
    if (!request.columns || !request.rows || request.to <= request.from) {
      setActive(undefined)
      setBusy(false)
      return
    }
    const cached = cache.get(key)
    setError('')
    if (cached) {
      keep(key, cached)
      setActive({ key, preview: cached })
      setBusy(false)
      return
    }
    const controller = new AbortController()
    setBusy(true)
    const timer = window.setTimeout(
      async () => {
        try {
          const result = await createTile(region(u, c), request, { gpu, floor, signal: controller.signal })
          if (!controller.signal.aborted) {
            keep(key, result)
            setActive({ key, preview: result })
          }
        } catch (e) {
          if (!controller.signal.aborted) setError(message(e))
        } finally {
          if (!controller.signal.aborted) setBusy(false)
        }
      },
      u.playing ? 200 : 80,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [u, c, request, key, gpu, precise])

  function selection(start: number, end: number) {
    u.endAudition('spectral')
    u.range = { start: c.start + start, end: c.start + end }
    u.notify()
  }
  function clear() {
    u.endAudition('spectral')
    u.range = undefined
    setShowBand(false)
    u.notify()
  }
  function pin() {
    if (!u.range || time.end <= time.start) {
      u.warn('Select a noise-only interval first.')
      return
    }
    const frames = ((time.end - time.start) * asset.rate * c.speed) / RATE
    if (frames < settings.fft) {
      u.warn('Select at least ' + settings.fft + ' native samples of steady noise.')
      return
    }
    setProfile({ id: sourceIdentity, range: time })
    clear()
  }
  function valid() {
    if (c.warp || c.picture) {
      u.warn('Bounce the warped or picture-linked clip to audio before repair.')
      return false
    }
    if (time.end <= time.start) {
      u.warn('Move the selection inside this clip or clear it first.')
      return false
    }
    if (mode === 'denoise' && !print && !u.range) {
      u.warn('Select a noise-only interval first.')
      return false
    }
    if (!strength) {
      u.warn('Increase the repair strength before processing.')
      return false
    }
    if (mode !== 'click' && band.lo >= band.hi) {
      u.warn('Choose a non-empty frequency band.')
      return false
    }
    return true
  }
  function listen(choice: PairMode) {
    if (!available) {
      u.warn('Web Audio is unavailable. Print the removed signal to inspect it.')
      return
    }
    if (pairActive && u.auditionMode === choice) {
      u.endAudition('spectral')
      return
    }
    if (playingElsewhere) {
      u.warn('End the current comparison first.')
      return
    }
    if (!valid()) return
    const trial = (pair: Pair) =>
      u.auditionPair(pair.a, pair.b, choice, 0, pair.range, 'spectral', pair.additional)
    const cached = prepared.current
    if (cached?.key === pairKey && (pairActive || (!u.playing && cached.position === u.position))) {
      void u.run(() => trial(cached.pair))
      return
    }
    void u.work('Prepare spectral preview', async (job) => {
      if (u.playing && !pairActive) u.stop()
      await u.transport.resume()
      job.signal?.throwIfAborted()
      const pair = await prepareRepair(u, c, time, edit, seconds, job)
      if (currentKey.current !== pairKey || u.dock !== 'analysis') return
      prepared.current = { key: pairKey, pair, position: u.position }
      await trial(pair)
    })
  }
  function apply(removed: boolean) {
    if (!valid()) return
    void repairAudio(u, c, time, { ...edit, removed })
  }
  function fit() {
    u.fit({ start: c.start, end: c.start + c.length })
    changeDisplay({ ...settings, minHz: 20, maxHz: 20000 })
  }
  function zoomSelection() {
    if (!u.range || time.end <= time.start) return
    u.fit({ start: c.start + time.start, end: c.start + time.end })
    if (mode !== 'click') {
      const minHz = clamp(Math.floor(band.lo * 0.95), 1, 23999)
      changeDisplay({ ...settings, minHz, maxHz: clamp(Math.ceil(band.hi * 1.05), minHz + 1, 24000) })
    }
  }
  const chosen =
    mode === 'denoise' && !print ? 'Noise print → whole clip' : u.range ? 'Selection' : 'Whole clip'
  return (
    <div className="spectrum-tool spectral-editor">
      <div className="piano-tools">
        <select
          aria-label="FFT size"
          value={settings.fft}
          onChange={(e) => changeDisplay({ ...settings, fft: +e.target.value })}
        >
          {sizes.map((n) => (
            <option key={n} value={n}>
              FFT {n}
            </option>
          ))}
        </select>
        <select
          aria-label="Window"
          value={settings.window}
          onChange={(e) => changeDisplay({ ...settings, window: e.target.value as typeof settings.window })}
        >
          {modes.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <select
          aria-label="Display channels"
          title="The selected component is also used for repair. Power processes the audible channel mapping."
          value={settings.channel}
          onChange={(e) => changeDisplay({ ...settings, channel: e.target.value as typeof settings.channel })}
        >
          {channels.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <Btn
          title={settings.log ? 'Log · Logarithmic frequency' : 'Linear frequency'}
          active={settings.log}
          onClick={() => changeDisplay({ ...settings, log: !settings.log })}
        >
          {settings.log ? 'Log' : 'Linear'}
        </Btn>
        <label>
          Hz{' '}
          <Num
            label="Minimum frequency"
            value={settings.minHz}
            min={1}
            max={settings.maxHz - 1}
            onSet={(n) => changeDisplay({ ...settings, minHz: n })}
          />
          –
          <Num
            label="Maximum frequency"
            value={settings.maxHz}
            min={settings.minHz + 1}
            max={24000}
            onSet={(n) => changeDisplay({ ...settings, maxHz: n })}
          />
        </label>
        <label>
          Floor{' '}
          <Num label="Display floor" value={floor} min={-160} max={-20} onSet={(n) => change({ floor: n })} />{' '}
          dB
        </label>
        <Btn
          title="GPU preview · Use WebGPU for large displays"
          active={gpu}
          onClick={() => {
            remember('spectralGPU', !gpu)
            setGpu(!gpu)
          }}
        >
          GPU preview
        </Btn>
        <small role="status" aria-label="Spectrogram backend">
          {preview?.backend}
        </small>
        <i className="divider" />
        <Btn title="Zoom spectrum out" onClick={() => u.zoom(0.5)}>
          <ZoomOut />
        </Btn>
        <Btn title="Zoom spectrum in" onClick={() => u.zoom(2)}>
          <ZoomIn />
        </Btn>
        <Btn
          title="Zoom to spectral selection"
          disabled={!u.range || time.end <= time.start}
          onClick={zoomSelection}
        >
          Selection
        </Btn>
        <Btn title="Fit · Show whole clip" onClick={fit}>
          Fit
        </Btn>
        <span className="spacer" />
        <Btn title="Spectral options" active={advanced} onClick={() => setAdvanced(!advanced)}>
          <Settings2 />
          Options
        </Btn>
      </div>

      {advanced && (
        <div className="piano-tools extras">
          <label>
            From{' '}
            <Num
              className="spectral-frame"
              label="Spectral start frame"
              min={0}
              max={Math.max(0, time.end - 1)}
              value={time.start}
              onSet={(n) => selection(n, Math.max(n + 1, time.end))}
            />
          </label>
          <label>
            To{' '}
            <Num
              className="spectral-frame"
              label="Spectral end frame"
              min={Math.min(c.length, time.start + 1)}
              max={c.length}
              value={time.end}
              onSet={(n) => selection(Math.min(n - 1, time.start), n)}
            />
          </label>
          <small>Clip frames</small>
          {mode !== 'click' && (
            <>
              <label>
                Edge{' '}
                <Num
                  label="Selection edge milliseconds"
                  value={options.edgeMs}
                  min={0}
                  max={200}
                  step={0.1}
                  onSet={(edgeMs) => change({ edgeMs })}
                />{' '}
                ms
              </label>
              <label>
                Feather{' '}
                <Num
                  label="Frequency transition width"
                  value={options.transitionHz}
                  min={0}
                  max={24000}
                  onSet={(transitionHz) => change({ transitionHz })}
                />{' '}
                Hz
              </label>
            </>
          )}
          <label>
            Preview{' '}
            <select
              aria-label="Spectral preview duration"
              value={seconds}
              onChange={(e) => change({ seconds: +e.target.value })}
            >
              {[1, 3, 6, 12].map((n) => (
                <option key={n} value={n}>
                  {n} s
                </option>
              ))}
            </select>
          </label>
          <Btn
            title="Reset spectral settings"
            onClick={() => {
              setOptions(initial)
              setProfile(undefined)
              setShowBand(false)
              setGpu(false)
              remember('spectralGPU', false)
            }}
          >
            <RotateCcw />
            Reset
          </Btn>
        </div>
      )}

      <Canvas
        u={u}
        c={c}
        show={settings}
        preview={preview}
        floor={floor}
        from={from}
        to={to}
        band={band}
        time={time}
        profile={mode === 'denoise' ? print : undefined}
        clicks={mode === 'click'}
        showBand={showBand}
        resize={resize}
        changeBand={changeBand}
        changeDisplay={changeDisplay}
        clearSelection={clear}
        enter={() => listen('b')}
      />

      <div className="piano-tools spectral-tools">
        <select
          aria-label="Repair operation"
          value={mode}
          onChange={(e) => change({ mode: e.target.value as typeof mode })}
        >
          <option value="cut">Reduce band</option>
          <option value="keep">Keep band</option>
          <option value="denoise">Noise reduction</option>
          <option value="click">Repair isolated clicks</option>
        </select>
        {mode === 'click' ? (
          <label>
            Sensitivity{' '}
            <Num
              label="Click sensitivity"
              value={options.sensitivity * 100}
              min={0}
              max={100}
              onSet={(n) => change({ sensitivity: n / 100 })}
            />
            %
          </label>
        ) : (
          <>
            <label>
              Band{' '}
              <Num
                label="Band low frequency"
                value={band.lo}
                min={0}
                max={band.hi - 1}
                onSet={(n) => changeBand({ ...band, lo: n })}
              />
              –{' '}
              <Num
                label="Band high frequency"
                value={band.hi}
                min={band.lo + 1}
                max={24000}
                onSet={(n) => changeBand({ ...band, hi: n })}
              />{' '}
              Hz
            </label>
            <Btn title="All Hz · Use full audible bandwidth" onClick={() => changeBand({ lo: 0, hi: 24000 })}>
              All Hz
            </Btn>
          </>
        )}
        <label>
          Strength{' '}
          <Num
            label="Strength"
            value={strength * 100}
            min={0}
            max={100}
            onSet={(n) => change({ strength: n / 100 })}
          />
          %
        </label>
        <Btn title="Clear spectral selection" disabled={!u.range && !showBand} onClick={clear}>
          <Eraser />
          Clear
        </Btn>
        <span className="spacer" />
        {available && (
          <>
            <Btn title={labels.a} active={pairActive && u.auditionMode === 'a'} onClick={() => listen('a')}>
              Original
            </Btn>
            <Btn title={labels.b} active={pairActive && u.auditionMode === 'b'} onClick={() => listen('b')}>
              Preview
            </Btn>
            <Btn
              title={labels.difference}
              active={pairActive && u.auditionMode === 'difference'}
              onClick={() => listen('difference')}
            >
              Hear removed
            </Btn>
            {pairActive && (
              <Btn title="Stop repair preview" onClick={() => u.endAudition('spectral')}>
                <Square />
              </Btn>
            )}
          </>
        )}
        <i className="divider" />
        <Btn title="Print removed signal" onClick={() => apply(true)}>
          Print removed
        </Btn>
        <Btn title="Apply repair" className="primary" onClick={() => apply(false)}>
          Apply
        </Btn>
      </div>
      <div className="piano-tools spectral-summary">
        <small className="spectral-scope">
          {chosen} · {pairName}
          {c.reverse ? ' · Reversed' : ''}
          {appliedChannel !== 'all' ? ' · ' + appliedChannel : ''}
        </small>
        {mode === 'denoise' && (
          <>
            <Btn title="Pin noise range" onClick={pin}>
              {print ? 'Replace noise print' : 'Pin noise print'}
            </Btn>
            {print && (
              <>
                <small role="status">{Math.round(((print.end - print.start) * 1000) / RATE)} ms pinned</small>
                <Btn title="Forget noise print" onClick={() => setProfile(undefined)}>
                  Forget
                </Btn>
              </>
            )}
            <label>
              Protect transients{' '}
              <Num
                label="Transient protection"
                value={options.protect * 100}
                min={0}
                max={100}
                onSet={(n) => change({ protect: n / 100 })}
              />
              %
            </label>
          </>
        )}
        <small>
          {busy
            ? 'Analyzing…'
            : error ||
              (!available
                ? 'Live preview unavailable. Print the removed signal to a muted track.'
                : pairActive
                  ? 'Dry preview · −6 dB pad · Stop restores the mix'
                  : mode === 'denoise' && !print
                    ? 'Select steady noise. Pin it to process a separate range.'
                    : 'Drag selects a region · Shift time · Alt band · Ctrl-wheel zoom · Arrows inspect')}
        </small>
      </div>
    </div>
  )
}
