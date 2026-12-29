# mixelry performance evidence

Paths under `artifacts/` identify local verification output. Raw traces, recordings and generated test projects stay on the test machine. Run the checks in [the README](../README.md#verify) to generate new evidence.

Recorded on Windows 10.0.19045, Node 24.15.0, AMD Ryzen 9 3900X (24 logical CPUs), 34,279,997,440 bytes RAM. The host reported a GTX 1080 and RTX 3080. Windows reported the Balanced power plan during the UI tests. Display and audio timings below come from this machine only. Chrome 150.0.7871.187 ran headless, muted, using a virtual output. The ordinary static URL was /mixelry/ with isolation off and no WebGPU adapter in the standard tests. The device and physical converters were not measured.

## Vocal recording, editing and plug-ins · 27 December 2026

The vocal16 profile runs the production worklet with a virtual 48 kHz stereo input and a 128-frame callback. The 16-track session includes four active vocal inserts with a mix of static, automated and chord-driven settings. The headphone path processes a fifth copy. The harness draws and scrolls generated waveforms, publishes 60 mixer edits, tracks quadrature continuity in the **dry** capture, writes the ordinary recording journal and validates the finished WAV. Browser audio was muted and cross-origin isolation and GPU acceleration were off.

| Browser | Setup | Callbacks | Wall p50 | Wall p95 | Wall p99 | Maximum | Above 2.667 ms | Recorded and saved |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Chrome 150.0.7871.187 | 172.4 ms | 22,825 | 0.213 ms | 0.326 ms | 0.397 ms | 1.400 ms | 0 | 2,882,560 stereo frames |
| Edge 159.0.4402.78 | 163.4 ms | 22,810 | 0.206 ms | 0.310 ms | 0.373 ms | 1.308 ms | 0 | 2,882,560 stereo frames |

The complete callback used 14.89% and 13.99% of the interval at p99, respectively. Both 60-second captures used transferable buffers and matched the journal and Wave frame counts. Both produced zero missing blocks, phase breaks, abnormal input samples, browser underruns, engine faults or audio interruptions. No delay was subtracted from those callback measurements. The pitch algorithm has **16 ms** of signal latency at 48 kHz. Device and browser buffering add to that number during monitoring. Hardware monitoring was not measured.

The original cold path used 80.1 and 78.7 ms of setup and had one over-budget callback per run, at 10.107 and 9.799 ms. Priming only the compensated mixer did not remove the Chrome spike. A full silent pass through the deck and cues under suspension moved the one-time setup outside active capture. The first run with the final implementation used about 92 and 85 ms more initialization time. Other machines and projects may have different start costs.

The logs are artifacts/vocal/vocal-browser-b.log (initial), vocal-browser-c.log and vocal-browser-d.log (intermediate), and vocal-browser-e.log (final). Run in PowerShell from the project root.

```powershell
$env:MIXELRY_ENGINE_RUN = 'vocal16'
$env:MIXELRY_ENGINE_SECONDS = '60'
$env:MIXELRY_ENGINE_TRACE = '1'
npx tsx scripts/engine-browser.ts chrome msedge
```

### Edit and process

- [Pitch DSP](VOCAL_DSP.md) measured 0.0519 ms p99 for one warmed 48 kHz processor in Node. A 1,036-case steady-state sweep measured worst pitch error below 0.002 cents. This steady-state result says nothing about musical preference.
- A 90-second stereo note edit with 90 notes and 182 timing pins took 1.594 seconds for tracking, 0.011 for planning, 3.334 for rendering and 0.314 for encoding and validation. Re-measuring B took 1.524 seconds separately. Maximum measured deviations were 0.113 cents and one sample. Stereo cancellation was exact. The process high-water mark was 337.32 MiB. See artifacts/vocal/editor/benchmark.json and [Vocal note editor](VOCAL_EDITING.md).
- The [backing bench](VOCAL_BACKING.md) measured 21.7 ms of analysis, 57.8 ms for a harmony, 112.1 ms for a double or 45.6 ms for alignment on four seconds of mono test audio. Eight synthetic attacks coincided within 2.15 ms after alignment. Inspect actual singers manually.
- [WebCLAP](WEBCLAP.md) uses separate workers for external files. The 43,198-byte Vocal tune file and the native browser insert gave identical Float32 samples at six rates and nine built-in scales. The separate [VST3 lab](VST3_LAB.md) is intended for offline processing. Its 98,802,699-byte runtime is excluded from normal page loads.
- In a browser test without isolation headers the Windows x64 diagnostic tuner took 605 ms in Chrome and 616 ms in Edge to process two seconds in the temporary machine. The browser-native DSP took 25.1 and 24.1 ms. All 192,000 returned channel samples matched. The clock sources are different and VM boot, file exchange, clip preparation and Wave encoding are extra. Use the native browser path for tracking.
- The independent Windows Open Utility 0.5.0 effect needed a virtual display. The first test took 91.13 s in Chrome and 91.92 s in Edge including setup. The pinned, reusable guest took 99.74 s to open on a separate Chrome trial. Five render passes over 32,053–496,203 stereo frames took 306–788 ms each, including transfer to and from the guest. It pauses while idle and releases its memory on close. The integrated Chrome UI measured 94.2 s startup and a 476 ms guest pass for 96,000 stereo frames. These figures are specific to this effect, build, machine and test length.

On the offline Chrome preview, startup from the raw VST3 file took 97.574 s. The guest phase for six seconds of stereo audio took 751 ms at −6 dB gain and 469 ms on the next unity pass. Control changes, clipped-output guards and print comparison remain isolated from the live worklet.

### Ten-minute vocal capture

The final sustained run used the clean extracted application sources, Chrome 150.0.7871.187, the virtual input and muted output described above. Capture used transferable buffers at 48 kHz and a 128-frame quantum on the ordinary /mixelry/ path with no isolation. This pass measured end-to-end integrity with the native trace switched off. See artifacts/vocal/vocal-ten-minute-e.log.

| Measure | Result |
|---|---|
| Workload | 16 playback tracks, four vocal inserts and a fifth tuned monitor, two dry channels, 600 mixer edits, 25 Hz meter target |
| Wall time and context time | 600.060 s and 600.067 s |
| Captured / journaled / WAV frames per channel | 28,803,200 / 28,803,200 / 28,803,200 |
| Capture integrity | Zero input overruns, gaps, bad quadrature samples, phase breaks, input clock loss or journal gaps |
| Playback | Zero engine underruns, browser underruns, faults and interruptions |
| Capture writes | 7,033 blocks, queue depth at most one. p50 1.2 ms, p95 2.9 ms, p99 3.9 ms, max 7.1 ms |
| Visual frames | 35,992 intervals, p50 16.6 ms, p95 18.0 ms, p99 18.3 ms, max 18.9 ms |
| Edit to next animation frame | 600 observations, p50 16.7 ms, p95 17.8 ms, p99 18.2 ms, max 18.5 ms |

The test intentionally stops a little past 600 seconds, on a callback boundary. The browser reported four pairs of opposite clock deltas, each −128 then +128 frames. All eight were identified as corrected readings and none affected capture. The diagnostic skippedDeviceFrames total of 512 counts the four positive readings, including corrected ones. The independent input phase continuity and journal checks showed no missing audio. Physical clocks and converters remain untested.

```powershell
$env:MIXELRY_ENGINE_RUN = 'vocal16'
$env:MIXELRY_ENGINE_SECONDS = '600'
$env:MIXELRY_ENGINE_TRACE = '0'
npx tsx scripts/engine-browser.ts chrome
```

### First use of the integrated build

One fresh, GPU-disabled profile per route and browser while other regression checks ran. This is a smoke check. It is too small a sample for percentiles. Each case reached an instrument in two actions, drew a split, reloaded and exported 96,000 frames. The timings below are in milliseconds. The meter is a display response and includes UI updates. It does not measure loudspeaker onset. See artifacts/vocal/first-vo-e.log.

| Browser and path | Cold UI ready | First action to signal meter | Key to meter | Play to meter | Split to visual frame |
|---|---:|---:|---:|---:|---:|
| Chrome /mixelry/ | 254.7 | 245.7 | 82.4 | 129.3 | 8.6 |
| Chrome / | 306.3 | 193.1 | 79.0 | 114.4 | 10.0 |
| Edge /mixelry/ | 266.1 | 510.7 | 79.0 | 112.6 | 9.6 |
| Edge / | 237.2 | 195.3 | 80.0 | 114.4 | 8.9 |

## Full application through the production UI

```powershell
npm run build
npm run bench -- --browser=chrome --seconds=18 --tracks=16
npm run bench -- --browser=chrome --record --seconds=600 --tracks=16
```

scripts/bench.ts generates test WAVs, serves the production output, imports them through the file input and waits for autosave. It reloads the project, uses transport buttons, sends real Playwright input, reads visible meters and downloads the redacted diagnostic report. Files under artifacts/ and .test-data/ are test output. Benchmarks launch their own temporary browser profiles. Close other CPU-heavy tasks for comparisons.

At 08:36 UTC the 600-second test used entry file index-Cqsvp1o4.js. An earlier pilot used a different build. Changes after this run, including the live recording waveform and clock-start stabilization, require another run for that exact new build.

| Observation | Result |
|---|---:|
| Stereo PCM input channels and playback tracks | 2 / 16 |
| AudioContext and quantum | 48,000 Hz / 128 frames |
| Recorded frames per channel | 28,833,024 |
| Measurement interval | 600,000.37 ms |
| Timeline/fader edits | 600 |
| Input or journal gap warning | none |
| Source starvation, missing frames, faults, interruptions | 0 each |
| Browser output underruns | 0 |
| Display intervals measured | 35,921 |
| Display p50 / p95 / p99 / max | 16.7 / 16.7 / 16.8 / 33.4 ms |
| Input to next animation callback p50 / p95 / p99 / max | 11.8 / 18.1 / 27.1 / 28.7 ms |
| Long tasks in the measured window | 0 |
| Local boot, including browser automation | 300.7 ms |
| First browser-reported paint | 52 ms |
| Import to visible waveform for all sources | 793.7 ms |
| Additional wait for saved status | 182.4 ms |
| Reload to first visible clip | 870.4 ms |
| Record command to visible meter | 58.6 ms |
| Browser average output latency estimate | 43.159 ms |

The test starts its timed window after recording begins and after meter activity. This explains why the take exceeds exactly 600 seconds. It includes file-backed simulated microphone input, monitoring, active looping, meter drawing, horizontal pan, zoom, vertical scrolling and channel-level changes. The worklet used transferable capture buffers. Its final report showed 3 cached pages, 3 graph plans and 600 fader batches. The trial did not measure all individual capture samples. A separate deterministic worklet test verifies sample identity. The time to an animation callback is an interaction proxy and cannot measure physical display latency.

For a faster comparison, use the 18-second command. At 08:30 UTC the p95 frame interval was 33.3 ms with nine long tasks and 72 edits. Inspection found regenerated file-preview objects and unchanged track controls being rebuilt on viewport movement. With stable audio-library previews and memoized channel headers, the follow-up at 08:32 UTC measured a p95 of 16.8 ms with zero long tasks and 73 edits. Neither run reported audio underruns. The app did not change sound quality to obtain these results.

### Second 600-second recording run

A new production build with the real-time take waveform and clock correction, index-BKIO0jQe.js, finished at 10:15:27 UTC on the same workstation. The command used Chrome 150, --record --seconds=600 --tracks=16, a clean profile, a file-backed virtual microphone and muted output on /mixelry/. This run used the temporary server on port 4566 and a frozen copy of dist. It did not include the subsequent updates to the section editor, limiter or channel model. The detailed report is in artifacts/ui-proof-1005/full.json on the test machine.

| Measurement | Result |
|---|---:|
| Capture | 28,833,024 frames per channel at 48,000 Hz |
| Metering and quantum | 25 Hz, 128 frames |
| Timed window and channel edits | 600,000.59 ms, 600 |
| Render faults, missing frames, capture gaps, clock loss and browser underruns | 0 each |
| Raw callback label changes, corrected readings | 52, 52 |
| Display p50 / p95 / p99 / max from 35,892 frames | 16.7 / 16.8 / 16.8 / 33.4 ms |
| Input to next animation callback p50 / p95 / p99 / max from 2,400 events | 11.9 / 19.6 / 27.4 / 29.8 ms |
| Tasks over 50 ms | 0 |
| Boot / first paint / waveform / additional save wait / reload | 327.6 / 96 / 796.4 / 182.8 / 884.7 ms |
| Record command to meter / estimated average device latency | 58.8 / 43.524 ms |

The observed changes in callback labels appeared in adjacent −128 and +128 pairs. The raw positive deltas added to 3,328 frames. None persisted after the next callback or corresponded to missing input. The engine separately tested every sample of a quadrature fixture for discontinuities, journal loss and amplitude errors over 28,802,816 stereo frames. That case had 112 corrected label changes and no dropped frames. Physical loopback remains unmeasured.

## Audio-thread and rendering measurements

[The engine report](ENGINE.md) has the per-browser commands and full chronology. The following values distinguish worklet timing, browser output statistics and offline computation.

| Workload | Observation |
|---|---|
| 16 tracks and 2 synthetic channels for 10 min, engine harness | 28,802,688 frames captured, journaled and finalized, all 7,032 blocks sequenced and matched. No gaps, browser underruns or source starvation. Journal write p95 2.9 ms, p99 3.9 ms. The meter callback saw at least 10 of 12 buffers free. |
| 32 stereo tracks, four EQ bands per track, eight compressors, two delay returns, 300 live edits | Chrome trace recorded 112,524 callbacks over 300.064 s. Host processing p50 0.298 ms, p95 0.451 ms, p99 0.561 ms, max 1.146 ms. Author script p99 0.547 ms. Zero measured deadline misses and reported underruns. |
| 64 and 128 tracks | 120-second 64-track run passed. 128 tracks first produced seven output underruns. CPU improvements alone left six. One-time graph warmup took 204.6 ms in the successful 120-second retest, which had zero reported underruns. The deliberately correlated stress mix exceeded unity. |
| Live bus and UI, WAV + FLAC, EQ and curved automation | 24,000 frames × two channels matched a decoded float WAV with maximum absolute error 0 at 48 kHz. Chrome, Edge and Firefox on two paths. Warm click to first non-silent worklet message 12.5–28 ms. Excludes output hardware. |
| Hour-long generated PCM render | 172,800,000 stereo frames checked with 7,200 coded impulses. 7.904 s decode/hash/overview, 34.647 s print into a verification sink, 103.9× realtime. PCM page cache 1 MiB, 10,539 evictions, no missing frames. |
| Hour-long live seeking | 3,600 clips, 18,001 gain points, 240 random positions, 737,280 stereo frames checked. Capture plus 64 ms of data had p95 70.7 ms. Maximum error 1.49 × 10⁻⁸. Cache peaked at 64 MiB with 829 evictions and cleared on replacement. |
| Hour-long compressed import | Chrome used 24.025 s for the initial MP3 decode and 12.285 s for verified OPFS cache reuse. The final selection hash agreed with fallback. Disk or Blob cache bytes scale with duration. |
| One-hour storage fixture | 691,200,044 bytes, 2,304 clips, 6,144 automation points. Initial save 6.83 s. Incremental median 34.3 ms. Full archive 4.63 s, staged reimport 4.72 s. |

The traced 32-track p99 was 21.04% of the 2.667 ms observed callback budget. Message handling, scheduling, OS buffering and driver latency are different quantities. Full load depends on the audio graph, channel correlation, clip density, sample rates and machine. There is no promise of a universal track count or superiority to another DAW.

## Mixed-rate callback profile

On 2026-12-26 the 10:47 UTC Chrome run of `npm run bench:endurance -- --run=src32 --seconds=300 --trace chrome` mixed 32 stereo 44.1 kHz sources into a 48 kHz graph at 128 frames per quantum. The load included 128 EQ bands, eight compressors, two shared returns and time-varying controls. Across 112,524 complete native callback events over 300.056 audio seconds, wall p50/p95/p99/max were 0.751/0.922/1.026/1.652 ms. The p99 was 38.48% of 2.667 ms. There were no measured deadline misses or reported glitches. See [ENGINE.md](ENGINE.md) for trace scope, host, FIR quality and limitations.

## Time to first sound

`npm run bench:first -- --browser=chrome --runs=6` opened clean Chrome 150 contexts, alternating between plain / and /mixelry/ URLs. The script adds an instrument and presses a piano key, observes the first non-silent meter, plays a saved part, splits a clip and decodes a 96,000-frame WAV. These are browser observations through a muted test device. They do not measure acoustic output latency.

The first gesture now starts preparing the graph while the piano editor mounts. Median time from the first of two actions to the first nonzero meter decreased from 429 ms to 178.7 ms. On build index-BlyJrxkk.js, median cold page readiness was 233.1 ms, final key press to meter was 78.8 ms, cold Play to meter was 113.1 ms and split to next animation callback was 9.9 ms. See artifacts/piano-before1102.json and artifacts/piano-after1103.json. Separate one-run dev and preview checks produced the same frame count. At 10:54 UTC the observation-only worklet probe measured a warm Play to first nonzero message range of 10.3–17 ms across Chromium, Chrome, Edge and Firefox on both URLs. The captured 24,000 stereo frames exactly matched decoded output in all eight cases.

## Dense session and hour-long source

The UI driver creates a local generated PCM archive, observes real controls at 3,600 clips and 18,001 gain points, reopens the project and checks every sample of a late stereo render. Use `npm run bench:scale-ui -- --seconds=90 --cycles=2` or `npm run bench:scale-ui -- --seconds=3600 --cycles=3`. Reuse only fixtures generated by this script. The hour archive measured 692,814,856 bytes. Reserve extra space for the temporary browser profile, cache and downloads.

| Chrome 150 measurement | 90 s before | 90 s after | 3,600 s after |
|---|---:|---:|---:|
| Fit song, ms | 824.8 | 88.7 | 88.4 |
| Open automation, ms | 2,004.3 | 386.7 | 386.1 |
| Elements with lane visible | 36,498 | 599 | 550 |
| Canvases | 3,604 | 5 | 5 |
| Buttons | 21,674 | 172 | 123 |

The dense overview draws compact clip rows and limits visible point controls. All underlying clips, points and selection indices remain addressable. The 14 scripted wheel actions on the hour build took 65.6–84.4 ms each including automation and two animation callbacks. These figures cannot establish input-to-photon latency. The initial hour import and durable publication took 19.180 s on index-DvjGLNl9.js. Reloads took 10.969, 10.970 and 10.969 s. Main-target backing storage after each reload measured 12,049,311, 12,049,311 and 12,049,312 bytes. These are V8 target counters and exclude browser-native allocations, workers, GPU memory, original media and disk usage.

The first hour run spent 18,042.8 ms rendering a 39,824-frame selection near the end because it rendered from the beginning. On the stateless PCM graph the renderer can start at the preceding absolute 16,384-output-frame boundary. The same checked selection took 292.4 ms, with zero mismatches. Active processors, instruments, modulation and VCA paths still establish their histories from the start. tests/render-seek.test.ts checks all four mix rates, reversed playback, automation and a delay tail from before the selection. Files include artifacts/dense-before1134.json, dense-after1137.json, dense-hour1137.json and hour-fast1144.json. Individual runs vary with hardware, storage and browser state.

### Moving curves and timeline response

`npm run bench:scale-ui -- --seconds=90 --cycles=1 --automation=moving --actions=48` adds independently varying gain and positive and negative power curves. The synthetic PCM also marks each absolute second so an incorrect whole-second seek cannot accidentally match a periodic block. The driver derives expected output directly from source samples, gain and power formulas. All 39,824 late stereo frames matched with a maximum absolute error of zero on the 12:17, 12:19, 12:20 and 12:21 UTC Chrome runs. Controls were read in headless Chrome while a separate integration suite was active. Render plus download time ranged from 278 ms to 2.31 s under that load.

The measurement starts at the actual browser wheel event timestamp, samples listener dispatch, scale label publication and the next two frame callbacks. The original 12:17 reference reached the next callback in 12.7 ms p95 after dispatch. Limiting stacked layers while retaining subpixel transients cost 19.3 and 18.9 ms on two reruns. The improved implementation uses a common source overview for contiguous subpixel slices with identical processing and retains every edit for hit testing and sound. In artifacts/motion-compact1221.json, p95 from dispatch to visible scale publication was 10.1 ms and to the next callback 10.3 ms. Including input dispatch, p95 was 43.1 ms. All 48 inputs had an updated scale by the first callback. The two-callback measurement and Playwright round trip remain separate from device or physical display latency.

### Post-continuity trace

The 12:55 UTC run of the same 300-second mixed-rate harness on Windows used the final engine changes for lookahead transitions, follower alignment, monitoring, held voices and streamed seeks. Chrome 150.0.7871.187 ran with GPU and isolation off at 48 kHz with 128-frame callbacks, 32 active 44.1 kHz tracks and 300 mixer edits. The callback profile in artifacts/final1254-mix.log covers 112,528 invocations. Wall p50/p95/p99/max were 0.767/0.946/1.048/1.639 ms, or 39.30% of the quantum at p99. CPU p99 was 1.030 ms. Every observed callback met its deadline. Audio time advanced 300.064 s during 300.055 s of wall time. Preparation took 165.3 ms. Source underruns, missing frames, processor faults and browser underruns were zero. Eight corrected timestamp readings were counted. Callback-to-callback display p95 was 18.0 ms and the harness input-to-next-frame p95 was 17.7 ms. This is a synthetic, muted output run. The 16+2 UI recording benchmark is separate.

### Tracking after multichannel integration

At 13:10 UTC a further standard-host tracking run on entry index-BFV6k2dP.js recorded 28,881,152 frames per channel. The measured interval lasted 600,999.87 ms, with 601 cycles of edits across 16 playback tracks and a monitored stereo input. Browser underruns, engine faults, missing frames, media underruns, interruptions, lost input clocks and recording gaps were all zero. The worklet reported 48 corrected clock readings. Of 35,918 display intervals, p50/p95/p99/max were 16.7/16.8/16.8/33.4 ms. Across 2,404 input observations, the corresponding values to the next animation callback were 11.9/20.2/28.0/29.9 ms. No Long Task entries were observed. Source file artifacts/final1254-ui.json. Several interaction refinements postdate this run, including direct wheel zoom.

### Writing continuous automation

The old reducer repeatedly scanned long tails of an alternating signal. The 18,000-point trial took 887.79 ms. The revised linear-segment reducer intersects admissible slopes, retaining hard steps and the two endpoints of each curved segment. The 18,000-point alternating trial took 0.41 ms in its first pass and 0.48 ms median over seven passes. No point was dropped. With 180,000 alternating points it took 5.27 ms median. A different 180,000-point moving signal retained 4,514 points with a maximum level error below 0.04 dB. Run `npx tsx scripts/automation-bench.ts`. The comparison uses only the reducer. Application cost also includes rendering, validation and storage.

On 2026-12-26, Chrome and Firefox each completed a 60-second latch pass during a separate integration test. The harness moved one fader 1,500 times while playing 16 stereo channels of generated PCM. Chrome retained 1,413 points, Firefox 1,278. The native sliders also coalesce moves that quantize to the same value. There were two audio plan publications and one history edit in each run. Chrome display p95 was 16.7 ms and input to callback p95 4.1 ms. Firefox gave 16.68 and 5.0 ms respectively. No engine faults, source underruns or gaps were recorded. The subsequent 3,264,000-frame stereo prints agreed with the independent calculation to 3.74 × 10⁻⁹ maximum absolute error after a fresh reload. Files include artifacts/chrome-write-60.json and artifacts/firefox-write-60.json.

```powershell
$env:MX_WRITE_SECONDS='60'
npx playwright test tests/e2e/writing-scale.spec.ts --project=chrome --project=firefox
Remove-Item Env:MX_WRITE_SECONDS
npm run bench:endurance -- --run=writes chrome firefox
```

## Reproduction

```powershell
npm run test:probe -- --project=chrome --project=msedge --project=firefox
npm run bench:dsp -- 16 32 64 128
npm run bench:hour
npx tsx scripts/storageBrowser.ts --scale
$env:MIXELRY_ENGINE_RUN='mix32'
$env:MIXELRY_ENGINE_SECONDS='300'
$env:MIXELRY_ENGINE_TRACE='1'
npx tsx scripts/engine-browser.ts chrome
Remove-Item Env:MIXELRY_ENGINE_TRACE, Env:MIXELRY_ENGINE_SECONDS, Env:MIXELRY_ENGINE_RUN
```

For the engine capture scenario, set the run name to tracking and seconds to 600. For high-density loads use mix64 or mix128 and 120 seconds. Keep long runs separate. Do not add traces to one result and compare it to an untraced result without labeling that difference.

[Audio and movie measurements](MEDIA.md), [storage limits](STORAGE.md), [score layout](SCORE.md), [spectral CPU/GPU measurements](ACCELERATION.md) and [local model inference](SEPARATION.md) have independent scope. GPU or numerical display evidence does not change playback deadlines. The scalar and SIMD Wasm EQ trials had no consistent full-job advantage over the optimized JS implementation. Stretch and codec Wasm are loaded outside the audio callback. Browser or OS discarding, interruptions and migration still require portable backups.

## Editing and monitoring on 2026-12-26

The section benchmark `npx tsx scripts/section-bench.ts` placed 1,536 clips in an arrangement of 73 channels, 6,144 clips and 33,858 automation events. The corrected tempo-map inverse handles nearly integral translated ramp boundaries. The move and copy on this Windows host took 120.7 and 71.9 ms respectively. Each of 286,218 stereo frames matched exactly. Maximum instantaneous tempo error was 1.14e−13 BPM. See artifacts/section1434.log. This is generated material with no user content.

`npm run test:elastic` uses 189 independent phase and level checks on a three-tone calibration with uncorrelated transient bursts. Native rates were 44.1, 48 and 96 kHz, pitch shifts −3.25, 0 and +2.75 semitones. Two timing anchors map the 3 s source into 3.55 s. The 15:10 run measured worst relative phase below 0.089°, level imbalance below 0.0095 dB and local tuning error below 2 cents. Every requested length was exact. The test enforces 0.25°, 0.05 dB, three cents and a minimum level ratio of 0.9. These checks do not assess perceived realism.

The same 48 kHz generated stereo calibration was stretched to 125% on the earlier and subsequent Chrome 150 preview builds. The test observed the first animation frame without a busy overlay or active pointer drag after pointer-up. It separately waited for browser save completion. Observations are single runs in isolated headless profiles on the development host. Parallel work can affect timings. Data are in artifacts/preview-studio-1354/{prior,extend1532}.json.

|Input|Old time until unblocked|Background version, first unblocked paint|Through local save|
|---|---:|---:|---:|
|2 s|101.8 ms|10.7 ms|342.5 ms|
|12 s|331.8 ms|10.5 ms|639.2 ms|
|60 s|1,388.4 ms|9.5 ms|1,856.2 ms|
|120 s|2,753.7 ms|9.7 ms|3,492.4 ms|

The timing change comes from immediate geometry and a pitch-preserving monitor while the high-quality calculation and save continue. Paint is distinct from audio callback time, persistence and hardware latency. See ENGINE.md for worklet measurements and limits. No timing comparison with desktop software was performed.

### Repeated edits and memory pressure

The application limits the resident PCM and waveform arrays for eligible original and rendered waves to a target of 192 MiB. Historical sources are the first candidates for on-demand reads. Instrument and convolution sources are protected across history. Very small files, certain encoded formats and protected sources can exceed the target. The worker probes used six almost-64 MiB sources for 131 MiB retained. A separate UI test kept the origin and six HQ edits, then restored, played, exported and sampled an earlier version. The panel read 160.7 MiB with three files paged before and after reload on both Chrome and Edge. Each run matched all 5,376,000 stereo frames as decoded Float32. See artifacts/resident1547.log and docs/TEST_REPORT.md for the opt-in command.

### Reproducing the stretch gesture

Run `npm run build`, then `npm run bench:stretch -- --browser=chrome --output=artifacts/stretch-latency.json`. The benchmark starts a loopback server, creates a new browser context per duration, imports an opposed-stereo calibration and operates the actual timeline. The first drag targets 125%, the second 150% and the third revisits 125%. The first unblocked paint, completed render indication and confirmation of the project save are reported separately. The first draft of the measurement script timed out because a TypeScript transform added a helper inside the page callback. The command uses Node 24’s native type stripping.

On build index-CelpdQeB, while other browser tests were running, the 120-second case measured 15.7 ms to the first interactive paint, 3.13 s to the finished audio and 4.11 s to the browser save. Reusing the matching local render measured 8 ms, 39.1 ms and 256.3 ms respectively. A changed source range invalidated reuse in the automated browser tests. Measurements are wall times on this machine. New projects and different browser sessions start with an empty recall table.

The timeline can build its exact waveform index from the same min/max pairs the media worker has already calculated for eligible native files. On a generated 60 s stereo buffer, preparing a new pyramid and calculating 900 pixel intervals fell from 12.35 to 1.12 ms median. At 120 s the medians were 23.0 and 0.67 ms. This isolated JavaScript measurement omits worker processing and browser painting. tests/waveform.test.ts compares both directions at every 256-frame boundary, an isolated pair of spikes and 5,000 other intervals. Only fully covered blocks use the overview. The partial edges still query individual source samples.

## Verified interactive build index--9zr7rHn.js

The 2026-12-26 17:19 production UI runs used the real cursor, local 48 kHz stereo calibration, fresh browser contexts, 1366 × 768 viewport and headless muted output. Other QA processes were active. These are individual runs, separate from the isolated sustained performance series. The data in artifacts/ui-stretch1719-chrome.json and ui-stretch1719-edge.json can be reproduced with `npm run bench:stretch -- --browser=chrome` or the msedge channel.

|Source|Chrome interactive|Edge interactive|Chrome quality finished|Edge quality finished|Chrome / Edge repeat ready|
|---|---:|---:|---:|---:|---:|
|2 s|17.8 ms|16.5 ms|178.5 ms|127.3 ms|39.8 / 17.3 ms|
|12 s|14.2 ms|14.1 ms|405.5 ms|437.3 ms|41.8 / 35.6 ms|
|60 s|15.1 ms|12.4 ms|1,725.6 ms|1,326.4 ms|36.1 / 31.8 ms|
|120 s|10.6 ms|11.2 ms|3,069.2 ms|3,137.8 ms|36.1 / 29.8 ms|

Interactive is the first unblocked animation callback after release. Quality finished is the first callback with no pending print indicator. Repeat ready uses an identical source range, duration, channel grouping and settings after another stretch. Neither browser showed the previous modal job panel during any of the 24 edits. The initial two-minute cases completed local persistence after 4.14 s in Chrome and 4.17 s in Edge. Audible preview and edit completion are different measurements.

Three additional studio-mode launches per Windows browser used `npm run bench:first -- --mode=studio --browser=chrome --runs=3` and msedge. All six sessions created sound in two explicit interactions and independently decoded a 96,000-frame mix. See artifacts/first-use-studio-chrome.json and first-use-studio-msedge.json. The test-only bus probe on both base paths reported first non-silence after 7.0–19.7 ms for a warm context and prefetched graph. This excludes device and interface latency.

## Short cuts and keyboard response

The production autosave fixture has 24 audio tracks, 2,304 clips, 7,680 automation points and one synthetic source with 192 revisions at import. It performs 48 fader edits, waiting for each save to complete. The test reopens the project, checks undo and redo, checks both portable layouts and restores a bulk backup. Each cut is 1,900 frames at 92 pixels per second or about 3.64 CSS pixels. The figures below are from concurrent functional tests on the Windows host. Driver and audio latency are outside their scope.

In the Windows WebKit comparison, the original layout used 768 visible clip buttons and 771 canvases across the screen. The overview used 829 DOM elements and 11 canvases, down from 4,661 elements. With direct native slider lookup and tracing disabled, p95 frame intervals improved from 141 to 17 ms, the maximum from 162 to 27 ms and p95 keyboard-to-animation callback from 18 to 11 ms. The same overview using role-based locators measured 17 ms p95, compared with 142 ms for an experiment caching individual timeline rows. See artifacts/design1845-plain-fast.log, design1845-memo.log, design1845-dense.log and design1845-dense-fast.log. The pilot grouped rows under 15 px. The integrated rule is deliberately narrower. It applies at 64 or more visible cuts when every clip is less than 8 px wide, where normal body drag already takes precedence over trimming. Existing continuous overview handling is unchanged.

The integrated run used Playwright's default retained-on-failure trace policy at /mixelry/. All four runs passed in artifacts/dense1853.log. Use `$env:MX_STORAGE_DENSE_UI='1'` followed by `npx playwright test tests/e2e/storage-dense.spec.ts` for this workload.

| Browser | Keyboard to frame p95 | Frame interval p95 | Worker save p50 / p95 | Slowest save |
|---|---:|---:|---:|---:|
| Chrome | 16.3 ms | 16.8 ms | 38 / 54.8 ms | 65.4 ms |
| Edge | 15.8 ms | 16.8 ms | 38 / 47.2 ms | 55.9 ms |
| Firefox | 16 ms | 16.68 ms | 213 / 1,982 ms | 2,049 ms |
| Windows WebKit | 13 ms | 22 ms | 57 / 82 ms | 108 ms |

The browser save timer covers worker message dispatch through receipt of the response, excluding the 220 ms edit debounce. A second Firefox run with instrumented storage, no trace and direct slider lookup identified a 1,853 ms interval between completing the requests and the browser's completion notification in the first maintenance lease transaction of one edit. The same run took 80 ms median and 410 ms p95 overall. See artifacts/fflat1857.log. This is separate from audio scheduling and the animation callback. No timing check was relaxed.

Two further Firefox runs tested a temporary in-memory build change limited to maintenance-only lease transactions. This moved the delay to the next strict project write. At p95 those builds took 2,011 and 1,929 ms, compared with 410 and 1,895 ms in the two unmodified instrumented runs under varying host load. The change was rejected. Every write transaction retains the original strict durability request. See artifacts/coord1859.log, baseline1859B.log and coord1859B.log. The autosave interruption test in zoom-snap.spec.ts explicitly holds publication twice, with the user still making precise edits and saving a portable copy.

## Reopening a long recording

The 19:41 UTC Chrome diagnostic alternated four sessions in the order original, candidate, candidate, original. Each used a 230,400,708-byte 48 kHz Float32 test file with a generated stereo region near the end. The candidate carried the result of the storage worker's completed full-file verification to the decoder once for the same Blob. Every session separately verified three independently decoded prints, including a reload on a second origin and undo of the final cut.

| Windows Chrome | First profile reopen | Second profile reopen | Restore portable history |
|---|---:|---:|---:|
| Original 1 | 4,907 ms | 4,900 ms | 7,516 ms |
| Candidate 1 | 2,887 ms | 3,065 ms | 7,725 ms |
| Candidate 2 | 3,079 ms | 3,073 ms | 6,930 ms |
| Original 2 | 5,329 ms | 4,481 ms | 8,349 ms |

The four reopen readings for each method have medians of 4,903.5 ms and 3,069 ms respectively. That is a 37.4% reduction in this experiment. The timing starts at the first observation of the opening state, excluding initial navigation and rounding up to the next 200 ms poll. The separate restore timing includes creating the new local copy and is less consistent. Functional test suites were active concurrently. See artifacts/again1941-{base1,trial1,trial2,base2}.json, plus the independent byte-corruption tests described in STORAGE.md. The repeatable `npm run bench:transfer` script measures from the start of navigation or the triggering edit, so its timings are separate from these diagnostic numbers.

### Full RF64 studio transfer

The revised production build index-C5ktJEvl.js ran on the same Windows 10 Balanced host. The commands below use new temporary profiles, no microphone access and a browser-native writable destination in place of the operating system chooser. Each run closes the first profile and removes the generated original before the second profile's final reload.

```powershell
npm run bench:transfer -- --browser=chrome --rf64
npm run bench:transfer -- --browser=msedge --rf64
```

The source has 536,887,296 stereo Float32 frames at 48 kHz, a checked 64-bit Broadcast Wave timestamp and a 742-byte header. The file is 4,295,099,110 bytes. It contains a coded region near the end with the rest sparse. Both browsers wrote the full 4,295,102,642-byte project, with the same original hash as Node's independent calculation and all three revisions. The project cut at frame 536,870,851 is just beyond the 4 GiB boundary. Fit song displays both sides. The first export, a fresh-origin export with the source profile gone and an export after Undo all matched 164,584 decoded sample bytes exactly.

|Operation|Chrome 150.0.7871.187|Edge 159.0.4402.78|
|---|---:|---:|
|Import through durable save|111.071 s|102.242 s|
|Split through durable save|383 ms|262 ms|
|Reload with local media|46.893 s|53.288 s|
|Save full history to native writable|61.965 s|68.371 s|
|Import history on a new origin|101.219 s|105.136 s|
|Reload after deleting original|56.127 s|57.933 s|
|Undo through durable save|268 ms|574 ms|
|Three end-region renders through independent verification|0.405–1.042 s|0.868–1.276 s|

These functional transfer runs overlapped other browser checks. Before the redundant digest pass was removed, Chrome took 86.286 and 89.781 seconds in the analogous reopen stages in artifacts/rf1933-chrome.json. The earlier pilot began its timer after navigation and used a two-byte longer title header. Compare the measurements as observed workloads. No claim is made about another machine or the speed of physical file pickers. Current reports are artifacts/bound1949-chrome.json and bound1949-msedge.json. The test removes only its own scratch source and temporary profiles.

### Full-length RF64 mixdown

This run exercises the entire renderer and encoder, separately from storing an original and exporting short selections. The mix has 8,193 clips. Its single immutable calibration source contains 65,536 Float32 frames of different deterministic channel codes. There are 8,192 consecutive copies plus a 16,384-frame ending. No dither, effects, normalization or tail were enabled. The UI correctly recommended direct saving and disabled the in-memory download. Both runs cancelled the first attempt after 2.5 seconds and verified all 17 existing target bytes survived. The second render wrote directly to the temporary browser profile's native file stream. Only the operating system chooser was substituted.

| Browser | Save to report | Effective rate | Output bytes | Independently decoded stereo frames |
|---|---:|---:|---:|---:|
| Chrome 150.0.7871.187 | 184.186 s | 60.73× | 4,295,098,498 | 536,887,296 |
| Edge 159.0.4402.78 | 196.718 s | 56.86× | 4,295,098,498 | 536,887,296 |

These are measured elapsed times with concurrent functional tests on the Windows host. The program duration was 3 hours, 6 minutes and 25.152 seconds. In each case the RF64 sentinel, ds64 file length, uncompressed data length and frame count agreed with the actual file. FFprobe confirmed 48 kHz, stereo, Float32 and the full frame length. FFmpeg decoded the entire payload independently. Its SHA-256 was 4ade365aac573b4f5406c22340ed8359728ee2d7300734c854507ea098196a8d, identical to the reference generated before export in Node. This measures deterministic, unity-gain direct output, with no physical audio interface involved.

The local diagnostic is in artifacts/preview-studio-1354/rf-render.ts. With the reviewed build running on 4178, use `npx tsx artifacts/preview-studio-1354/rf-render.ts local-large-chrome --large`, then change the label and add `--edge`. Results are in artifacts/direct2015-chrome.json and direct2019-msedge.json. The browser-managed temporary profiles and downloads are discarded, leaving the measurements. This additional diagnostic is separate from the redistributable source kit.

## Isolated stretch timing for the 00:12 build on December 27

The entry index-BztxmbAd.js was measured with the production UI, with no other verification browser running. Each row used a new context. A Ctrl edge set a generated stereo calibration clip to 125%, then 150%, then returned to the first length. The interactive time is the first unblocked animation callback after releasing the edge. Quality time is when the completed print replaces the preview. Neither includes the physical speaker's delay. Recall reuses the matching print from this session.

| Source | Chrome interactive | Edge interactive | Chrome quality | Edge quality | Chrome / Edge recall |
|---|---:|---:|---:|---:|---:|
| 2 s | 11.0 ms | 10.2 ms | 108.2 ms | 107.3 ms | 26.0 / 26.9 ms |
| 12 s | 8.6 ms | 11.2 ms | 328.1 ms | 310.5 ms | 26.7 / 25.9 ms |
| 60 s | 8.9 ms | 9.5 ms | 1,295.8 ms | 1,260.0 ms | 39.9 / 22.5 ms |
| 120 s | 10.1 ms | 10.0 ms | 2,627.7 ms | 2,595.4 ms | 25.1 / 24.2 ms |
| 180 s | 8.7 ms | 8.7 ms | 3,978.6 ms | 3,928.0 ms | 25.0 / 36.9 ms |

The 30 real edge edits showed no modal overlay. See artifacts/studio0014-stretchChrome.json and studio0014-stretchEdge.json for save completion, slowest frame, subsequent duration and environment details. Repeat with `npm run bench:stretch -- --browser=chrome --seconds=2,12,60,120,180` and msedge.

### December 27 worklet traces and tracking

The serial jobs in artifacts/studio0014-timeline.log ran with the other test browsers closed. Use Node 24, Chrome 150.0.7871.187, hardware graphics disabled in the harness, single-origin plain HTTP under /mixelry/, no cross-origin isolation and a muted browser destination. Platform details are in artifacts/windows-1950.json. The system power plan was Balanced on the Ryzen 9 3900X. These worklet tests build the engine from source. The end-to-end UI runs separately identify the studio bundle.

```powershell
npm run bench:endurance -- --run=mix32 --seconds=300 --trace chrome
npm run bench:endurance -- --run=src32 --seconds=300 --trace chrome
npm run bench:endurance -- --run=tracking --seconds=600 chrome
npm run bench:endurance -- --run=mix64 --seconds=120 chrome
npm run bench:endurance -- --run=mix128 --seconds=120 chrome
```

The two 32-track runs use 128-frame quanta at 48 kHz, a 2.667 ms callback budget. Each included four EQ bands per stereo channel, eight compressors, two delay returns, moving gain automation, continuous pan/zoom drawing and 300 live edits. The table reports elapsed wall time per measured AudioWorkletProcessor::Process event.

| Input | Callbacks | p50 | p95 | p99 | Maximum | p99 share | Misses | Output underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 48 kHz | 112,524 | 0.346 ms | 0.511 ms | 0.609 ms | 1.117 ms | 22.84% | 0 | 0 |
| 44.1 kHz | 112,528 | 0.774 ms | 1.005 ms | 1.140 ms | 1.646 ms | 42.75% | 0 | 0 |

Both p99 values met the 60% target. P95 frame intervals were 17.9 and 18.0 ms. P95 edit-to-next-frame proxies were 18.0 and 17.9 ms. The mixed-rate run processed 461,041,664 source frames through the SIMD path. The raw clock counters included two and eight paired one-quantum label changes, all corrected. There were no missing source frames, engine underruns or reported faults. See studio0014-mix32.log and studio0014-src32.log.

The 600.067-second quadrature capture ran 16 playback tracks, two generated input channels, monitoring and 600 edits. All 28,803,200 frames per channel reached the journal and finalized WAV, across 7,033 blocks. There were no phase breaks, per-channel value errors, capture gaps, input-clock loss, engine or browser underruns. All 112 timestamp adjustments were corrected. At least ten buffers remained free, and maximum journal depth was one. Write times were p50 1.2 ms, p95 2.8 ms, p99 3.8 ms and maximum 7.1 ms. The journal runs asynchronously. P95 screen and edit intervals were 17.9 and 18.0 ms. See studio0014-tracking.log.

The 64-track stress passed 120 seconds and 120 edits with no reported browser underruns. The initial 128-track run had one reported 10.02 ms output underrun in Chrome's first reporting interval at 1.013 s. Engine counters reported no source gaps, faults, missed PCM or interruptions. The browser counter is independently important, so this run is recorded as a failed stress test in studio0014-mix128.log. The stress signal intentionally correlates the tracks and peaked at 1.318 linear. The run used muted virtual output.

### Studio recording and edit response

The production UI benchmarks at 00:39 and 01:03 UTC used entry index-BztxmbAd.js, sixteen active stereo tracks and a two-channel, browser-file-backed input with monitoring enabled. The input reported 44.1 kHz. The project and captured output were 48 kHz. Both browsers reported a complete streamed take, no input clipping, zero storage gaps, zero engine and browser underruns, zero lost input frames and no long tasks during the measured interval.

| Metric | Chrome 150 /mixelry/ | Edge 159 / |
|---|---:|---:|
| Boot | 284.5 ms | 281.7 ms |
| Import to waveform | 799.4 ms | 805.9 ms |
| Additional save | 30.6 ms | 4.8 ms |
| Reopen | 907.9 ms | 892.5 ms |
| Play command to active meter | 72.9 ms | 59.0 ms |
| Sustained time | 600.000 s | 601.000 s |
| Timeline edits | 600 | 601 |
| Saved frames per channel | 28,833,024 | 28,881,664 |
| Screen p50 / p95 / p99 / max | 16.7 / 16.8 / 16.8 / 33.5 ms | 16.7 / 16.8 / 16.8 / 33.5 ms |
| Input p50 / p95 / p99 / max | 11.8 / 21.5 / 29.1 / 34.2 ms | 12.0 / 21.7 / 29.1 / 34.3 ms |
| Corrected clock readings | 70 of 70 | 6 of 6 |

The captured take begins slightly before the timed edits. The 2,400 and 2,404 event latencies end at the next animation callback. Physical monitor and interface latency are outside these measurements. See studio0014-ui.json and studio0014-edgeUi.json. The separate five-minute Edge 32-track trace had 112,524 measured callbacks. Median, p95, p99 and maximum were 0.337, 0.477, 0.558 and 1.083 ms. P99 used 20.93% of the 2.667 ms budget. There were no deadline misses or output underruns.

The 60-second production latch test on each of Chrome, Edge and Firefox delivered 1,500 movements, retained one undoable edit, used two graph plans and matched the expected curve within 6.47e−9 absolute sample error after reload. The one-hour 692,909,382-byte production UI case opened 3,600 clips and 18,001 moving gain points in 14.659 s. Three reloads took 6.954, 6.484 and 6.954 s. Sampled V8 backing storage stayed within one byte of 12,178,259 at those checkpoints. This figure covers only the sampled V8 backing stores in the tested page. All 48 wheel movements updated the scale by the first callback, with p95 at 41.0 ms from initial event time and 8.9 ms from dispatch. Seek took 116.9 ms. All 39,824 stereo frames from a late selection matched with zero peak error. Export took 254.4 ms. See studio0014-write.log and studio0014-hour.json.

The standalone Chrome dense autosave case timed out while waiting on edit 27 in studio0014-dense.log. The trace recorded the new −2.7 dB value with the correct slider still focused, then a 16.256-second gap between captured browser frames. It showed the saved status when the trace resumed. The test's 12-second bound was exceeded and the trace alone cannot establish where that time was spent. The original result is retained. In the same run Edge, Firefox and WebKit passed all 48 changes and backup checks. Their p95 worker times were 43.7, 1,912 and 50 ms. P95 frame intervals were 16.70, 16.68 and 17.00 ms respectively.

### High-density retest after the gain-curve change

The repeated comparison is documented under [gain-curve timing](ENGINE.md#december-27-gain-curve-timing). The revised code concentrates part of the interpolation table near the sharp endpoint and initializes transitions during the existing silent warm-up. It preserves the current 48-block warm-up length. The short diagnostic sweep of 5,412,000 gain positions produced the same rounded Float32 values as the previous implementation.

The two-minute 128-track runs below used the actual revised engine with a fresh browser for each and one live edit per second. Native callback traces include the first second. Both used 128 frames at 48 kHz.

|Browser|Prepare|Callbacks|Wall p50|p95|p99|Maximum|Over 2.667 ms|Output underruns|
|---|---:|---:|---:|---:|---:|---:|---:|---:|
|Chrome|237.7 ms|45,027|1.371 ms|1.628 ms|1.830 ms|2.960 ms|2|0|
|Edge|239.4 ms|45,023|1.442 ms|1.832 ms|2.043 ms|2.979 ms|2|0|

Neither run had missing source frames, faults, engine underruns or reported browser underruns. P95 drawing intervals were 18.0 and 17.9 ms, with edit-to-frame proxies of 17.7 and 17.8 ms. P99 used 68.63% and 76.61% of the callback window. The 60% goal applies to the 32-track load. At this higher stress level some calls still exceeded their window. These results do not guarantee glitch-free physical playback. For projects with similarly high processor use, freeze demanding parts and review the audio diagnostics. See artifacts/gain0124-{chrome,msedge}.log.

## Dense saves in the current five-browser run

The application entry was index-C1ygRNXY.js. This comparison uses the 01:59 archive and the identical runtime in the 02:51 package. Five independent tests ran with overlapping times on the Windows workstation. The browser projects used generated data, the ordinary transport path and no WebGPU or isolation. For each browser, the first measurement comes from the independent source build under / and the second from the extracted /mixelry/ site. Numbers are p95 milliseconds from 48 changes per run.

| Browser | Worker response, root / subpath | Keyboard to next frame | Frame interval |
|---|---:|---:|---:|
| Chrome 150.0.7871.187 | 79.8 / 57.7 | 17.2 / 17.4 | 16.8 / 16.7 |
| Edge 159.0.4402.78 | 74.5 / 81.0 | 16.5 / 16.5 | 16.8 / 16.8 |
| Chromium 161.0.8219.4 | 67.7 / 68.9 | 16.5 / 17.1 | 16.8 / 16.8 |
| Firefox 162.0.1 | 2,255 / 1,966 | 29 / 21 | 16.68 / 16.68 |
| Windows WebKit 27.2 | 232 / 128 | 18 / 16 | 30 / 27 |

All 480 edits completed with the original per-save limit. Each project had 2,304 clips and 7,680 automation points across 24 tracks. Every run validated reopening, Undo, Redo, two archive layouts and restoring a backup. No long task was reported in the three Chromium-based projects during the measured changes. The other two engines provided no long-task figures. Firefox's strict storage latency remains high while input responds in a separate thread. Windows WebKit exceeded the 20 ms display target in this workload. The earlier isolated Chrome pause remains unexplained. See per-browser data (`artifacts/verified-0159/workflows.json`).

## Linked stretch and immediate trim on four stereo tracks

The December 27 run opened the production studio at port 4178 in a separate muted profile. It imported four 64-second 48 kHz stereo WAVs. Each carried filtered calibration noise with a different known delay and an inverted right channel. The test trimmed eight seconds from each end of every track and dragged one right edge with **Ctrl+Shift**. The 48-second selection became 60 seconds. While the high-quality calculation ran, two ordinary drags exposed four more seconds on each side. Each elapsed time in the first three rows ends on the first available animation frame after pointer release.

| Observation | Chrome 150 | Edge 159 |
|---|---:|---:|
| Shared stretch to 125% | 12.8 ms | 15.1 ms |
| Pull left edge outward | 4.7 ms | 3.4 ms |
| Pull right edge outward | 3.8 ms | 3.3 ms |
| Time of left / right gesture after stretch | 147.1 / 282.4 ms | 148.6 / 283.4 ms |
| All three prints finished after initial stretch | 6.487 s | 6.017 s |
| Final project save after initial stretch | 7.736 s | 7.285 s |
| Frame interval p95 / maximum | 17.9 / 25.2 ms | 17.9 / 31.2 ms |
| Modal overlays observed | 0 | 0 |

The UI exposed all four updated bounds on each drag and accepted independent Undo and Redo for each gesture. The test reloaded, downloaded a full-history 344,087,219-byte file, unpacked it and decoded the earlier and extended audio with FFmpeg. Each of the four final clips has 3,264,000 stereo frames. Every one of the original 2,880,000 stretched stereo frames per clip survived exactly. Both sides of each join also matched the corresponding samples in the original source. Right-channel polarity was preserved throughout. The four peaks in the delay search stayed at 0, 3, 8 and 13 samples with correlations of at least 0.9999777.

To repeat against the local preview, run `npx tsx artifacts/preview-studio-1354/multi-edge.ts chrome 64 artifacts/repeat-joined.json`. Change chrome to msedge for Edge. These are individual measurements at 1600 × 990 with GPU acceleration disabled. The timing covers editing availability. Converter latency and listening quality need separate tests. See Chrome measurements (`artifacts/release0302-jointChrome.json`) and Edge measurements (`artifacts/release0302-jointEdge.json`).

## Single-clip timing on the review package

The 03:09 UTC runs used the same production application as the four-track test and a fresh 1366 × 768 browser context for each source length. No other verification browser ran. Each case used a 48 kHz opposed-stereo calibration clip, a Ctrl edge gesture to 125%, a second gesture to 150%, then a return to 125%. All 30 gestures finished without a modal overlay.

| Length | Chrome editable | Edge editable | Chrome final audio | Edge final audio | Return to 125%, Chrome / Edge |
|---|---:|---:|---:|---:|---:|
| 2 s | 10.1 ms | 8.8 ms | 92.8 ms | 108.9 ms | 27.1 / 27.3 ms |
| 12 s | 9.1 ms | 9.2 ms | 323.4 ms | 309.4 ms | 25.8 / 26.2 ms |
| 60 s | 8.4 ms | 8.4 ms | 1,265.1 ms | 1,231.3 ms | 24.7 / 25.1 ms |
| 120 s | 8.9 ms | 10.3 ms | 2,575.7 ms | 2,516.5 ms | 26.1 / 26.4 ms |
| 180 s | 9.7 ms | 9.3 ms | 3,924.9 ms | 3,793.1 ms | 24.3 / 25.9 ms |

Editable time ends on the first animation callback without a modal or active drag. The pitch-preserving monitor can be replaced only when the final audio is complete. The portable save and mixdown actions wait for those final samples. For a 120-second source the browser save finished at 3.356 s in Chrome and 3.309 s in Edge. Returning to a previous duration reuses the matching print when it is still available. See Chrome (`artifacts/release0302-stretchChrome.json`) and Edge (`artifacts/release0302-stretchEdge.json`) for all measured timestamps. Reproduce with `npm run bench:stretch -- --browser=chrome --seconds=2,12,60,120,180` or substitute msedge.

## Isolated playback and recording on the review build

The December 27 run began at 03:01:50 UTC after all other test browsers exited. The host and virtual audio configuration are the same as at the beginning of this document. The clock is 48 kHz with 128-frame blocks. Neither path used cross-origin isolation. Browser versions were Chrome 150.0.7871.187 and Edge 159.0.4402.78. The engine benchmarks build the worklet from the reviewed source. The two end-to-end studio runs use index-C1ygRNXY.js from the shipped site. Raw measurements are in artifacts/release0302-*. The run list and timestamps are in the sequence log (`artifacts/release0302-timeline.log`).

### Five-minute 32-track mixes

Each mix had four active EQ bands per track, eight compressors, two returns, moving automation, zooming and scrolling, plus 300 edits. The native trace captured 112,524 worklet callbacks per run. The table gives elapsed wall time for AudioWorkletProcessor::Process. The callback window was 2.667 ms. The 60% engineering target applies to p99 at this load.

| Input | Prepare | p50 | p95 | p99 | Maximum | p99 share | Missed deadlines | Output underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Chrome, 48 kHz | 149.1 ms | 0.356 ms | 0.459 ms | 0.515 ms | 2.512 ms | 19.31% | 0 | 0 |
| Edge, 48 kHz | 144.8 ms | 0.354 ms | 0.456 ms | 0.513 ms | 1.212 ms | 19.24% | 0 | 0 |
| Chrome, 44.1 kHz | 164.2 ms | 0.779 ms | 0.935 ms | 1.048 ms | 1.476 ms | 39.30% | 0 | 0 |

The mixed-rate run processed 461,053,952 frames through the SIMD resampler. All runs reported zero missing frames, engine underruns, processor faults and interruptions. There were eight, four and four corrected clock observations respectively. At p95, display intervals were 18.2, 18.1 and 18.2 ms. The edit-to-frame proxy measured 18.1, 18.0 and 18.1 ms. These values describe a virtual browser sink. The isolated 64-track Chrome playback ran for 120.05 s with 120 edits, 18.0 ms p95 frame intervals and no reported underruns. That run did not record per-callback time. See release0302-mix32.log, release0302-edge32.log, release0302-src32.log and release0302-mix64.log.

### Ten minutes of editing and recording

Each fresh studio instance played sixteen tracks with active meters and monitored a two-channel, file-backed virtual microphone. The browser reported its input at 44.1 kHz. The worklet received and stored the project recording at 48 kHz. Monitoring was enabled. Automatic gain, echo cancellation and noise suppression were reported off. Each input took the ordinary message-transfer path. The capture includes a short lead before timing the 600 edits. All quantities in the latency rows are milliseconds.

| Observation | Chrome at /mixelry/ | Edge at / |
|---|---:|---:|
| Boot | 242.1 | 252.3 |
| Import to waveform | 797.3 | 796.7 |
| Additional save | 4.5 | 5.1 |
| Reload | 889.3 | 892.2 |
| Play click to active meter | 74.0 | 59.8 |
| Saved frames per channel | 28,833,024 | 28,833,152 |
| Frame interval p50 / p95 / p99 / max | 16.7 / 16.8 / 16.8 / 33.5 | 16.7 / 16.8 / 16.8 / 33.5 |
| Input to animation callback p50 / p95 / p99 / max | 12.2 / 20.8 / 28.3 / 31.9 | 11.9 / 19.9 / 26.8 / 28.4 |
| Reported mean virtual output latency | 42.992 | 47.000 |
| Corrected clock readings | 56 of 56 | 20 of 20 |

Both recordings were complete and marked written to browser storage. Neither run reported a long task, audio underrun, input clock loss, missing frame, storage gap, clipped take, interruption or processor error. Each run measured 2,400 input events. Input latency ends at the next animation callback. Physical driver, converter and monitor latency require separate measurement. See the Chrome data (`artifacts/release0302-ui.json`) and Edge data (`artifacts/release0302-edgeUi.json`).

```powershell
npm run bench:endurance -- --run=mix32 --seconds=300 --trace chrome
npm run bench:endurance -- --run=mix32 --seconds=300 --trace msedge
npm run bench:endurance -- --run=src32 --seconds=300 --trace chrome
npm run bench -- --browser=chrome --record --seconds=600 --tracks=16 --output=artifacts/repeat-ui.json
npm run bench -- --browser=msedge --record --seconds=600 --tracks=16 --path=/ --output=artifacts/repeat-edge-ui.json
```

### Independent sample-by-sample recording check

The ten-minute Chrome engine check at 03:48 used two generated quadrature channels, sixteen backing tracks, monitoring and 600 edits. It recorded, committed and finalized exactly 28,802,688 frames per channel in 7,032 packets. Every sample matched the expected value. The test found no phase breaks, input-clock loss, missing source frames, recording or journal gaps, engine underruns or output underruns. All 68 clock observations were corrected. At least ten buffers were available throughout, and the largest disk queue depth was one. Asynchronous writes took 1.2 ms at p50, 2.7 ms at p95, 3.5 ms at p99 and 6.3 ms at maximum. Display and edit-to-frame p95 were 18.1 and 18.0 ms. This signal check used a separate generated input and time window from the two studio UI captures, hence the different frame count. Run `npm run bench:endurance -- --run=tracking --seconds=600 chrome`. See the independent recording log (`artifacts/release0302-tracking.log`).

### Sixty seconds of fader automation

Each browser sent 1,500 pointer movements to one fader while sixteen channels were active. The test saved a single write pass, reopened the project and independently compared the decoded Float32 mix with its automation curve. There were two graph plans per run. The input measurement runs from the input event to the next animation callback. See the pointer gesture and sample comparison in tests/e2e/writing-scale.spec.ts and the run log (`artifacts/release0302-write.log`).

| Browser | Retained points | p95 screen interval | p95 input time | Maximum absolute sample error |
|---|---:|---:|---:|---:|
| Chrome | 1,419 | 16.7 ms | 3.6 ms | 6.99e−9 |
| Edge | 1,413 | 16.7 ms | 3.3 ms | 5.87e−9 |
| Firefox | 1,296 | 16.68 ms | 4.0 ms | 3.74e−9 |

### One-hour project with moving automation

A fresh muted Chrome profile at /mixelry/ opened the 692,909,382-byte test project in 14.678 s. The project contained 3,600 clips and 18,001 automation points. Three reloads took 6.485, 6.455 and 6.970 s. The sampled page's V8 backing stores measured 12,179,684, 12,179,685 and 12,179,686 bytes respectively. These readings cannot account for the browser's other processes, operating-system file cache or total committed memory.

Fitting the timeline took 87.4 ms, opening the lane took 869.9 ms and seeking to the final second took 118.7 ms. All 48 wheel events updated the scale by the first animation callback. Event-to-scale p95 was 41.7 ms, including browser dispatch. After dispatch, the scale changed in 8.5 ms at p95. The 39,824-frame selection ended 17 frames before the end of the hour. All decoded stereo samples matched the independently evaluated curve and source, with zero peak error. The first render request through the completed download took 1,288.2 ms. This includes click dispatch and the browser download. See the one-hour measurement (`artifacts/release0302-hour.json`).

Two fresh repeats of the same 3,600-clip project opened in 14.666 and 14.659 s. All six additional reloads were between 6.953 and 6.971 s. Each of the 96 wheel events updated by the next callback and each late selection matched the reference with zero peak error. End-to-end render-and-save times were 1,693.8 and 259.0 ms. This spread is important for short selections. The first three timings did not instrument individual phases. See repeat A (`artifacts/proof0411a.json`) and repeat B (`artifacts/proof0411b.json`).

A follow-up measured six successive renders of the same 39,824-frame selection in a fresh Chrome profile. From the observed click to posting the worker request took 16.3–18.1 ms. The worker returned its result in 90.7–108.8 ms including message transfer, and the page dispatched the download 0.3–0.7 ms later. Browser download completion and Playwright's save to disk took 51.2–372.7 ms after the download event. Request through completed file took 192.5–509.5 ms total including click dispatch. The file-save phase accounts for most of the variation within these six runs. The 1,693.8 ms outlier in the earlier run was not reproduced with phase timing, so its cause is unknown.

All six audio payloads matched and the independent decoder check returned zero peak error. See phase timestamps (`artifacts/export0416-phases.json`) and the reference comparison (`artifacts/export0416.json`). Earlier diagnostic attempts attached an extra worker listener after the application handler, which could timestamp the reply after download dispatch. The incorrect sequence failed the ordering check. Those phase estimates are excluded. The final diagnostic timestamps the reply immediately before passing it to the unchanged application handler and asserts the full event order. The shipped studio contains no instrumentation from this experiment.

```powershell
npx tsx artifacts/preview-studio-1354/measure-export.ts --seconds=3600 --cycles=3 --automation=moving --actions=48 --label=repeat-phases
```

```powershell
$env:MX_WRITE_SECONDS='60'
npx playwright test tests/e2e/writing-scale.spec.ts --project=chrome --project=msedge --project=firefox
Remove-Item Env:MX_WRITE_SECONDS
npm run bench:scale-ui -- --seconds=3600 --cycles=3 --automation=moving --actions=48 --label=repeat-hour
```

### Final 64- and 128-track stress traces

These two-minute runs used the reviewed engine on the same Windows host. Each ran alone with 120 live edits at 48 kHz. Callback measurements include startup. Prepare and callback durations are in milliseconds. The deadline was 2.667 ms. The miss count is the number of callbacks longer than this window. A browser-reported underrun is a separate observation.

| Browser | Tracks | Prepare | Callbacks | p50 | p95 | p99 | Maximum | p99 share | Misses | Output underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Chrome | 64 | 167.9 | 45,023 | 0.685 | 0.858 | 0.963 | 1.641 | 36.11% | 0 | 0 |
| Edge | 64 | 169.4 | 45,023 | 0.683 | 0.836 | 0.931 | 1.514 | 34.91% | 0 | 0 |
| Chrome | 128 | 232.9 | 45,027 | 1.421 | 1.791 | 2.001 | 2.708 | 75.04% | 1 | 0 |
| Edge | 128 | 218.5 | 45,027 | 1.367 | 1.605 | 1.807 | 2.821 | 67.76% | 2 | 0 |

At 64 tracks neither browser missed a deadline. At 128 tracks the two traces had three callbacks over budget in 90,054 total callbacks. None of the four runs reported output or engine underruns, processor faults or missing frames. Every clock discrepancy was paired with a correction. The p95 screen intervals were 17.9–18.2 ms, with edit-to-frame proxies of 17.9–18.1 ms. At 128 tracks the summed test signal peaked at 1.318 in float before device conversion. This intentionally dense mix tests the available computation. Reduce gain before any listening comparison. Freeze or print demanding parts when the diagnostics show pressure.

See the trace run list (`artifacts/stress0403-timeline.log`), Chrome 64 (`artifacts/stress0403-trace64.log`), Edge 64 (`artifacts/stress0403-traceEdge64.log`), Chrome 128 (`artifacts/stress0403-trace128.log`) and Edge 128 (`artifacts/stress0403-traceEdge128.log`). Use `npm run bench:endurance -- --run=mix64 --seconds=120 --trace chrome`. Substitute mix128 or msedge for the other runs.

## 27 December 2026 · Professional workflows

The current local review is `6bd6d1dca3cd38c8`, entry `index-DmhUdotm.js`. The site ran on Windows 10 Pro 10.0.19045, Ryzen 9 3900X with 12 cores and 24 logical processors, 34,279,997,440 bytes of RAM and Windows Balanced power. The host reported a GeForce GTX 1080 and an RTX 3080. Node was 24.15.0. The non-isolated baseline disabled WebGPU, used generated test signals and simulated audio devices, and ran on the local loopback server. Results below describe this host. None is a measurement of audio converters or physical headphone delay.

### Play response and stretch handoff

The observation build captured 48 kHz stereo in a 128-frame AudioWorklet downstream from the live mixer. It used a mixed-rate WAV and FLAC, an equalizer and a curved fader ride. The delay starts at the warm Play action and ends at receipt of a message from the live bus. These are single observations per address with two browser test workers. The production build excludes this test code. The result measures a software path.

| Browser | /mixelry/ | / | Maximum sample difference from decoded float export |
|---|---:|---:|---:|
| Chrome 150.0.7871.187 | 12.4 ms | 8.7 ms | 0 |
| Edge 159.0.4402.78 | 9.9 ms | 12.2 ms | 0 |
| Firefox 162.0.1 | 10.0 ms | 8.0 ms | 0 |

The six playing stretch checks found zero unexpected silent runs and zero final sample difference. In the production UI, stretching a 440 Hz signal to 150% retained a measured 440.00038 Hz in both Chrome and Edge. The two microphone channels retained the 13-frame delay and measured correlation of 0.999979. Trims and successive handle extensions preserved the retained interval at 44.1, 48 and 96 kHz, including a reversed recording with a fractional offset.

See `artifacts/improvements/proof-clean-i-audio-io-a/probe.log` and `artifacts/improvements/proof-clean-i-focused-a/selection.log`. Reproduce the observation with `npm run test:probe -- --project=chrome --project=msedge --project=firefox --workers=2`.

### Repeat delivery

A change to a single phrase in a 17-file job affected seven WAV files, including the vocal-keyed bus and shared return. The previous comparison requested two extra prints. The revised PCM dependency check requested the seven changed files and no others. The update ZIP was 2,244,044 bytes, compared with 4,189,983 bytes for all 17 files. Replacing the seven files in the original delivery produced a byte-for-byte match to the second full set. A stale room file was correctly identified. See [the delivery tests](TEST_REPORT.md#comparing-the-delivered-files--27-december-2026).

In a separate 4,096-region developer test, the changed clip was the 3,712th on a single track. With dry PCM the comparison flagged that one clip. With reverb the new check required 385 outputs, preserving the full potential tail. Previously all 4,096 would have been requested. This measurement covers planning only. No human editing time or commercial DAW was compared.

### Ten-minute recording while editing

The production build played 16 stereo backing tracks in a loop, monitored two generated input channels on one armed track, and performed a cycle of timeline zoom, horizontal and vertical navigation and fader editing every second. Each trial used its own fresh profile and ran alone. The measurement window began after the first sound and a short settling interval. The saved take also includes the start and stop time outside that window. The capture path used transferable packets, 48 kHz, 128 frames per callback and no isolation. All figures below are from the final build. Time columns use milliseconds unless noted.

| Measure | Chrome · /mixelry/ | Edge · / |
|---|---:|---:|
| Sustained window | 600.001 s | 600.002 s |
| Edit cycles / input observations | 600 / 2,400 | 600 / 2,400 |
| Frames per channel in saved take | 28,833,024 | 28,833,536 |
| App ready / import to waveform | 259 / 796 | 273 / 801 |
| Additional wait for save / reopen | 4 / 890 | 4 / 902 |
| Record command to meter | 58.4 | 58.5 |
| Display intervals measured | 35,852 | 35,771 |
| Display p50 / p95 / p99 / maximum | 16.7 / 16.8 / 16.8 / 33.5 | 16.7 / 16.8 / 16.8 / 33.5 |
| Input to next animation callback p50 / p95 / p99 / maximum | 12.1 / 20.4 / 28.0 / 28.8 | 12.0 / 19.7 / 26.8 / 29.0 |
| Observed long tasks | 0 | 0 |
| Recording gaps / storage gaps / missing source frames | 0 / 0 / 0 | 0 / 0 / 0 |
| Engine / virtual output underruns | 0 / 0 | 0 / 0 |
| Raw clock changes / corrected reads | 48 / 48 | 35 / 34 |
| Positive clock deltas in frames / reported input clock loss | 3,072 / 0 | 2,688 / 0 |
| Browser-reported average virtual output latency | 43.1 | 46.8 |

Both streamed takes were written to browser storage and marked complete, with no clipping, input layout changes, interruptions or processor faults. The raw positive clock counter includes paired observations where the browser repeated one clock position then caught up. Edge had one unpaired observation. No capture was marked affected. Only the last sixteen clock events are retained in the exported diagnostics, so the precise cause of the earlier event remains unknown. Display intervals and input-to-callback delays met the 20 ms and 50 ms p95 targets, respectively. The latter is a scheduling measurement, with no physical display or driver measurement.

Use `npm run bench -- --record --tracks=16 --seconds=600 --browser=chrome --path=/mixelry/` or replace the browser and path with `msedge` and `/`. The local logs are in `artifacts/improvements/proof-clean-i-sustain-a/capture-chrome.log` and `capture-msedge.log`.

### Live mix deadlines

A separate browser harness exercised the production mixer and worklet at 48 kHz with a 128-frame quantum. It used stereo channels with gain, pan, four active EQ bands and moving automation, a compressor on one in four strips, two shared delay returns, and simulated waveform navigation. Each run made one mix edit per second, 300 edits at 32 tracks and 120 at each stress level. Each ran individually. The native trace reports elapsed time inside `AudioWorkletProcessor::Process`, including startup. These are milliseconds per callback. The p99 target at 32 tracks was 60% of the 2.667 ms period, or 1.600 ms.

| Browser | Tracks | Prepare | Callbacks | p50 | p95 | p99 | Maximum | p99 share | Over period | Output underruns |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Chrome | 32 | 149.7 | 112,521 | 0.356 | 0.456 | 0.509 | 1.060 | 19.09% | 0 | 0 |
| Edge | 32 | 153.8 | 112,522 | 0.358 | 0.455 | 0.510 | 1.055 | 19.13% | 0 | 0 |
| Chrome | 64 | 170.4 | 45,023 | 0.686 | 0.847 | 0.947 | 1.571 | 35.51% | 0 | 0 |
| Chrome | 128 | 237.6 | 45,027 | 1.366 | 1.607 | 1.809 | 2.654 | 67.84% | 0 | 0 |

There were no engine underruns, processor faults, missing source frames or reported output underruns in these trials. The 32-track goal was met. At 128 tracks the maximum elapsed time left only about 13 microseconds of margin. One independent thread-time reading (`tdur`) was 3.191 ms, inconsistent with the maximum elapsed reading of 2.654 ms. The table uses elapsed time (`dur`) for deadlines. The discrepancy in the profiler counters is unresolved. The preceding 128-track measurements on this host included late callbacks. Treat this as a stress point and freeze or print demanding channels if needed. The summed 128-track test signal peaked at 1.318 in float, above digital full scale. It ran on a muted virtual sink.

| Browser | Tracks | Thread-time p50 / p95 / p99 / max | Display p95 | Edit to animation callback p95 | Corrected / total clock observations |
|---|---:|---:|---:|---:|---:|
| Chrome | 32 | 0.351 / 0.447 / 0.495 / 1.050 | 18.2 | 18.2 | 6 / 6 |
| Edge | 32 | 0.353 / 0.446 / 0.495 / 1.045 | 18.0 | 18.0 | 2 / 2 |
| Chrome | 64 | 0.678 / 0.833 / 0.922 / 1.545 | 18.2 | 18.0 | 0 / 0 |
| Chrome | 128 | 1.348 / 1.590 / 1.782 / 3.191 | 18.0 | 18.0 | 2 / 2 |

The callback share describes the fraction of one audio period, without estimating total machine CPU usage. These tests use the engine harness for timing, alongside the production UI measurements above. Real devices, alternate operating systems, different DSP, browser backgrounding and competing applications can change the result.

Run `npm run bench:endurance -- --run=mix32 --seconds=300 --trace chrome` or end with `msedge`. For the stress runs use `mix64` or `mix128` with `--seconds=120`. See `artifacts/improvements/proof-clean-i-sustain-a` for the raw timing summaries.

### Cold starts and first interaction

Five new browser contexts per channel exercised the production build. Each run added an instrument, played a key, undid the insert, imported a 44.1 kHz audio file, reloaded, played and split the clip, undid the split and decoded the 96,000-frame export. Timings below give the median and the full range in milliseconds. The first Chrome cold start took 1,228 ms. The other four took 231 to 238 ms. The measurement includes the browser, server and local file cache state and does not establish a cause for the slower first run.

| Measure | Chrome | Edge |
|---|---:|---:|
| Page ready | 237.3 (230.9–1,228) | 225.6 (219.4–237.2) |
| Add instrument through first meter activity | 179.4 (179.2–244.2) | 193.4 (177.9–216.9) |
| Piano press to meter | 80.2 (79.7–81.1) | 79.8 (79.2–79.9) |
| Play to visible meter | 114.3 (112.3–115.7) | 112.4 (110.2–114.6) |
| Split to animation callback | 10.0 (8.5–10.9) | 9.4 (7.9–10.4) |

A visible meter waits for both audio telemetry and display. The separate warm bus observation measures the earlier audio event. Reproduce with `npm run bench:first -- --mode=static --browser=chrome --runs=5` and substitute `msedge`. See `artifacts/improvements/clean-i/artifacts/first-use-static-chrome.json` and `first-use-static-msedge.json`.

### Response to Ctrl-edge stretching

The production UI ran 36 fresh projects per browser. Each source duration ran six times. Every run dragged a clip edge to 125% of the original duration, extended to 150%, and returned to 125% to reuse the earlier render. All 216 releases retained the predicted timeline length, reached the saved state and completed without a blocking progress dialog.

The immediate measurement runs from pointer release to the first animation callback with the drag finished and the timeline unblocked. It measures the opportunity to draw the next frame. The separate render and save timestamps run from the same release to removal of the background progress indicator and then to the browser save confirmation. They are cumulative. The previous live bus test measures audio continuity. Display hardware and headphone latency are outside these observations.

| Browser | Releases | Unblocked p50 | p95 | p99 | Maximum |
|---|---:|---:|---:|---:|---:|
| Chrome | 108 | 9.2 ms | 11.4 ms | 11.9 ms | 15.7 ms |
| Edge | 108 | 9.5 ms | 12.4 ms | 12.7 ms | 12.7 ms |

Both p95 values were below the 33 ms interaction target. The table below uses nearest-rank p50 values for the six observations at each length. Each cell gives Chrome / Edge in milliseconds.

| Original seconds | First edit unblocked | First render ready | First edit saved | Second render ready | Reused audio ready |
|---:|---:|---:|---:|---:|---:|
| 2 | 10.2 / 10.5 | 93.5 / 93.4 | 327.0 / 327.8 | 78.1 / 78.8 | 27.5 / 28.0 |
| 4 | 10.0 / 11.3 | 127.2 / 128.4 | 361.0 / 362.7 | 144.6 / 144.5 | 26.5 / 27.7 |
| 8 | 9.1 / 8.8 | 241.1 / 228.8 | 507.6 / 507.0 | 245.7 / 228.2 | 25.3 / 24.9 |
| 12 | 8.6 / 8.7 | 324.0 / 308.1 | 607.3 / 591.7 | 343.5 / 324.8 | 25.2 / 25.3 |
| 60 | 8.8 / 9.1 | 1,258.5 / 1,246.9 | 1,791.0 / 1,758.9 | 1,461.2 / 1,449.5 | 25.2 / 25.4 |
| 120 | 8.7 / 9.1 | 2,568.5 / 2,507.2 | 3,375.7 / 3,307.3 | 2,874.9 / 2,813.1 | 25.2 / 25.0 |

For a single pass run `npm run bench:stretch -- --browser=chrome --seconds=2,4,8,12,60,120`. For the reported run the length list was repeated six times in one command per browser. The per-gesture measurements are in `artifacts/improvements/clean-i/artifacts/stretch-chrome.json` and `stretch-msedge.json`.

### One-hour project with dense automation

Chrome used a 692,909,382-byte local project with a one-hour source, 3,600 clips and 18,001 moving automation points. Opening and saving the project took 14.683 s. Three reloads took 6.968, 6.971 and 6.969 s. The measured JavaScript backing stores after each reload stayed at 12,255,659 bytes with 539 DOM nodes and 14 canvases. This is the observed backing-store metric in the page, excluding most process, GPU and browser storage costs.

**Fit song** took 86.7 ms. Opening the dense lane took 852.2 ms. All 14 wheel events applied the new scale by the first animation callback. The p95 interval from browser dispatch to the callback was 13.7 ms. The p95 from the event timestamp to that callback was 43.8 ms, which includes dispatch overhead. The selection close to the end produced 39,824 stereo frames. Independent comparison found zero peak sample error. This was a short export near the end of a full one-hour project.

Run `npm run bench:scale-ui -- --browser=chrome --seconds=3600 --clips=3600 --points=18001 --automation=moving --cycles=3 --path=/mixelry/ --label=scale-hour-chrome`. See `artifacts/improvements/clean-i/artifacts/scale-hour-chrome.json`.

### Over 4 GiB in a portable project and a full mix

Chrome 150 ran the following two tests with separate temporary profiles. They overlapped for part of the transfer and used browser file handles in private test storage. The tests do not time a physical file picker.

**Portable project.** Chrome imported a 4,295,099,110-byte RF64 source, split it at project frame 536,870,851, then reopened and wrote the full three-revision project. The 4,295,102,642-byte portable file carried the independently calculated original media digest. A new browser context at the other address restored it. After closing the source profile and deleting only the generated test original, the recipient reloaded the project and undid the cut. Before transfer, after reload and after Undo, FFmpeg independently decoded precisely the expected 164,584 bytes from the 20,573-frame stereo region spanning the 4 GiB boundary.

| Step | Elapsed |
|---|---:|
| Import to confirmed browser save | 75.319 s |
| Split to saved edit | 0.258 s |
| Reopen in the first profile | 41.163 s |
| Full-history portable save | 55.467 s |
| Restore to a fresh origin | 78.621 s |
| Reopen after removing the original | 39.905 s |
| Undo to saved state | 0.335 s |

Run `npm run bench:transfer -- --browser=chrome --rf64`. The report is `artifacts/improvements/clean-i/artifacts/large-transfer.json`. This fixture uses sparse source audio with distinct end-region channel codes. The separate full render below validates a continuous non-silent payload.

**Direct render.** A 48 kHz, 8,193-clip arrangement ran for 536,887,296 stereo frames, equivalent to 3 h 6 min 25.152 s. The first attempt was cancelled and the 17 original destination bytes were preserved. The retry produced a 4,295,098,498-byte RF64 file in 150.177 s, approximately 74.48× real time. The 64-bit size fields matched the file. FFprobe confirmed two channels, 48 kHz, 32-bit float and the intended duration. The SHA-256 of all decoded PCM bytes was `4ade365aac573b4f5406c22340ed8359728ee2d7300734c854507ea098196a8d`, equal to the pre-rendered reference computed from the test codes. See `artifacts/improvements/direct-i.json` and the local diagnostic `artifacts/improvements/rf-render.ts`. It used the same verified build on the local test server. The reference contains no music or user recordings.
