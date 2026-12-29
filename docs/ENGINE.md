# mixelry audio engine

This describes the implementation in `src/engine/` and the engine test harness. The feature matrix tracks how much is exposed in the studio. Headless tests use generated impulses, tones, steps and deterministic noise. They do not verify a physical device.

## Time and rendering

- The model stores half-open arrangement intervals `[start, end)` in 48,000 Hz project frames and source offsets in native frames. Musical time uses 960 PPQ. `TempoMap` integrates reciprocal BPM across each step and linear-in-ticks ramp with `log1p`, inverts with `expm1` and rounds once at an event boundary. A ramp may set `endBpm` to finish at a different tempo from the next step. Otherwise the next node supplies its endpoint. `MeterMap` uses one-based bar and beat numbers. A signature change starts a new bar even when it truncates the preceding one.
- `Renderer(song, sources, outputRate)` compiles the routing graph and immutable source intervals for live and offline processing. Each output cursor is an anchor plus an integer count of output samples times the project-to-device ratio. Callback lengths may vary. The processing tile is bounded at 1,024 samples. State spans tiles. A direct same-rate slice preserves exact Float32 values, including headroom. Internal stereo buses accumulate in Float64.
- Mixed-rate or varispeed clips use a symmetric phase-interpolated Blackman–Harris sinc bank with 588 or 640 phase intervals, at least 192 taps and at most 768 taps. Downsampling reduces the cutoff with the conversion ratio. A warp follows the local slope and blends the cutoff over 48 output frames near faster segments. It shares a radial lookup across all anchors. A 15 kHz test through a 2× to 1× transition measured alias below −95 dB in the fast region and exact source samples after the transition in both directions. At very high ratios, the finite tap budget limits stopband rejection. No intentional normalization or clipping is performed by the renderer.
- `Deck` owns play/seek/stop, loops, musical count-in, opt-in click, stopped previews, version A/B and difference monitoring. The click and monitor signal enter after the export tap. A/B runs two renderers with a common source cache, switches over 6 ms and subtracts aligned outputs in difference mode. Loop wraps preserve effect tails and carry fractional native-frame overshoot. A seek resets insert memories and chases active MIDI voices. Selection exports perform pre-roll for prior effects and release sources at a predeclared end frame before flushing tails.
- `Transport` creates one user-activated context and loads `worklet.ts` through a Vite worklet URL. The default requested sample rate is 48 kHz. The browser may still resample at a physical endpoint. `sampleRate: 'device'` requests the browser default. Context, device and graph latency are distinct. `getOutputTimestamp()` only drives display interpolation. Timing authority stays in the audio callback. Device interruption and processor failures are surfaced to the host.

## Streaming, monitoring and capture

Each short resident PCM source crosses the worklet port once per version of the immutable source object. Long sources use native sample pages from a dedicated feeder worker connected to the worklet through a transferred MessageChannel. Blobs and file reads stay outside the worklet. A seek generation prevents an older readiness acknowledgement from starting a new request. The feeder requests 150 ms of coverage, acknowledges readiness and continues up to 850 ms. A 64 MiB LRU evicts old pages and offers buffers back for reuse. Larger-than-budget working sets trigger an explanatory error. Missing samples ramp down over 64 frames, increment explicit counters and recover with a ramp. Decimated waveform previews never enter the audio path.

Before inserting neighbors on a seek, a temporary stretch, or an update with the cache at least half full, the feeder identifies pages it already sent in the imminent 150 ms window. The worklet moves those entries to the front of its LRU using a control-port message. If an eviction crossed the request, a waiting seek retries once after the recycle packet. A running transport schedules an early refill. The cache limit stays at 64 MiB and read-ahead remains outside the audio callback.

For an offline streamed bounce, call `renderer.releaseSources(endFrame)` before the first output chunk. Call `renderer.reserve(renderer.frame, Math.ceil(n * renderer.step))` before each n-sample render. Both arguments are project frames. The returned `bytes` counts the complete working set, including all native channels, short final pages, filter support, warps and graph lookahead. The method touches resident pages first to keep them recent. Shrink n until the working set fits the cache. Feed only the returned missing `pages` using `renderer.feed(id, index, channels)`. Inspect `renderer.stats.missingFrames` before publishing a file.

The worklet collects unmodified input PCM before adding any monitor signal. Monitoring starts off. When enabled, it enters the output at −6 dB. Twelve recyclable 4,096-frame blocks bound the in-flight queue. Each carries the absolute native-frame offset and sequence index. Missing input or queue exhaustion increments the gap count. The next block retains its absolute position. The context and the selected input must supply more than 80 ms of continuous callbacks before arming. Input data may already have been processed by the browser or hardware. `finish()` sends a drain request, waits for the partial block and reports exact frame and gap counts.

When using `record(start, beats, { journalThreshold })`, commit each block to storage before calling `confirmWrite(offset + length)`. After confirmed frames cross the threshold, older RAM blocks are released. Unacknowledged final blocks remain in the return value for merging by offset during journal finalization. In that case `finish()` returns `streamed: true` and the host must use `finalizeTake` after draining all pending writes. A growing unconfirmed backlog requests an early stop. Without this option, the normal short-take API returns the assembled PCM arrays.

## Mixer and routing

`graph.ts` topologically orders outputs, pre/post sends, drum pads, submixes and sidechain edges and rejects cycles. Soloing a bus includes upstream contributors while suppressing unrelated direct outputs. A sidechain trigger may remain active without leaking into the soloed mix. A pad routed to another bus goes directly into that bus before its processing. The instrument track's own effects and fader apply to the remaining voices.

The chain is source, input alignment, trim and polarity, inserts, pre-fader sends, width/balance/pan/gain, post-fader sends, output. Mute suppresses all paths. Center stereo balance defaults to unity. Mono averages L and R before panning. Dual pan handles each source channel separately. The selectable laws are zero-dB balance, equal power, −4.5 dB intermediate and linear pan. Consecutive inserts with the same nonempty `parallel` key process a common input and average time-aligned branches.

`Rack` calculates processor latency in host samples. Each strip waits for its latest input, including sidechains at their actual insert position. Earlier source, send, bus, parallel and dry branches receive compensation delays. The renderer primes the graph and aligns selected taps to the master. The linked peak limiter offers zero to 20 ms of lookahead. Its ceiling is a sample-peak ceiling. It does not guarantee a true-peak maximum. Time effects such as echo and room reflections are musical tails.

The meter map uses track IDs for stereo post-fader peaks, `pre:<trackId>` for stereo pre-fader peaks, `input` for device peaks and `gr:<effectId>` for current dynamics gain reduction in dB. Zero gain reduction may omit the key. Worklet reports are throttled to about 25 Hz.

### Automation

- Track lanes are `gainDb`, `trimDb`, `pan`, `panRight` and `width`. Send gains use `send:<targetId>:db`. Wet mix and effect values use `fx:<effectId>:wet` and `fx:<effectId>:<parameter>`. Parameter ranges, units and static controls are in `effect-core.ts`. Static parameters reconfigure the processor at edit time.
- Points hold the first and last value outside the interval. Segment progress x uses `x^(1+3c)` for positive curve c, `1−(1−x)^(1−3c)` for negative c and linear interpolation for zero. The left point controls the outgoing segment. Optional sine, triangle, square and saw LFOs are evaluated from the exact tempo map. Depth is additive in the lane's units. Phase is cycles and period is ticks.
- Optional `phaseStart` and `phaseEnd` on the left point preserve the original curve domain after a trim. `segmentShape(x, point)` normalizes that subinterval to [0, 1]. Near either endpoint it uses `log1p` and `expm1` to preserve narrow intervals. The optimized gain evaluator defers to this formula on partial curves.
- `releaseSources(frame)` stops new audio and MIDI events at the selection boundary. Existing voices enter their release and effects continue through the tail. The optional pre-roll and tail choices are owned by the media renderer.

## Instruments and pitch

The original synthesis recipes in `instruments.ts` contain no songs or recordings. The voice bank covers a subtractive oscillator, phase modulation, harmonic wavetable, organ, electric keys, bass, plucked and sustained strings, reed and brass approximations, a synthesized drum kit and a multisample player. The sampler uses resident PCM and a compact polyphase anti-alias bank. Zones can restrict key and velocity, loop, round-robin, choke and route to other channels. A long streamed source needs a short printed slice for sampler use. `Instrument.layers` play in parallel.

MIDI ticks are clip-relative. Channels start at zero. Scheduled notes use the tempo map, deterministic probability, note release and pedal chase. Controller 64 is sustain, 7 volume, 10 pan, 11 expression, 1 modulation and 74 timbre. Pitch bend is −1 with signed values from −8192 to 8191. Channel pressure is −3. Poly pressure is 128 plus pitch. Bend phase integrates from the original note onset. Live voices use a separate audio sample counter while stopped. Focus-loss panic and port ownership belong to the studio.

## Pitch-preserving duration edits

### Immediate playback

Call `transport.update(resizedSong, sources, { stretchPreview: clipIds })` with a temporary arrangement and the IDs of the affected audio clips. The clip speed and warp describe the new timing. A separate worklet message field enables the temporary readers. Serialized song or clip properties cannot activate them. Call the ordinary `update(song, sources)` with the printed arrangement or the original arrangement after cancellation. The playhead, insert compensation, loops and routing stay in the same transport. Ordinary mixer moves retain the current reader.

`StretchReader` overlaps two native-speed grains per clip with a raised cosine. Source positions follow absolute timeline anchors at most 18 ms apart. The correlation search uses a ±11 ms radius, 32 joint stereo observations per candidate, bounded coarse and fine passes and a fractional peak estimate. On near-silent uniform stretches, a bounded scan of up to 4,097 native frames places isolated hits up to 2 ms long on the mapped sample. Downconversion uses a short normalized low-pass. Reverse, channel selection, gains, automation and fades remain active. The feeder reserves neighboring pages. If a new selection or completed print requires uncached media, the outgoing graph continues until the replacement has 4,096 project frames of coverage plus compensation and interpolation margins. The normal 6 ms fade transfers playback between graphs.

The temporary algorithm favors quick response. Pitch tracking is strongest on periodic signals. Unrelated low tones, noisy or transient material and extreme changes can produce beating, repeated or missing attacks, or coloration. A stereo pair shares one displacement. Independent preview clips do their own analysis. The high-quality grouped print coordinates phase across related files. A cold seek can give a different grain phase than continuous playback. Hardware buffering, media reads, compensation and graph load can extend response times.

Aligned clips compute the next grain center at staggered points during the current overlap. The selection order determines the calculation time only. Each reader keeps one prepared scalar and drops it on a discontinuity. If the needed pages are unavailable, the ordinary synchronous search runs at the boundary. The reader maps both stereo probe spans once per search and can consume two cached pages directly. Forward downconversion combines the two FIR loops, retaining the original coefficient order in each Float64 accumulator. Page views are released before the next callback. This optimization applies only to temporary playback and leaves the final print unchanged.

### Background print

All three print entry points in `src/engine/stretch.ts` share the same worker. It uses the pinned local Signalsmith Stretch 1.3.2 WebAssembly package for long material, authored warp intervals and pitch or formant changes. Uniform short extensions have a dedicated time-domain path. Project metadata cannot supply executable code. Native output length and pitch are independent. `warmStretch()` can begin loading and compiling the kernel during the pointer gesture without sending source samples. One idle worker with compiled code is retained for up to 20 seconds. Each task starts with fresh DSP state and seed. Failed and cancelled workers are terminated.

- `stretch(pcm, options, job)` accepts resident PCM and returns PCM. The input and output together can contain up to 256 MiB of Float32 samples.
- `stretchFile(pcm, startNative, endNative, options, job)` reads the half-open native interval from resident or streamed audio. It returns a seekable Float32 WAV Blob with the original channel order. Multichannel files use extensible WAV. Large files use RF64.
- `stretchTogether(takes, options, job)` accepts one to eight `{ pcm, startNative, endNative }` records with at most eight channels total. One multichannel calculation shares phase information across the takes. Separate WAV Blobs come back in take order. Source offsets may differ. The host groups takes with equal placement, playback direction, speed and relative warp shape. Mixed native rates or unequal source-frame counts require separate calculations and have no shared phase guarantee.

The pure checks `checkStretchShape(frames, rate, channels, options)` and `checkStretchGroup(takes, options)` in `stretch-plan.ts` validate metadata before loading a worker or kernel. The latter returns `{ rate, frames, channels }`. Supported rates span 8–192 kHz. Set `options.length` in native output frames and `semitones` within ±24. Interior anchors pair an output frame with a source position relative to the selected beginning. Each interval supports 1/16× to 16× playback speed. The optional pitch envelope uses absolute semitone shifts at output frames. Omitting the formant shift follows pitch. Zero requests compensation.

The spectral path compensates input and output latency, pads unavailable analysis data with zero, and flushes once per stage. Page boundaries never restart analysis. Draft mode uses an 80 ms non-split window because the split preset lost isolated late transients in fixed-range tests. Speeds above 2× use a cascade of up to four moderate compression stages. A stage pulls samples directly from its predecessor, with a 64 MiB Wasm growth limit per instance. Duration-only changes blend up to 1.5 ms at each boundary with the original native edges using a raised cosine. The first and last source samples are exact. Explicit pitch or formant changes do not promise the same endpoints. Very large ratios and sharp warps can soften, spread or displace transients, particularly within an analysis window of a boundary.

The file path reads one combined input page up to 1 MiB and splits an aggregate 1 MiB output buffer across the group. At most one output page awaits acknowledgement. The browser retains immutable Blob parts while the worker reuses the transferred buffers. The final WAV needs duration-proportional browser backing storage. Codec scratch space, source indexes, Wasm heaps and browser Blob handling are additional costs. Browser quota and maximum Blob size still apply. No temporary project file is published by the processor. Cancellation terminates the worker and discards the group. Project PCM buffers remain attached. Exact channel copies and polarity inverses share one transformed signal after checking the entire selected interval. This may add one read pass. Distinct channels usually rule out all such relations in the first page.

### Short handles

For a uniform duration-only edit with no interior anchors, `stretch-handle.ts` takes over when either side has at most 2,048 native frames. This avoids evaluating a short fragment in a mostly zero-padded analysis window. The 16× ratio guard bounds the other side at 32,768 frames, or 1 MiB of Float32 audio for eight channels. An extension supplies only the adjoining native audio. The processor never reads or changes the earlier print.

The algorithm preserves constant channels and silence, places isolated attacks using their common timing, and verifies a candidate repeating waveform over its complete overlap before using a fractional period. Other varying channels share native-speed grain placements chosen from their combined centered energy. Very short or underdetermined contours use interpolation. Per-channel correction aims to preserve the mean and AC energy while respecting the original minimum, maximum, endpoint samples and a bound on adjacent-sample changes. With at least 32 input and output frames, the two native samples at each end normally remain exact, which also preserves the local slope at a splice.

A zero-frame source is invalid. One source frame repeats. A one-frame destination can retain only the first source sample. Two destination frames contain exactly the two endpoints, even if both are silent. With three frames and zero endpoints, a nonzero interior value and a zero mean are incompatible. The processor favors the bounded excursion in that case. Fractions of a cycle cannot establish a dependable pitch. Sparse hits that no longer fit in the available interval may be truncated. A previous independent edit can already have changed the waveform on its side of the splice.

### Verification

Run the signal tests, direct callback benchmark and optional six-minute browser check from PowerShell. The browser test uses a temporary loopback port and an in-memory build under `/mixelry/`. Omit the environment variable for the shorter live, cancellation, slice and linked-take checks.

```powershell
npx tsx --test tests/engine-stretch*.test.ts
$env:MIXELRY_HANDLE_SWEEP = '1'
npx tsx --test tests/engine-stretch-handle.test.ts
Remove-Item Env:MIXELRY_HANDLE_SWEEP
npx tsx tests/engine-stretch-bench.ts
npx tsx tests/engine-stretch-bench.ts --streams
npx tsx tests/engine-stretch-bench.ts --verify
npx tsx tests/engine-stretch-bench.ts --browser chrome firefox msedge chromium
npx tsx tests/engine-stretch-bench.ts --control chrome firefox
npx tsx tests/engine-stretch-bench.ts --delayed chrome firefox
$env:MIXELRY_LONG_STRETCH = '1'
npx tsx tests/engine-stretch-browser.ts chrome firefox msedge chromium
Remove-Item Env:MIXELRY_LONG_STRETCH
```

The handle sweep used every source length from 2 to 2,048 at 48 kHz. It ran one compression and one expansion per length, rotating ratios from 1/16× to 16×, for 4,094 eight-channel transforms. All endpoints and original channel ranges held. For input and output lengths of at least 32 frames, both endpoint slopes matched exactly and the maximum absolute change in channel mean was 3.19 × 10⁻⁷. Non-silent output-to-input RMS ratios ranged from 0.514 to 1.002. The minimum occurred at 548 to 35 frames. At 0.5× to 2× duration the minimum was 0.853. The seeded noise channel stayed above 0.993. A separate check compared mono, stereo and five-channel components from resident and streamed sources with an ordinary eight-channel print. Their decoded samples were identical.

In the live check a silent worklet examines the first samples of actual playback. At three seconds into a generated fixture, a 2× duration update moves the source read back from the negative to the positive marker region, while a 997 Hz sine on the other channel checks pitch. The original arrangement is restored after capturing 9,600 samples. On the Windows test machine the following wall times include worklet message delivery and exclude physical output latency. The render span counts processed samples between the first playing marker and first changed marker. Worker times cover a 250 ms stereo input printed to 312.5 ms, with the reuse column showing the median of seven successive tasks.

| Browser            | Resident update | Uncached stream update | Render span, resident / stream | Cold print | Reused print |
| ------------------ | --------------: | ---------------------: | -----------------------------: | ---------: | -----------: |
| Chrome 150         |         11.2 ms |                 8.8 ms |                 10.7 / 10.7 ms |    31.7 ms |       9.8 ms |
| Firefox 162        |         12.0 ms |                21.0 ms |                 10.7 / 21.4 ms |    39.0 ms |      11.0 ms |
| Edge 159           |          3.3 ms |                10.2 ms |                 10.7 / 10.7 ms |    34.4 ms |       9.7 ms |
| Chromium shell 161 |          3.8 ms |                10.4 ms |                 10.7 / 18.7 ms |    29.8 ms |       9.6 ms |

Each run saw zero silent frames and an absolute pitch error under 0.0008 Hz. One earlier Chromium shell startup took 176.2 ms to deliver the first changed resident marker, with no silent frames. Five fresh-process repeats measured 3.5–11.3 ms. Neither a startup deadline nor a bound on physical device latency follows from these measurements.

#### Aligned preview stress

The direct Node benchmark uses independent stereo noise, aligned 0.75×-speed clips and a 48 kHz output. A loop keeps all 1,800 quanta active through the clip end. The first 151 callbacks warm the implementation, leaving 1,649 measured 128-frame callbacks per condition. The per-callback budget is 2.667 ms. The extra 36 seek measurements include reset plus the first active callback. The streamed variant preloads required native pages outside each timed interval. The verification mode compares resident and 1,024-frame streamed pages with reversed scheduling order, variable blocks, abrupt seeks, reverse playback, stereo polarity, impulses, warps and graph refreshes. The 643,488 resulting Float32 samples matched the pre-optimization byte digest on Node 24.15 x64.

The following p99 timings in milliseconds are individual Windows runs while other browser suites shared the host. They exclude decoding, device overhead and additional inserts. The two resident baselines use the same active loop and the original synchronous search.

| Stereo clips | 48 kHz before | 48 kHz resident | 48 kHz streamed | 96 kHz before | 96 kHz resident | 96 kHz streamed |
| -----------: | ------------: | --------------: | --------------: | ------------: | --------------: | --------------: |
|            1 |         0.187 |           0.099 |           0.105 |         0.139 |           0.067 |           0.074 |
|            4 |         0.739 |           0.188 |           0.190 |         0.404 |           0.206 |           0.326 |
|            8 |         1.037 |           0.378 |           0.353 |         1.023 |           0.357 |           0.519 |
|           16 |         1.702 |           0.765 |           0.577 |         1.675 |           0.689 |           0.871 |
|           24 |         3.389 |           0.751 |           1.291 |         4.221 |           1.130 |           1.366 |
|           32 |         3.635 |           0.876 |           1.246 |         5.585 |           1.734 |           2.244 |

At 32 clips the 48 kHz resident and streamed runs stayed within the budget. For 96 kHz sources, two resident and seven streamed callbacks exceeded it. Seek p95 at 32 clips measured 1.25 and 1.44 ms for 48 kHz resident and streamed audio, respectively, and 2.07 and 5.14 ms for 96 kHz. A busy host can still exceed the real-time budget, especially during a large instantaneous seek. These are wall-clock observations. No track limit or quality switch was introduced.

#### Full-cache playback and seeks

The browser cache check uses a loopback host without cross-origin isolation or SharedArrayBuffer, an ordinary production transport and a silent test sink. Sixteen stereo streams fill all 512 pages of the 64 MiB cache while stopped. A resident pilot timestamps the first sample independently of the page under test. Playback starts 2,048 frames before a seam from the oldest resident page to an absent page. The test compares 9,600 frames per channel, seeks eight times and then checks a running loop crossing. Context setup, cache fill and sink arming are excluded from the Play-to-first-report interval.

The two diagnostic modes build only into memory. Both delay secondary read-ahead by 70 ms after announcing 150 ms of coverage. The control additionally suppresses the cache refresh. In both Chrome 150 and Firefox 162, ordinary playback and live stretch each lost 2,048 samples on all 16 tracks in the control, giving 32,768 missing track-frames and 16 underruns. With the refresh active, the same four delayed cases returned exact stereo values with zero underruns and zero missing samples. The normal browser mode has no injected delay or suppressed message.

In the ordinary browser pass, Chrome 150, Firefox 162, Edge 159 and Chromium shell 161 passed all eight playback and preview checks. The observed Play-to-first-report times ranged from 13 to 39.1 ms, compared with 61–198 ms of setup and 535–780 ms of cache fill. The runs included 144–192 evictions apiece. Captured samples were exact, with zero missing frames, underruns, processor failures or active clock skips. Edge and Chromium shell each reported 2,048 skipped device frames during preview setup while stopped. This test bypasses physical device output.

The generated 48 kHz linked fixture distributed eight channels across mono, mono, stereo and quad files, mixing resident and streamed offsets. Chrome 150, Firefox 162, Edge 159 and Chromium 161 preserved a 13-sample microphone delay with 0.99445 normalized correlation and exact duplicate and inverse nulls. Cancellation followed by retry succeeded. Each browser printed and reopened a 138,240,056-byte six-minute stereo source selection at 1.25× duration as a 172,799,760-byte WAV containing 21,599,963 frames. The measured 997 Hz frequency error was 0.000064 Hz or less in three one-second windows. The near-edge impulse peaks were 0.5 frames late and 5.5 frames early. These are generated signal observations. No listening or device test was performed. Node tests compare indexed FLAC, AIFF and WAV reads with resident transforms and verify the RF64 size fields on an interrupted first-page write. A full multi-gigabyte file was not printed.

## Reproduction and current evidence

Run these commands from the project root after installing dependencies and matching Playwright browsers.

```powershell
npx tsx --test tests/engine*.test.ts
npx tsx scripts/engine-browser.ts chromium firefox
npx tsx scripts/engine-browser.ts chrome msedge
npx tsx scripts/engine-bench.ts
```

The browser harness builds the production engine and test-only sink in memory, serves ordinary static files on loopback and observes a muted headless bus. It tests both URL bases and a separate browser-default-rate case. It uses a generated MediaStreamDestination for stereo capture. The production UI and fake browser microphone are separate acceptance checks.

On the Windows test machine, Chromium 161.0.8219.4 and Firefox 162.0.1 passed at 48 kHz with a 128-frame quantum and isolation off. An 8,192-frame per-channel direct render, processed EQ plus automation and a 25,810-frame streamed seek were sample-exact against the offline renderer. At 44.1 kHz the largest observed error was 7.46 × 10⁻⁹ or less. Count-in capture preserved synthetic +0.125 and −0.125 stereo signals with zero lost frames. The 1.5× worker stretch placed an impulse one sample from its intended frame. The test sink reports the wall time to the first non-silent worklet message, excluding hardware latency. Playwright WebKit 27.2 on this Windows host did not expose AudioContext or AudioWorkletNode.

Signal tests cover 1,000 variable-block loop wraps, ramp integration, a nested 528-sample compensation null, sidechain solo, looped latency and automation, every registered processor's bypass and extreme parameters, waveform equivalence under a three-page budget, starvation recovery, identical stereo pitch transforms and tail preservation. Physical input, driver-level latency, OS scheduling and actual monitor feedback require separate hardware checks.

### Primary references

- [Worklet processing and variable block sizes](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process) and [worklet design patterns](https://developer.chrome.com/blog/audio-worklet-design-pattern)
- [Audio output timestamps](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/getOutputTimestamp)
- [Audio EQ Cookbook](https://webaudio.github.io/Audio-EQ-Cookbook/audio-eq-cookbook.html)
- [Signalsmith Stretch timing and flush](https://github.com/Signalsmith-Audio/signalsmith-stretch)
- [Web Audio Modules 2 architecture](https://www.webaudiomodules.com/docs/intro/)

## Additional engine work and sustained evidence

Versioned trusted extensions are declared in `src/engine/plugins.ts`. `EffectPlugin` provides stereo processing with stable parameter IDs, sample/block/static rates, wet mix, preparation, reset, state inheritance, explicit latency and tails. `InstrumentPlugin` receives host-scheduled polyphonic voice phase, increment, age and timbre. The bundled stereo tremolo and Vector phase synth use these interfaces. `serializePlugin` validates known numeric values. `restorePlugin` migrates recognized older versions and returns an unknown or newer state untouched with no processor. Their tests verify migration, future-state retention, presets, audible responses and the actual render path. The plugin host uses statically imported trusted code exclusively. WAM2 offers a broader Web Audio node ecosystem with URI-based loading. This implementation does not load WAM modules, arbitrary code from projects or remote processors.

User impulse responses use independent L/R partitioned FFT convolution or one mono IR on both channels. `maxSeconds` bounds the IR duration to 0.01–2 s. Without an external asset the cabinet impulse is generated locally. The uniform transform hop is 128 samples. A direct reference convolution over signed stereo taps at 0, 1, 127, 128, 129, 511, 512 and 692 matched within 3 × 10⁻⁸. Saturation, clipping distortion and amp models offer 1–4× processing. Linear-phase interpolation and decimation contribute 56 compensated samples at 48 kHz and above, or 96 below 48 kHz. At 4×, a 10 kHz input to the saturation effect generated at least 40 dB less energy at the aliased 18 kHz component than the unfiltered path. This is one measured tone and setting. The user-controlled low-latency override leaves saved and printed effects intact and can bypass convolution, lookahead and oversampling after displaying a list of affected controls.

### Sustained tracking

```powershell
$env:MIXELRY_ENGINE_RUN = 'tracking'
$env:MIXELRY_ENGINE_SECONDS = '600'
npx tsx scripts/engine-browser.ts chrome
Remove-Item Env:MIXELRY_ENGINE_RUN
Remove-Item Env:MIXELRY_ENGINE_SECONDS
```

2026-12-26 on Windows 10.0.19045, Ryzen 9 3900X, 34,279,997,440 bytes system RAM. The machine reports NVIDIA GTX 1080 and RTX 3080 adapters. The benchmark disabled GPU and WebGPU. Power policy was not captured. Headless Chrome 150.0.7871.187, /mixelry/, no isolation, muted virtual destination, default transfer queue, 48 kHz and 128-frame callbacks. This run used the integrated engine at 07:31 UTC, before optional shared-memory capture and later extensions. It used the real storage worker and a generated stereo MediaStreamDestination (+0.125 left, −0.125 right) with input monitoring enabled. Sixteen stereo loops, waveform pan/zoom, meters and 600 live timeline edits ran for 600.049 seconds of wall time and 600.056 audio-clock seconds.

- Captured, journaled and finalized WAV lengths were each 28,802,688 frames per channel. All 7,032 packets arrived in sequence. Input channel mismatches above 0.001, capture gaps, journal gaps, processor faults, interruptions, stream underruns and browser playbackStats underrun events were all zero.
- The storage queue reached one pending block. Minimum spare capture buffers were 10 of 12 at the meter cadence. Journal write latencies p50/p95/p99/max were 1.1/2.9/3.9/11.7 ms.
- On 35,992 frame intervals the signal harness measured p50/p95/p99/max of 16.6/18.1/18.4/20.2 ms. Time to the next animation frame after 600 edits measured 16.6/18.1/18.3/18.6 ms. These measurements cover the test canvas and frame callbacks. Production UI paint is measured separately.
- PlaybackStats exposed an average output latency of 43.214 ms. This virtual output estimate is independent of device round-trip calibration. Capture buffering and the callback interval also measure different quantities.

### Sustained mix

Set `MIXELRY_ENGINE_RUN` to `mix32` and `MIXELRY_ENGINE_SECONDS` to `300` for the same command. The 2026-12-26 07:42 UTC Chrome 150.0.7871.187 run used 32 looping stereo tracks, individual gains and pans, moving curved fader automation, 128 parametric EQ bands, eight stereo compressors, two shared delay returns and 300 live timeline edits. The virtual output and hardware were as above. It recorded 300.058 s wall, 300.056 s audio clock and 7,502 meter reports. Browser underrun events, processor faults, engine underruns and interruptions were all zero. The synthetic waveform harness logged 17,992 frame intervals, p50/p95/p99/max 16.6/18.1/18.4/19.4 ms. The next animation callback after an edit measured 16.6/18.1/18.3/18.5 ms. Browser output latency averaged 43.235 ms. OS device latency and hardware glitches remain unmeasured.

Clip volume automation uses `gainDb` points relative to the clip start. A clip LFO starts at the clip's first musical tick. Additional instrument lanes are `instrument:gainDb`, `instrument:cutoff` for Prism, and `instrument:brightness` or `instrument:vibrato` on compatible patches. Live gain, pan, width, polarity, trim and send changes that preserve topology use a small control message and a five-millisecond ramp. Existing effect state remains intact.

The internal bus recorder optionally takes `busId` instead of a microphone. It taps the selected post-fader stereo strip before the click and input monitor. Shorter paths are aligned to the master processing latency. A count-in and graph-edit regression compares exact samples through 336 frames of compensation. Automatic capture uses a lock-free 16-slot shared queue only in an isolated context with supported atomics and an identified channel count. Ordinary hosting continues to use the 12-block transfer pool.

### Stress loads and optimization

For repeatable stress use the same browser command, setting `MIXELRY_ENGINE_RUN` to `mix64` or `mix128` and `MIXELRY_ENGINE_SECONDS` to `120`. Both keep four parametric bands on every track, a compressor on every fourth track, two post-fader stereo delay returns, moving automation and a live edit every second. Isolated capture tests use `$env:MIXELRY_ISOLATED='1'` without a scenario, then `Remove-Item Env:MIXELRY_ISOLATED` before ordinary checks.

| Chrome headless run, UTC | Audio-clock duration | Output underruns | Frame p95 | Notes                                      |
| ------------------------ | -------------------: | ---------------: | --------: | ------------------------------------------ |
| 07:47, 64 tracks         |            120.059 s |                0 |   18.0 ms | 120 edits, 3,002 meter callbacks           |
| 07:49, 128 tracks        |            120.059 s |      7, 70.14 ms |   18.1 ms | First failure. No PCM page starvation      |
| 07:56, 128 tracks        |            120.059 s |      6, 60.12 ms |   18.1 ms | Lower DSP cost alone left startup glitches |
| 08:09, 128 tracks        |            120.059 s |                0 |   18.0 ms | 204.6 ms graph preparation. 120 live edits |

The high-density source is intentionally unnormalized and correlated. Its master peak at 128 tracks was 1.318 linear. Playback was muted and a listening session would need a lower master gain. The workload tests timing and continuity. Assess loudness separately on a gain-staged mix.

Short probes located the 128-track underruns in the first browser reporting interval. Large cold resident graphs (48 or more strips or 96 or more enabled track inserts) now suspend the context during construction, discard 48 warm-up tiles including gain and pan motion, reset DSP, then resume. Streaming graphs skip the pre-render. Existing running playback is never suspended by this preparation. A sample-accurate fader path avoids graph reconstruction. Long smooth gain segments use quintic Hermite pieces, with a direct path near sharp endpoints and on very short moves. The numerical tests compare this evaluator to the unoptimized gain formula. Live graph publication retains the latest unsent immutable edit and waits for an acknowledgement before sending another. Precise transport commands can flush ahead of a pending frame. A burst of 200 fader updates needed one control batch, zero graph rebuilds and produced exact final PCM in the browser regression.

Node v24.15.0 on the same machine, `npx tsx scripts/engine-bench.ts 32 128`, 12 simulated seconds after 400 warm-up blocks, 4,500 measured blocks at 128/48 kHz. These are CPU microbenchmarks independent of the device traces.

| Load                    |      p50 |      p95 |      p99 |      max | Misses above 2.667 ms |
| ----------------------- | -------: | -------: | -------: | -------: | --------------------: |
| 32 before optimization  | 0.474 ms | 0.629 ms | 0.686 ms | 0.913 ms |                     0 |
| 32 after optimization   | 0.288 ms | 0.433 ms | 0.515 ms | 0.835 ms |                     0 |
| 128 before optimization | 1.994 ms | 2.547 ms | 2.857 ms | 5.019 ms |                   137 |
| 128 after optimization  | 1.164 ms | 1.726 ms | 1.965 ms | 2.386 ms |                     0 |

`npx tsx scripts/engine-wasm.ts` compiles an independent four-band stereo EQ using a local Clang with wasm32 support and wasm-ld. The Windows compiler here was LLVM 21.1.1. The Visual Studio Clang lacked that target. This optional benchmark can use `$env:CLANG` to select another compatible executable. The source lives in the benchmark itself. Nothing compiled by this test is needed at runtime.

Across 4,194,304 stereo frames per pass, one warm-up and the median of five measured passes including transfers, JavaScript / scalar Wasm / SIMD Wasm needed 12.926 / 12.742 / 12.477 ns per frame in 128-sample blocks and 12.114 / 12.376 / 12.510 ns in 1,024-sample blocks. The two Wasm modules were 1,354 and 1,540 bytes with 128 KiB linear memory each. Startup for the first block size took 0.017 / 0.289 / 0.133 ms. Final PCM matched exactly. The small measured difference reversed at larger blocks, so the production EQ keeps the JS implementation.

## Live launch and punch API

- `play(frame, { continuous: true })` continues past arrangement end. `continuous(value)` changes that behavior during playback. `play(frame, { until: end })` auditions a bounded selection while ignoring the project loop.
- `schedule(song, sources, frame)` prepares one replacement graph ahead of time. Its promise resolves with the requested frame after activation. The old graph remains audible if data is late. A newer launch, explicit cancellation, edit, stop or seek supersedes a pending launch. The feeder reads ahead for current and future plans. Control state remains continuous at a zero-latency switch. A latency-bearing replacement primes its own source path to avoid playing stale events. Keep looping off for ordinary live sets, and choose a future boundary allowing for UI and output latency.
- `record(start, 0, { quantized: true })` arms a future take on an already-running non-looping timeline. `record(start, beats, { preRoll: frames })` starts playback up to that many project frames before capture, after the count-in. In both cases `finish(end)` schedules an exact recording end without stopping playback. Call `scheduleStop(end + postRoll)` after requesting the drain. The optional `busId` captures internal stereo. The guard extends while the audio clock progresses. An early finish can interrupt a queued drain.
- 48 kHz Chrome and Firefox proofs activated a polarity reversal on a streamed source at frame 24,317 inside a recorded interval [12,176, 32,149). All 19,973 samples per channel matched the independent expectation. A second take with a count-in, 7,533-frame pre-roll and 4,877-frame post-roll printed exactly 9,390 frames and stopped at 33,748. The browser-default 44.1 kHz tests passed with peak absolute error below 1.5 × 10⁻⁸.
- Custom click levels and accents are dBFS sample amplitudes. High and low tones use Hz. Subdivisions are 1 through 8 per meter beat. The optional symmetric loop monitoring seam is in project frames, defaults to zero, and never changes exported PCM. Split fades store progress at both new boundaries. Linear, smooth and equal-power curves retain the original value across overlapping fade splits.
- VCAs multiply each member's existing automated level. Their mute and fader leave pre-fader sends intact. Multiple memberships multiply. Rack macros add amounts in target parameter units from a normalized 0–1 knob. `macro:<id>` can itself be automated. A modulation source can be a channel-filtered CC, active note velocity or a post-fader peak follower. Follower edges contribute to cycle detection, solo dependencies and latency compensation. MIDI modulation can address the same track. Instrument source generation precedes post-fader followers, so use note or CC inputs for instrument lanes.
- The Cascade analog synth combines two oscillators, sub, resonant four-stage trapezoidal filtering with solved feedback, drive and two internal substeps. Cutoff, resonance, drive, vibrato and gain lanes are available. The tuner in `tuner.ts` uses a normalized difference detector and native-rate parabolic refinement. Tests verified 41.2–1,320 Hz sinusoids within one cent at 44.1, 48 and 96 kHz. It returns null for silence and uncertain windows. Polyphonic pitch analysis needs a different detector.

## WAM 2 development evaluation

Bundled modules use a local numeric `stateVersion`. New Vector phase and tremolo instances store version 1. Omitted versions mean current. When loading version 0, the render graph converts the old phase `tone` field to `color` and tremolo `depthPercent` to normalized `depth`, preserving host settings such as gain and envelope times. This happens on a temporary copy. A future effect version passes dry audio. A future instrument contributes no voices of its own, while independently supported children still play. Unknown project code is never loaded.

`npx tsx scripts/engine-wam.ts chrome firefox` builds a trusted local trim processor and the pinned SDK in memory. It never accepts a project file, descriptor URL, script or external module. On Chrome 150.0.7871.187 and Firefox 162.0.1, an ordinary non-isolated /mixelry/ server rendered 4,096 frames in a stereo OfflineAudioContext. Parameter state survived a write/read round trip. The scheduled change started on sample 1,025 and settled on sample 1,280, preserving the signed channel ratio. SDK 0.0.12 and API 2.0.0-alpha.6 are development-only. The SDK declares MIT and contains separately identified MPL-2.0 RingBuffer material. The test harness is excluded from the distributed app. This is an SDK integration experiment. It does not supply a third-party WAM loader, trust arbitrary plug-ins or guarantee graph/worker interchange.

### Live streaming scale

Use the browser harness with `MIXELRY_ENGINE_RUN=scale`. This uses a generated one-hour, 691,200,044-byte stereo PCM WAV exposed through an indexed source descriptor. It isolates worklet random reads from the separate full-file decoder benchmark. The 08:27 UTC Chrome 150 run used 3,600 one-second slices and 18,001 gain points. It checked all 737,280 stereo frames printed from 240 discontinuous internal tap positions against the channel-coded waveform and explicit gain equation. Maximum absolute sample error was 1.49 × 10⁻⁸. Seek plus 64 ms of captured audio had p95 70.7 ms, excluding file import. The live sample page store peaked at 67,108,864 bytes, evicted 829 pages including project teardown and reported zero bytes after replacement in both cycles. This excludes decoded peaks, feeder scratch space and the browser's own file cache.

For a native worklet trace, set `MIXELRY_ENGINE_TRACE=1` together with a tracking or mixer scenario and launch Chromium or Chrome. The developer harness requests only the audio-worklet trace category, retains timing numbers and reports both the enclosing processor call and the author script. A callback exceeding one nominal quantum consumes its processing budget. A device underrun is a separate measurement. OS buffering can absorb brief delays, and tracing itself has overhead. Remove the trace environment variable after the run.

### Native worklet trace

On 2026-12-26 at 08:31 UTC, Chrome 150.0.7871.187 on the same Windows machine completed the five-minute 32-track scenario with the Chromium audio-worklet trace enabled. This is an instrumented headless run on /mixelry/ with GPU and isolation off. Preparation took 123.8 ms. The run lasted 300.064 audio-clock seconds, observed 112,524 callbacks and applied 300 mixer batches with one initial graph. Browser playbackStats reported zero underruns and an average latency estimate of 43.006 ms. Engine source-starvation and non-finite fault counts were zero. At 48 kHz the measured 128-frame quantum had a 2.667 ms budget.

| Trace measurement, ms             |   p50 |   p95 |   p99 |   max | Over budget |
| --------------------------------- | ----: | ----: | ----: | ----: | ----------: |
| Processor elapsed, including host | 0.298 | 0.451 | 0.561 | 1.146 |           0 |
| Processor thread CPU              | 0.293 | 0.440 | 0.546 | 1.142 |           0 |
| Author script elapsed             | 0.293 | 0.441 | 0.547 | 1.142 |           0 |
| Author script thread CPU          | 0.291 | 0.434 | 0.537 | 1.141 |           0 |

The enclosing call's p99 was 21.04% of the observed callback duration. The harness's 17,991 display intervals had a p95 of 18.0 ms. Time to the next animation callback after an edit had a p95 of 18.1 ms. This trace measures callback processing. Audio-thread message handling, the operating system's scheduling and a physical interface's driver are separate.

```powershell
$env:MIXELRY_ENGINE_RUN = 'mix32'
$env:MIXELRY_ENGINE_SECONDS = '300'
$env:MIXELRY_ENGINE_TRACE = '1'
npx tsx scripts/engine-browser.ts chrome
Remove-Item Env:MIXELRY_ENGINE_RUN
Remove-Item Env:MIXELRY_ENGINE_SECONDS
Remove-Item Env:MIXELRY_ENGINE_TRACE
```

## Sample conversion audit

The local FIR kernel is authored for mixelry. No preinstalled compiler or separate Wasm asset is needed by the app. `scripts/engine-fir.ts` contains the C source. On a development machine with LLVM 21.1.1 and wasm-ld, `npx tsx scripts/engine-fir.ts --emit` regenerates the scalar and SIMD byte arrays in `src/engine/fir-built.ts`. Running the command without `--emit` benchmarks without changing files.

The 192–768 tap bank uses one of two grids. A 588-phase grid covers 147-way rational positions. A 640-phase grid covers 160- and 320-way positions. Both extreme taps are zero at an integer phase so the first phase and the shifted last phase are equivalent. The ordinary 44.1, 48, 88.2 and 96 kHz conversions avoid an extra interpolation between neighboring kernels. Fractional slips, nonuniform warp positions and uncommon rates have a direct reference path. An integral source-rate output keeps the original samples even when the project rate differs. Monitoring, offline worker rendering and exports share these rules.

At one host rate the graph selects up to twelve full coefficient banks, shared between clips. Two interpolation grids, up to six native downconversions and four common speed ratios fit the budget. Other speeds and variable warps read the continuous radial kernel. This prevents repeated worklet compilation when many clips use unrelated speeds. Preparing one bank now uses mirrored rows and trigonometric recurrences. Initial Node measurements on the same Windows machine fell from about 12–43 ms per full table to 2–5 ms, depending on tap count and warm-up. The control thread copies and transfers tables before graph preparation.

The engine loads the first-party Wasm code outside the rendering callback. The selected module is validated locally, its fixed scratch space and coefficient memory are prepared per bank and the first call is warmed. No memory growth or memory view creation occurs inside a block. Reversals, page straddles, irregular warps, very small buffers and unsupported Wasm revert to direct JS. Runtime counters `resampleSimdFrames`, `resampleWasmFrames` and `resampleJsFrames` track actual conversions across all clips, so these counters can exceed project duration. The two generated kernels contain 461 and 905 bytes. Use the optional --check flag with the matching compiler to compare generated and checked-in byte arrays. They do not load user code.

| 44.1 → 48 kHz stereo FIR, 262,144 frames per pass | JS reference | Scalar Wasm |    SIMD Wasm |
| ------------------------------------------------- | -----------: | ----------: | -----------: |
| ns/frame at block 128                             |       293.96 |      177.34 |       103.10 |
| ns/frame at block 1,024                           |       305.49 |      178.98 |       100.26 |
| First 128-frame bank setup                        |            — |    0.477 ms |     0.320 ms |
| Maximum Float64 error versus direct accumulation  |            0 |           0 | 2.50 × 10⁻¹⁶ |

The five-pass medians include input/output copies. On the same Node runtime, `npx tsx scripts/engine-conversion.ts` measured 32 simultaneous stereo conversions at 128 samples across 1,500 calls. The unaccelerated 192-tap renderer gave p99 2.5984 ms and eight overruns. The integrated SIMD path gave p99 0.7429 ms and none. Do not infer a whole-application speedup from the kernel-only run.

The older 128-tap design attenuated a 20 kHz sine by 0.0886 dB at 44.1 → 48 kHz. The new bank's worst deviation at 100 Hz, 1, 9, 17, 18, 19 and 20 kHz across 44.1 → 48, 48 → 44.1, 96 → 44.1, 96 → 48 and 88.2 → 48 kHz was below 0.000023 dB. Maximum sinusoidal residual in that measurement was below −111.6 dB. The worst downconversion alias measured at 100, 500 and 1,500 Hz above the target Nyquist limit was below −115 dB. The measurement excludes zero-padded boundaries. It does not characterize all rates, varispeed extremes or every possible frequency.

For the independent live signal check, select `MIXELRY_ENGINE_RUN=conversion`. Repeat with `MIXELRY_ENGINE_WASM=off` to block Wasm using a restrictive test CSP. Both Chrome 150 and Firefox 162 printed generated 44.1, 88.2 and 96 kHz sources into a 48 kHz worklet after −3.5 dB trim, leftward pan and a curved gain move. Both the SIMD and reference paths gave worst normalized sample error 1.08 × 10⁻⁶ or less and RMS error below −127.8 dBFS against the analytic expectation.

With `MIXELRY_ENGINE_RUN=src32`, `MIXELRY_ENGINE_SECONDS=60`, `MIXELRY_ENGINE_TRACE=1`, Chrome 150 on the same Windows host ran the complete 32-track mix workload with all 32 stereo sources converted from 44.1 to 48 kHz. Across 22,525 native processor calls, wall p50/p95/p99/max were 0.761/1.040/1.252/1.904 ms. P99 was 46.95% of the 128-frame budget. No callback exceeded budget. The browser reported zero output underruns. The run recorded 92,401,664 converted clip frames including warm-up, 60 mixer batches and 185.7 ms initial preparation. Six device-clock label discontinuities were reported and remained visible in diagnostics.

### Five-minute mixed-rate profile

```powershell
$env:MIXELRY_ENGINE_RUN = 'src32'
$env:MIXELRY_ENGINE_SECONDS = '300'
$env:MIXELRY_ENGINE_TRACE = '1'
npx tsx scripts/engine-browser.ts chrome
Remove-Item Env:MIXELRY_ENGINE_RUN, Env:MIXELRY_ENGINE_SECONDS, Env:MIXELRY_ENGINE_TRACE
```

On 2026-12-26 at 10:47:43–10:52:50 UTC, the harness built the engine in memory and served it under `/mixelry/` on ordinary non-isolated hosting. The machine ran Windows 10.0.19045, Ryzen 9 3900X, 34,279,997,440 bytes RAM, GTX 1080 and RTX 3080. GPU use was disabled for headless Chrome 150.0.7871.187. Power mode was unknown. The destination was virtual and muted. The profiler recorded 112,524 native processing calls at 48 kHz, 128 frames and 2.667 ms per deadline. All 32 stereo sources ran at 44.1 kHz. The mix included 128 EQ bands, eight compressors, two shared delays, curved gain automation, 300 live mixer batches and a scrolling and zooming waveform canvas.

| Native processor timing in ms |   p50 |   p95 |   p99 |   Max | Over deadline |
| ----------------------------- | ----: | ----: | ----: | ----: | ------------: |
| Wall                          | 0.751 | 0.922 | 1.026 | 1.652 |             0 |
| CPU                           | 0.744 | 0.910 | 1.011 | 1.647 |             0 |
| Author script wall            | 0.745 | 0.913 | 1.018 | 1.647 |             0 |

Wall p99 used 38.48% of the quantum. The audio clock advanced 300.056 seconds in 300.046 seconds of wall time. The SIMD path converted 461,037,568 stereo clip frames including warm-up. Initial preparation took 172.8 ms. No browser underruns, source underruns, processing faults or interruptions were reported. Six clock-label anomalies formed three immediately corrected pairs. The browser reported 42.927 ms average virtual output latency. The harness measured p95 18.1 ms for both canvas frame intervals and time from an edit to the next frame. This fixture exercised playback only. The separate tracking runs report capture queue depth and gaps.

## Capture readiness and lifecycle

A Chromium 161 startup regression was independently reproduced. The output device clock rebased by 1,536 frames during pre-roll. The old capture guard interpreted that jump as lost microphone samples even when printing an internal bus. The fix waits for a fresh clock epoch after context or input changes. A signed clock discrepancy before any mic frames, during count-in/pre-roll or on internal capture remains a diagnostic. It cannot invalidate PCM that was actually rendered. A live-input discontinuity that persists across a second callback, or remains unresolved at stop, triggers incomplete-take handling. If one callback's timestamp is immediately offset by the opposite amount on its successor, both delivered input buffers are preserved and both clock observations are tagged as corrected. `clockDeltas` is a bounded recent log. `inputClockLoss` counts confirmed positive offsets separately from raw device clock observations. Known capture gaps remain a distinct counter.

On 2026-12-26 the 08:55 UTC build on ordinary hosting without isolation headers passed eight Chromium headless-shell bus punches and twelve full Chromium runs comprising eight bus and four browser fake-device punches. Every take started at 20,001 and ended at 51,819, containing exactly 31,818 frames. The checks retained startup offsets as large as 2,432 device frames. The shell lacks fake getUserMedia support on this installation. Hardware input remains unverified.

Use `MIXELRY_ENGINE_RUN=lifecycle` to repeat ten activations and closures with a generated stereo MediaStreamDestination. This developer-only build injects a real processor exception into one callback, verifies recovery of all 8,192 acknowledged frames with explicit interruption status, restarts the processor on the same context and checks sample-accurate range playback. It also disconnects a simulated input and stalls the consumer for 1.8 seconds to exhaust the capture pool. Missing spans must exactly equal the reported gap count and contain silence on both channels. This is deliberate fault injection. Ordinary Chromium 161, Chrome 150, Edge 159 and Firefox 162 passed, as did isolated Chrome, Edge and Firefox. All temporary stream tracks ended on release. All ten contexts closed in each run. A fixed generation handoff prevents a newly created processor's initial reports from being discarded as stale.

## Cue monitoring

`Song.cue` stores a separate stereo mix. The worklet's second output provides that mix alongside the main. Sends are post-insert and can be pre- or post-fader. They follow source mute and solo membership. All cue paths share the master's graph-latency alignment. The master is included only when selected as a source. The cue click can run independently. Raw mic monitoring and version B are excluded. The cue never feeds the print path.

`transport.cueOutput` exposes an AudioNode. `cueStream()` creates an optional browser-local MediaStreamDestination. `releaseCueStream()` stops only that generated stream. `auditionCue(true)` crossfades the primary device to the cue for a local preview. Audition state is ephemeral. The harness read +0.0625 and −0.03125 from a stereo virtual sink using two half-level controls with the main fader at −120 dB. Headless Chrome and Firefox passed. Neither this result nor speaker preview verifies a second physical output, ASIO, cue hardware or independently clocked hardware devices.

## Linked MIDI generation

`Track.midiInput` routes one instrument track's direct and generated events into another. A muted intermediary still generates events. Muted clips contribute none. Channel, transposition and velocity scaling precede optional chord generation, echo or ascending, descending or bouncing arpeggiation. These operate in musical ticks on the audio clock. A generated step is clipped to the source clip and note duration. Arpeggiation consumes pedal messages to preserve gate lengths. Arpeggios follow active keys and end when the keys are released.

`validateMidiRoutes(song)` checks topology. `routedClips(song, trackId)` returns incoming material only. `expandMidiRoutes(song)` resolves all links into a copy that can be printed or written to MIDI. Direct notes remain unchanged. Expansion is bounded to 262,144 additional note/controller events, 32,768 linked clips and 16 million active-note visits. Live routing has a separate stable 4,096-event heap, with sample-boundary splitting across tempo changes. Overflow releases notes and increments `midiOverflows`. Synthetic tests compare printed and live arpeggio PCM across 129-frame callbacks, verify clocked echoes through a tempo change and exercise pressure, pitch bend and channel filters.

### Controller and mono behavior

The source model stores bank MSB/LSB and program state. Instruments use their selected local patch unless the host selects another. MIDI RPN 0 adjusts bend sensitivity in semitones and cents, RPN 1 applies channel fine tuning, RPN 2 coarse tuning, and the null selection disables data entry. These controls affect the same phase-integrated live and sequenced expressions. Parameter roles follow the [MIDI Association's CC and registered parameter table](https://midi.org/midi-1-0-control-change-messages). A host can set the initial bend range. This is channel expression support. Dedicated MPE hardware behavior is unverified.

With polyphony set to one, Cascade applies the optional mono glide time to overlapping notes, integrating a decaying pitch offset before generating the oscillator. A short release is reserved for a stolen live voice. The engine tests verify that a 220 → 440 Hz glide begins near the earlier pitch and converges to the later one. The tuner test signals and controller fixtures are generated locally.

### Final clock and capture check

The later clock test deliberately strengthened the input oracle. In an intermediate build Chrome delivered every sample but briefly repeated a device timestamp and compensated on the next callback. An overzealous interruption guard incorrectly ended the take after 12.264 s. The worklet now waits one callback for a compensating label, retaining diagnostics. A final unpaired discrepancy still marks an incomplete take before drain.

The 09:26 UTC rerun used two generated quadrature components at 997 Hz with opposite DC channel offsets. Each sample had to satisfy the signed stereo amplitude and predicted next phase, including across packet boundaries. The 600.059 s audio-clock run delivered 28,802,816 stereo frames in 7,032 packets. The stored journal and finalized WAV both reported 28,802,816 frames. Phase breaks, amplitude mismatches, capture gaps, journal gaps, processor faults, confirmed input-clock loss and browser underrun events were all zero. There were 112 raw clock-label anomalies, forming 56 immediately corrected pairs. These labels remain visible independently from the measured input gaps. The input queue retained at least 10 of 12 reusable buffers at meter time. Write p50/p95/p99/max were 1.2/2.9/4.3/7.6 ms. Canvas frame p95 was 18.0 ms and edit-to-next-frame p95 was 17.9 ms across 600 edits.

### Scrub and jog

- `beginScrub(frame, rate, options)` reserves the gesture synchronously, activates audio from the gesture, and holds the timeline renderer at its current position. A release during asynchronous startup wins. `scrub(frame, rate)` coalesces drag updates and accepts signed rates from −4 through +4. Zero stops the preview head without resuming the timeline. `endScrub()` restores the held clock and playback state. Passing a destination frame commits the new cursor. `jog(start, deltaFrames, options)` bounds the dry preview and stops on the requested destination. Escape can interrupt a pending jog.
- Explicit `clipIds` or `trackIds` isolate the requested available audio, overriding track mute/solo. Muted clips remain excluded. Without a scope, the preview follows audible tracks. The dry path applies source routing, warp, speed, reversal, clip gain, automation and fades. Track/master processing, MIDI voices, monitoring and metronome are excluded. The default preview trim is −12 dB with a 0.95 safety ceiling. Signed gestures use two read heads and complementary 5 ms raised-cosine crossfades. Non-unit speeds use a compact preview bank. This monitoring path never changes saved clip speed or rendered output.
- The feeder primes the destination range before a streamed preview, including reverse lookahead. A generation token discards delayed readiness messages. `MIXELRY_ENGINE_RUN=scrub` on Chromium 161 and Firefox 162 produced exact dry PCM after the transition in both directions, with zero missing source frames. Tests include cancellation before warm-up, 80 rapid relocations, parking, committing frame 31,501, reverse jogging to 24,989, and resuming an already-playing streamed graph.
- Native channel pairs are resolved once per clip and sampler zone. Six-channel fixtures verified arbitrary channel order, single-channel duplication, default stereo selection, FIR conversion, fractional offsets, reverse, warp, streamed rendering and scrub. The separate live capture path accepts up to eight actual Web Audio input channels. Internal mixer buses remain stereo.

### Reference, spectrum and processor corrections

Version comparison now retains the outgoing reference for its final crossfade, including when returning from B-only listening. A streamed B is held until the initial native pages are available. A structurally identical active mix inherits delay, EQ, dynamics and reverb memory to preserve a true null. Changed routes begin with their own processing state. Late activation of a materially different effect chain does not synthesize a complete prior tail. Start playback before the comparison section to build that history. The meter follows the monitored A/B or difference output, excluding click and direct input monitoring.

Use `observeChannel(trackId, listener)` for one post-insert, pre-fader analysis source. A new subscription replaces the previous one. The callback receives retained-safe consecutive stereo samples, 4,096 frames per channel and their sample rate, at about 14 Hz. One recyclable packet is allowed in flight. Late UI updates drop old windows. Recording, source buffering, scrubbing and pressure suspend observation. The returned function removes its own subscription. `MIXELRY_ENGINE_RUN=analysis` verified a shelf and notch chain with the fader at −120 dB against exact offline pre-fader samples, switching and nulls, and zero remaining streamed reference pages in Chromium and Firefox.

Plotted coefficients follow the Audio EQ Cookbook. All six filter processors use equivalent trapezoidal state-variable integrators for static, automated and manually adjusted controls. Manual cutoff, resonance and gain changes retain integrator memories and slew for 5 ms. The old dynamically changing direct-form update became unstable in a full-range square sweep at Q 20. A regression exercises all six filter types over 24 extreme sweeps and checks constant-control agreement. Low/high shelves at 2 kHz produced the requested low/high gain within 0.01 dB at 80 Hz and 16 kHz and half the requested dB gain at the crossover. The measured center of a 2 kHz notch was below −110 dB. Resonance and large boosts can still create legitimate overloads. Internal PCM and float output retain their headroom.

Cross-rate convolution translates each native impulse tap to its physical delay. Integer positions retain the original coefficient. A normalized windowed fractional-delay kernel preserves the signed DC sum for non-integer positions. A direct impulse at time zero no longer loses a negative-time lobe during conversion. Tests include 1.5-amplitude direct headroom, signed delayed taps and fractional transfer-phase error under 10⁻⁵ at four probe frequencies. Per-side room tests verified mono compatibility. Across three room sizes and left, right and mono impulses, the reverse-energy decay fitted 0.843–0.849 s for a 0.85 s undamped setting. Absolute stereo correlation was below 0.05.

High-rate interpolation uses exact unity phase zero and symmetric polyphase branches. A 10⁻⁴-amplitude 20 kHz waveform through saturation at zero drive now agrees within 10⁻⁹ absolute at 2×, 3× and 4×. The older oversampling path attenuated this tone by 2.46 dB at 48 kHz. The limiter detector now includes the main input even with an external key. Lookahead keeps the original sample's threshold alongside the delayed signal. Wet/dry arithmetic preserves tiny valid gains under extreme input without canceling them to zero. `tailSamples(song, sources, outputRate)` rounds delays, filters, IR bounds and compensated tails at the actual output rate. A bypassed insert contributes no latency.

Controller expressions and tuning are channel-local, and the waveform calculations use the live audio clock. The project-facing frame estimator has separate output timestamp and render-head methods. A wrapped render cursor can correspond to a speaker timestamp in the preceding loop. `Transport.loopPass` reports completed wraps using the same timestamp as the audible cursor. It falls back to the most recent worklet report when paused or buffering and returns zero outside looping. Regression tests cover nonzero loop starts.

### Signal alignment and voice audit

Automated gain in a convolver follows its 128-sample processing delay. Drive and bias in oversampled processors follow the interpolator. Tone and output gain follow the decimator. Short control rings retain audio follower history even when a loop is shorter than the processor latency. Tests cover 13-frame blocks at 44.1, 48 and 96 kHz, peak positions and a 73-frame loop under 128 samples of delay. Tail planning considers reachable parameter ranges under macros, note or controller modulation, followers and LFOs. Filter estimates include the slowest pole at either frequency, Q and gain endpoint. These decay estimates are conservative budgets for ordinary controls. Rapidly moving parameters and unstable third-party chains would require separate analysis.

Constant-rate tremolo, chorus, flanger, phaser, pitch echo and carrier oscillators restore their phase on seek. Insert memories still need pre-roll. A continuously automated oscillator rate starts integrating at the seek position. A selection rendered from the beginning of the project retains that history. A/B tests attach an identical revision during a gain, trim, EQ, clip and send gesture. The direct and post-fader send share a destination but inherit separate alignment buffers. Both difference channels fall to exact silence after 288 samples at 48 kHz. Subnormal feedback memories are cleared below 10⁻³⁰. A bypass test retains an original 10⁻³⁷ input exactly.

The sample player prepares 65 compact 48-tap, 64-phase antialiasing banks before playback. Cutoff selection follows the actual pitch including RPN and bend. A +12-semitone bend suppressed a 15 kHz alias below −65 dB and preserved a 5 kHz probe within 0.01 dB. Returning to unity restored sample-exact playback. Very large upward shifts have limited rejection with these short filters. `npx tsx scripts/engine-voices.ts 32` measures 32 simultaneous copies of deterministic stereo noise without opening an audio device. During the initial optimization on Node 24.15.0, 48 kHz, 128-frame blocks, median time at +12 semitones fell from 1.055 to 0.535 ms. Some short runs at other shifts exceeded a quantum. This is a CPU fixture and does not establish a real-time voice guarantee.

## Control, rate and streaming checks

### Hearing a write pass

`Transport.writeMonitor(entries)` accepts absolute project-frame intervals `[start, end)`. Each entry identifies `trackId`, optional `clipId`, `param`, `value`, `trim`, `min`, `max`, and the optional audible loop `pass`. Clip edits target gain. A touch, latch or write value replaces the envelope base. A trim offsets each target's own base and clamps that result to its range. LFO, macro, controller and follower signals are added afterward. The model and offline render path receive none of these temporary values.

The first packet prepares a worklet graph with controls only on the affected lanes, including previously empty lanes. Subsequent movements send a gesture token and numeric targets. The `writePlans` and `writeMoves` diagnostics count those two paths independently. Scalar changes settle over 5 ms on the relevant processor's sample clock. Short punches reduce the ramp to fit inside the protected interval. A held gesture remains audible while the editor is behind the rendering head. Multiple voices can read one control without accelerating its ramp.

Pass the captured `transport.loopPass` with each update. Future punch starts can be armed early. The worklet rejects stale passes and stops the override on wrap, seek, stop, scrub or graph replacement. Send `writeMonitor([])` on release or cancellation and publish the committed or restored project through the normal update path. The temporary control cannot alter an adjacent sample outside the range. Normal detector release, delay feedback and reverb can continue to reflect earlier audio.

`npm run bench:endurance -- --run=writes chrome firefox msedge chromium` checks the actual post-worklet samples using a silent sink. All four browsers passed at 44.1 and 48 kHz. The test combined a 5 ms aligned detector, an LFO, a macro, a protected interval and 200 scalar updates on one monitor graph. Outside the smoothing ramps the largest discrepancy from the analytical signal was below 5.50 × 10⁻⁹. Maximum adjacent-sample change was below 0.00176. A separate monitored threshold change produced exactly 18 dB of compressor gain reduction and recovered on cancellation. Tests in `tests/engine-write.test.ts` cover group limits, sends, a dry parallel insert, clip and linked MIDI gain, instrument controls, late playback, loop lookahead and restoration.

### Meter and conversion checks

The `mod:<trackId>:<parameter>` meter contains the latest combined lane value and its sampled project frame. The value includes the manual base or authored envelope, LFO, control or follower signal and macro assignments. Each receiving parameter applies its own final bounds. Only evaluated modulation targets are sent. Reading a meter consumes no DSP samples. `MIXELRY_ENGINE_RUN=analysis` in Chrome and Firefox reported −6 dB after a −9 dB follower and +3 dB macro, alongside a 7,200 Hz cutoff and an independent 0.1252968 master peak. Manual base movements remain active under additive modulation. Authored points remain absolute. An inactive clip receives its new gain before the first transient.

For the following browser checks, set `MIXELRY_ENGINE_RUN` to the named scenario and run `npx tsx scripts/engine-browser.ts chrome firefox`. The output is local headless Web Audio. These tests do not measure physical converters or external MIDI hardware.

- `rates` prints 24, 44.1, 48, 88.2 and 96 kHz sources through each of those five requested context rates and the browser default. The latter was 44.1 kHz on both systems. Synthetic signed channel probes include independent out-of-band components on downconversion. Worst peak residual was 5.29 × 10⁻⁷ or lower. The five tracking overrides removed 520, 580, 512, 633 and 656 samples respectively. Both bypassed and restored prints matched the offline graph exactly. Two different convolution windows on one source required two transfers. Each asset retains up to four prepared window variants.
- A deliberate delay in delivery of a scene acknowledgement exercised cancellation after activation. One previous graph stays available until the audio thread receives the accept or cancel command. A late cancel restores that graph before media reclamation. Already rendered samples remain in the recorded result. In a 21,632-frame test, Chrome switched on frame 9,152 and restored the prior bus on frame 15,360. Firefox restored it on 15,872. Every sample belonged to the expected bus, with no duplicate writes or gaps.
- `streams` includes graph latency in each prefetch and requests both sides of a loop. It verified 12,000 exact samples under 9,600 samples of lookahead. A deliberately truncated queued source rejected its launch while the working arrangement continued to print 33,000 exact stereo frames. The request planner bounds metadata for extreme warps. If a reservation cannot fit, the print worker reduces its block size. An 8× source with 44.1 kHz output, fractional pre-roll, saturation and feedback delay matched bit-for-bit using chunks of 371 and 16,384 samples.
- `lifecycle` also covers cancellation while starting audio, disarming an input during connection and stopping a long scheduled punch early. The watchdog accepts advancing playback and separately bounds the final drain. A one-hour punch cancelled after about 4.3 seconds preserved 206,336 frames in Chrome and 206,976 in Firefox without gaps.

`Renderer.isolateMasterInput(trackId)` is a one-time preparation step for a fresh renderer with master processing bypassed by the caller. It isolates that producer's main route, sends to master and directly assigned instrument voices. Sidechains, upstream processors, shared returns and alignment delays still run. A detector-only strip contributes silence at the master input. Printing each master contributor once keeps linear recombination separate from ordinary post-fader track taps.

## Instrument signal quality

Saw, pulse and triangle oscillators select smoothly between adjacent harmonic tables. A pitch bend can cross table boundaries continuously. FM synthesis uses signed Bessel sidebands near the bandwidth limit. Vector phase projects its skewed waveform onto a cosine series using the symmetry around the positive half-cycle midpoint. The series excludes DC and rolls off high partials. At bass pitches a direct analytic waveform uses its half-cycle average and a smoothed derivative correction. The phase clock integrates pitch wheel and CC1 depth changes from each note onset. A regression against an independent integral includes CC121 reset, a late start, downward and upward bends, live control and seeks. Abrupt vibrato automation preserves phase during continuous playback. A hard seek into a changing depth envelope requires pre-roll to recover its full history.

`npx tsx scripts/engine-synthesis.ts` measures isolated coherent steady-state probes at five frequencies, with modulation age fixed. The worst energy outside the expected harmonic bins for the five tested waveforms was below −105 dB relative. This includes an FM setting with an integer ratio where all intended sidebands are harmonic. Other FM ratios can produce intentional inharmonic sidebands. These probes do not characterize transient or dynamic aliasing. The test suite also compares low-order phase coefficients against numerical integration at six skew settings.

### Hammer, string and bar models

The 37 bundled recipes include nine original variations for three new instruments. Each voice uses up to 24 generated modes. A mode is a damped sinusoid reconstructed from the note phase and age at every render boundary, then advanced by a two-pole recurrence. This keeps temporary mode storage independent of the number of notes in a project. The worklet shares identical prepared mode banks and retains up to eight recently prepared configurations. There are no imported recordings. These are musical approximations. They do not reproduce a particular acoustic instrument, sympathetic resonance among all held strings or detailed pedal and mechanical noise.

| Model      | Preset IDs                                    | Excitation                                                                                         |
| ---------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `piano`    | `concert-grand`, `felt-grand`, `studio-grand` | Stiff-string modes, three-string detuning, velocity-sensitive hammer and broad soundboard response |
| `acoustic` | `cedar`, `steel`, `paired`                    | Pluck-position weighting, string stiffness, body resonances and a short pick response              |
| `mallet`   | `rosewood`, `bronze`, `tubes`                 | Bending-bar modes with selectable harmonicity, damping and resonator coupling                      |

`ring` is the reference fundamental decay to −60 dB in seconds at 440 Hz. `damping` shortens upper modes. `strike` changes excitation position, `hardness` shapes transient and overtone strength, `body` adjusts the resonator contribution and `spread` is unison detuning in cents. String models expose `stiffness`, while bars expose `harmonicity`. Brightness can follow automation, CC74 and CC1. Velocity also changes spectral balance independently of note level. Envelope release and sustain pedal still govern key-off.

`npx tsx scripts/engine-modal.ts` measured 60.000–60.001 dB of attenuation over 1.2 s for the isolated 440 Hz reference modes. Relative overtone energy changed by 5.71–9.62 dB between quarter and full velocity. Controlled harmonic settings retained in-band energy with unaccounted residual below −110 dB at 24, 44.1, 48 and 96 kHz. The default voicings intentionally include detuning and non-harmonic modes.

With `MIXELRY_ENGINE_RUN=voices`, Chrome 150 and Firefox 162 each printed 219,505 frames per channel across 13 presets and two context rates. The maximum difference against the offline graph in irregular 193-frame blocks was 1.17 × 10⁻¹⁰. Each synthetic probe included pressure-independent amplitude, timbre, pedal and pitch events.

For a CPU comparison, set `MIXELRY_ENGINE_TONES=modal` or `1` and run `npx tsx scripts/engine-voices.ts 32`. The Node 24.15.0 fixture rendered 32 simultaneous same-key voices at 48 kHz across 750 timed 128-frame calls. One run measured p99 0.604/0.616/0.457 ms for piano, acoustic and mallet. The subtractive, FM, phase and analog cases measured 0.328/0.710/1.934/1.780 ms. Some earlier high-polyphony phase and analog trials exceeded budget. Other tracks and inserts share the same audio deadline. Freeze dense layers if the output device reports underruns.

## Timing at edits and scene boundaries

`seekOutputSample(index)` resets the renderer and advances its integer output cursor from origin zero. It preserves fractional-rate phase for a stateless selection export. The caller checks whether direct access is safe and declares the release boundary after seeking. Stateful processors, instruments and modulation normally require pre-roll. A regression checked 35 selection positions across five host rates with smooth fades and curved clip, gain and pan automation. All output samples matched their uninterrupted equivalents.

Project-time reverse lookup still reflects around `length - 1` at 48 kHz. This remains the default in `sourceAt` and the UI, marker and analysis coordinates. Rendering uses one **output** interval at the chosen rate. A project-aligned identity conversion rounds the absolute reflection anchor once so adjacent reverse slices retain a shared origin. Fractional slips retain their phase. Tests preserve both endpoint impulses and every native source sample for one-second clips at 24, 44.1, 48, 88.2, 96 and 192 kHz. These engine rates do not expand the available export formats. When the source length is not representable on the 48 kHz project grid, the requested output window can contain a padded or truncated edge sample. Native reverse follows the rounded forward window. Five uneven cuts from project frame 137 and late stateless seeks are covered.

When two scene graphs have identical nonzero latency and enough buffer lead, the replacement inherits compatible effect state one compensation interval before activation. Both run over that short interval. The earlier graph alone owns audible output and capture until the boundary. Under different latency or insufficient lead, the replacement primes independently and prior tails can be lost. In `MIXELRY_ENGINE_RUN=streams`, Chrome and Firefox printed 31,522 frames around a streamed source change at frame 17,001. A shared feedback delay, room and 9 ms limiter lookahead matched a single stitched timeline exactly.

Live echoes maintain a bounded queue of repeat counts for overlapping presses of the same key. Arpeggiators count repeated key-downs. Controller 120 and 123 interrupts preserve unrelated channels. Regression tests cover controller resets, quiet repeats rounded to zero, overlap through graph replacement and final release without stuck notes.

## Discrete capture and channel changes

Pass `requiredChannels` to `record` as the highest explicitly selected input number, starting at 1. An automatic capture takes the first one to eight observed planes. Both the control thread and processor reject unavailable inputs before pre-roll. The worklet fixes its channel layout at arm time. If the device changes layout, the take is marked interrupted and the host is asked to drain. Missing planes are zero-filled without shifting valid channels. A damaged sample position counts once even when several channels are missing. `Recorded.channelCount` reports the width even after durable streaming has released the earlier PCM arrays.

`diagnostics.inputChannels` reflects the bus reaching the processor. The eight-element `inputPeaks` reports linear per-channel peaks at meter cadence. A reconnect resets both until the new clock epoch arrives. `inputLayoutChanges` counts active-take layout interruptions. Monitoring starts off. If enabled, it uses only the first stereo pair at half level, duplicating mono input. No extra channels are folded into monitoring, the mixer or internal bus capture.

```powershell
$env:MIXELRY_ENGINE_RUN = 'inputs'
npx tsx scripts/engine-browser.ts firefox chrome chromium msedge
$env:MIXELRY_ISOLATED = '1'
npx tsx scripts/engine-browser.ts firefox chrome chromium msedge
Remove-Item Env:MIXELRY_ISOLATED, Env:MIXELRY_ENGINE_RUN
```

All eight headless browser and transport combinations passed on the Windows test host. A synthetic eight-plane Web Audio buffer connected directly to the production worklet with a separately coded two-plane virtual stream. Every channel retained its expected value and phase through ordinary transfers and isolated shared memory. The observed packet runs contained 12,416–12,928 frames per channel. A forced change to two channels preserved 8,192 matching frames, then counted 384–512 missing frames while the stop request travelled to the UI and back. A separate processor harness exercised 1–8 input channels, a 10-plane bus capped at 8, 1–1,024-frame callbacks, non-finite samples, missing planes and first-pair-only monitoring.

The pure virtual MediaStream path differed by browser. Firefox 162 exposed eight discrete planes and printed 12,416 exact frames per channel in both modes, even though its media track omitted `channelCount`. Chrome 150, Chromium 161 and Edge 159 reported eight in the track settings but exposed two planes in Web Audio. An explicit request for input 8 correctly refused to arm in those browsers. These are generated virtual sources. A particular browser, driver and physical interface still require an independent input and latency check.

The processor releases its local queue after publishing the last packet. Late buffer returns do not recreate an idle queue. An eight-plane transfer pool uses at most 1.5 MiB for its twelve in-flight blocks. The sixteen-slot shared ring uses 2 MiB and a 128-byte header. These figures exclude the host's journal backlog and assembled short takes. The worklet memory estimate includes common waveform tables, active conversion coefficients and distinct phase and modal banks. It remains an estimate. Temporary graphs, Wasm scratch, dynamic controller queues, browser bookkeeping and hardware buffers can add to it.

## Live transitions and signal history

Graph edits can change the number of samples already processed ahead of the audible cursor. Each insert and envelope follower has its own input position. A matching processor hands over its state when both graphs reach the same source sample. During preparation the previous graph alone owns audible output and the internal recording tap. The new graph fills its alignment paths before the 6 ms monitor crossfade. This keeps event timing and selected recordings intact through delay changes. New or incompatible processors start with their own history. Overlap temporarily increases worklet load. Extremely long chains and heavily simultaneous edits can still exceed a device deadline.

An edit arriving during an earlier crossfade retains at most the remaining outgoing fade samples. This bounds the number of active graphs. The main and cue monitors follow the same interpolation. Across 49 successive bypass toggles, including just one output sample between some edits, the largest observed step on a fixed input dropped from 0.373 to 0.00199. An upstream mute or bypass before a 15 ms lookahead now waits for the edit to reach the audible output. Its maximum measured change on a constant probe fell from 0.498 to below 0.003. Repeated unchanged plans over a loop remained sample-exact. A regression covers an uninterrupted high-resonance synthesizer after an unrelated graph change and another starts nine hours into a 44.1 kHz output.

Active seek and scrub transitions begin at the last emitted sample. During a page wait, both outputs ramp to silence without advancing the project cursor. Ready playback resumes from the actual held level. Cold first playback retains its original first sample. An intro now crosses the start of a future loop at unity. The optional seam fade applies when the loop wraps or playback starts at its entrance. The click keeps its phase across an edit. Switching click destinations, cue sends and the direct input monitor uses short gain ramps. The recording path stays separate. Reverse jog mirrors the forward output grid at 0.5×, 1× and 2× in mixed-rate tests.

`MIXELRY_ENGINE_RUN=continuity` in headless Chrome 150 and Firefox 162 compared two live 48,000-frame stereo prints against uninterrupted rendering. Ten changes to the master lookahead and ten changes to a separate follower source all matched exactly, including curved automation, feedback delay and room response. A streamed move from +0.75 to −0.5 measured a maximum adjacent-sample change of 0.00651 in Chrome and 0.00391 in Firefox. There were no missing source frames. A separate parked note survived four latency changes and stopped after key-up.

### One-shot sampler mode

`Instrument.params.oneShot = 1` lets an unlooped sample play to its natural end after a short key press, including the remainder of a hit that began before a print boundary. A hit at or after that boundary is excluded and cannot choke the earlier tail. Velocity limits, round robin, group choking, voice stealing, panic and transport stop still apply. Looped zones keep normal key-up and release behavior. The default is off.

The end position follows the integrated pitch clock, including later bends. A 6,000-frame test sample bent down one octave after 1,000 frames ended at frame 11,000 in live and scheduled playback. Source-aware tail planning uses the longest triggered sample duration, so it can include some extra silence if the final hit occurred well before the requested end.

## December 27 gain-curve timing

At 128 stereo tracks with four bands each, every channel in the stress session simultaneously reached the steep ends of its two curved gain moves each second. The initial 120-second run reported one browser underrun in the first reporting interval. Short native AudioWorklet traces showed recurring bands of slow calls around the one-second boundaries. No missing PCM pages or engine errors accompanied these. Simply increasing the discarded render from 48 to 96 blocks increased median preparation from 232.5 ms to 303.3 ms and still produced two output events in six trials. The production warm-up remains 48 blocks.

The current src/engine/math.ts uses the original uniform quintic Hermite table from normalized time 1/16 through 1. The earlier version evaluated the remaining 1/16 analytically per sample. The new prefix has 96 cells. For normalized time t below 1/16, set u = (16t)^(1/4). Then t^p = (1/16)^p × u^(4p). Since 1 ≤ p ≤ 4, the two derivatives needed by the interpolator both vanish at u = 0. Reflected tails use the same mapping from the other end. Each cell holds value, slope, half curvature and the three higher coefficients. Every prepared segment now uses 336 × 6 × 8 bytes. Tables are shared, with a 96-key lookup cache. References retained by active graphs are additional to that cache. Existing eligibility limits still apply. Arbitrary phase trims, very short or extreme moves, live modulation and monitored writes use the direct evaluation path.

The first transition to a different segment still caused a measurable peak during the first half-second in the lookup-only trial. Before a large resident graph goes live, Renderer.warm also visits the endpoints and interior of up to eight eligible segments in each level and trim envelope. It restores the envelope index immediately. This touches no active hardware clock, dynamic modulation, user points or processor state. Empty and small sessions do not incur this large-graph setup. Existing reset behavior restores the first audible sample.

The independent numerical sweep in artifacts/gain0117-numeric.log covered 5,412,000 fractional positions, 1,320 curve/range/duration cases and intervals as long as 10 billion timeline frames. The largest relative discrepancy from direct evaluation was 4.588e−13. No Float32 gain value differed from the prior implementation in this sample. tests/engine-mix.test.ts now checks reflected, tiny and boundary positions plus cold and prepared stereo renders with EQ, gain, trim, delay and four discontinuous seeks. See artifacts/gain0123.log.

The paired browser experiments are in artifacts/cold0114-*, endpoint0117-* and gainprep0120-*. In cold0114 the variant number is the number of discarded blocks. In the subsequent two runs the numbers are configuration codes, all using 48 discarded blocks. Code 48 used the original gain calculation, 96 enabled the finer prefix and 112 added transition preparation. In the last experiment the original three launches incurred 17 over-budget callbacks and a browser underrun. Six launches with both changes incurred four over-budget callbacks, none during the first second, and zero browser underruns. Median per-run p99 was 2.197 ms for the original and 1.969 ms for both changes. Native callback budget overruns and browser output underruns are recorded separately.

## Vocal and plug-in signal paths

[Live Vocal tune](VOCAL_STUDIO.md) uses one private, fixed-size Wasm instance per active insert. It reports ceil(0.016 × device rate) samples of delay. Parallel paths, taps, cues and exports compensate the same delay. The insert reads the chord mask on the compensated output clock. It splits at chord boundaries and retains each automated value next to its sample, with a 16-sample control interval. A compatible parameter edit reuses the detector, synthesis and alignment history. Activation, bypass, automation and routing changes still follow the graph handoff rules. Nonzero wet levels interpolate against the aligned input. Unsupported hardware rates outside 32–96 kHz bypass this live path with a warning.

The optional headphone processor gets a copy of one device channel or the first pair. It runs after the worklet has copied dry input packets and rendered the arrangement and bus taps. A failed monitor selection silences the monitor independently of the journal. Channel and mode changes clear old history and hand off the last sample to the existing short monitor transition. A stale failure from an earlier device cannot disarm a newer selection. Monitoring is tab-local and explicitly enabled. Initial live graphs with tuning run a muted, bounded rehearsal while the new context is suspended. The full deck exercises the mixer, delay and cue path using scratch outputs. It reads no microphone, has no pending capture tap, detaches the analysis observer and resets clocks, histories, meters and transitions before exposing audio. Streamed projects wait for real pages and use the normal feeder protocol.

The [vocal note editor](VOCAL_EDITING.md) and [backing-parts renderer](VOCAL_BACKING.md) use isolated analysis and synthesis jobs, with reversible numeric plans and source references. The [WebCLAP worker](WEBCLAP.md) maps only explicit stereo samples, note events, transport and bounded controls. It compensates reported delay on output. The [private Windows lab](VST3_LAB.md) is a different optional offline worker, restricted to a known runtime and a single reviewed effect. Neither worker is a real-time foreign-code insert. A recipient can play, edit and export the printed audio without loading guest code.

A local tab that loses an in-progress Undo or Redo can reopen its last selected revision only when that revision already exists in the saved history. The guard checks project identity, expected prior or in-flight head, history length and newest revision. A competing writer, staged recovery or missing media prevents automatic restoration. A newly authored edit cannot qualify for this path.
