# Spectral acceleration evaluation

This bench computes visual spectrogram tiles inside one dedicated browser worker. It has no connection to the render callback, worklet clock, recording, mastering, alignment or spectral repair. Vite builds the harness in memory. A temporary loopback server exposes only its compiled assets and a blank page at `/mixelry/` without isolation headers.

## Studio integration

Select an audio clip, open **Analysis → Spectrum**, then enable the WebGPU preview control if desired. The backend label describes the displayed tile. The CPU path is the default. No device or visual worker is created at studio startup.

The first eligible request can produce a CPU preview while a device and pipeline warm. The worker waits for cold setup only at or above 8,388,608 FFT sample positions (columns × transform length). Once a device exists, an uncompiled size can wait at 1,048,576 positions. Two plans and one immutable source snapshot are retained at most. Identical source references are reused across zoom, frequency and window changes. Changed source data gets a new token. An unmounted editor releases the worker. Canceled work never overwrites the next request.

GPU previews use the measured gates below, with conservative limits on single-channel or shallow tiles. A display floor below −90 dB forces Float64 CPU analysis. Sparse views also use CPU when the hop exceeds half the transform length or 2,048 samples. A missing device, unsupported adapter or failed dispatch falls back to CPU. The spectral editor can still use the original analysis worker if the preview worker fails. All audio editing and null measurements retain their independent CPU implementations.

## Commands

Use Node 24 with the project's pinned dependencies, Playwright browsers and desktop Chrome on Windows. The normal CLI output is a table. Add `--json` for full numerical data and timing breakdowns.

```powershell
npx tsx --test tests/accel.test.ts
npx tsx scripts/accel.ts --no-gpu
npx tsx scripts/accel.ts
npx tsx scripts/accel.ts --full --spacing
npx tsx scripts/accel.ts --full --channel=left --columns=16,32,96,256,512,1024 --rounds=3 --no-check
npx tsx scripts/accel.ts --full --aligned --spacing --sizes=1024,2048,4096,8192 --columns=32,96,256,1024 --rounds=3 --no-timestamp
npx tsx scripts/accel.ts --full --sizes=2048,4096,8192,16384 --columns=32,96,256,1024 --memory=32
npm run build
npx playwright test tests/e2e/gpu.spec.ts --project=chrome
$env:MX_WEBGPU = '1'
npx playwright test tests/e2e/gpu.spec.ts --project=chrome -g 'hardware WebGPU'
```

Defaults request Chrome and one device. `--browser=msedge`, `--browser=chromium`, `--browser=firefox` and `--browser=webkit` select other installed Playwright targets. Unsupported or software-only adapters report CPU fallback explicitly. `--memory=16` uses at most 16 KiB of workgroup memory. `--memory=32` requests up to 32 KiB where the adapter exposes it. `--rows`, `--stride`, `--rounds` and `--channel` adjust individual dimensions. `--no-timestamp` omits hardware timestamps. `--no-check` runs a timing-only subset after validating the missing-device fallback.

## What the harness measures

1. The canonical CPU path calls `src/analysis/spectrum.ts` using the Float64 transform, window and channel normalization from `src/analysis/fft.ts`. It deliberately retains the current per-tile setup costs.
2. A second CPU path uses the GPU path's larger source spans and one complex Float64 transform for a stereo pair. This distinguishes faster source preparation and stereo packing from actual device speedup. It is checked against the canonical CPU result before timing.
3. WebGPU reads the same clip-local source view, uploads Float32 samples, window coefficients, twiddles, offsets, frequency edges and parameters. It dispatches one or more FFT stages, reduces row peaks and returns a mapped Float32 dB matrix in the same row-major order. Every output is checked for finite values and copied out before unmapping.
4. Cold adapter, device and per-size pipeline creation are recorded separately. A first invocation includes allocation and initial coefficients. Repeated warm trials rotate execution order. Small cases average up to 16 calls per observation to improve browser-clock resolution. The full sweep uses five observations per row by default. Median speedups divide the CPU median by the GPU median. A conservative ratio divides the faster CPU p10 by GPU p90.
5. Each timed call includes source preparation, dispatch and readback. Fixture generation, independent quality comparison, worker creation, worker-to-page cloning, painting and user-interface work are outside that interval. The upload and submission fields measure host API time. Waiting for mapping includes queued work, transfer, computation and scheduling. Optional [timestamp queries](https://www.w3.org/TR/webgpu/#timestamp-query) measure the compute pass separately at browser-limited precision. They can report zero for short calls.
6. A stable warm crossover requires a median speedup of at least 1.5 against both CPU variants, the conservative ratio above one and at most 0.05 dB deviation at the default −90 dB display floor for every larger measured width at the same FFT size. These are local measurements. A cold per-request worker also pays setup costs.

## Numerical method

The [WGSL](https://www.w3.org/TR/WGSL/) program generator accepts validated power-of-two FFT sizes only. Each column starts in bit-reversed order. A workgroup processes 2,048 complex samples in 16 KiB or 4,096 in 32 KiB using synchronized radix-2 butterflies. Smaller transforms can finish in one dispatch. Larger transforms write partials and merge them across successive dispatches. Scratch storage is limited to 16 MiB per batch. Wide source strides reduce batch width to bound input memory. Buffers and pipelines are released at the end of a run.

For real left and right spectra, a complex transform of left plus i times right contains both planes. The stereo mean power at bin k is one quarter of the sum of squared complex magnitudes at k and its mirror. DC and Nyquist retain the reference's single-sided treatment. Mid and side use signed half sums. Absolute offsets are rounded once on the CPU before upload to avoid Float32 timing loss in long clips.

The comparison distinguishes absolute amplitude and power error, raw dB differences, differences after clipping the floor at −90, −100, −120 and −160 dB, and code-value changes in the actual eight-stop color ramp. A deep numerical null can have a large dB discrepancy while both colors stay at the visual floor. Do not use display precision to justify modifying audio or making quantitative null measurements.

The full check covers native-rate changes, reverse and warped clips, mono, mapped channels, power, left, right, mid and side, all four windows, fractional hops, empty signal, exact antiphase, bin-centered tones, coded impulses, low-level noise, DC and Nyquist. Cancellation must reject cleanly. A retry must work. Destroying the device after the first partial batch must discard all device output and produce a bit-identical CPU tile. See the [device-loss API](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/lost), [buffer writes](https://developer.mozilla.org/en-US/docs/Web/API/GPUQueue/writeBuffer) and [asynchronous readback](https://developer.mozilla.org/en-US/docs/Web/API/GPUBuffer/mapAsync).

## Measured results

Windows 10 Pro build 19045, Balanced power plan, Ryzen 9 3900X, 24 logical processors, 32 GiB RAM. Headless Chrome 150.0.7871.187 exposed a nonfallback NVIDIA Ampere adapter, isolation off. The host had a GeForce RTX 3080 and GTX 1080. No audio device was opened by the benchmark. Measurements are local and affected by concurrent workstation activity.

The full 56-case stereo sweep used 256 rows, a fractional 13.25-frame source offset, 48 kHz generated probes, Hann windows and logarithmic bands from 20 Hz to 20 kHz. Hop size was the smaller of 256 and a quarter of the FFT size. Widths were 1, 8, 32, 96, 256, 512, 1,024 and 1,536 columns. The table reports warm medians at 1,024 columns with a 16 KiB workgroup limit. The last column identifies the first stable crossover among the measured widths. Times are milliseconds.

|    FFT | Reference CPU | Packed CPU | GPU total | GPU vs packed | Crossover columns |
| -----: | ------------: | ---------: | --------: | ------------: | ----------------: |
|    256 |          24.7 |       18.6 |      11.7 |         1.59× |               512 |
|    512 |          44.8 |       28.9 |      12.9 |         2.24× |               512 |
|  1,024 |         101.9 |       63.9 |      18.9 |         3.38× |               256 |
|  2,048 |         195.6 |      120.5 |      21.0 |         5.74× |                96 |
|  4,096 |         437.3 |      263.3 |      31.7 |         8.31× |                32 |
|  8,192 |         834.3 |      498.4 |      39.0 |        12.78× |                32 |
| 16,384 |       1,803.9 |    1,067.4 |      72.3 |        14.76× |                 8 |

The 2,048-point case uploaded 2,132,032 bytes, read back 1,048,576 bytes, and used two submissions. Median source preparation was 9.6 ms, queue writes 0.3 ms, encoding and submission 0.1 ms, map wait 9.7 ms, readback validation and copy 0.9 ms. The timestamped compute pass totaled 1.31 ms. Separate medians need not sum to the end-to-end median. Cold adapter and device creation cost 221.2 ms together. One-time pipeline creation ranged from 26.4 to 50.0 ms.

The separate left-channel sweep found no stable crossover for 256 points. The deployed gate keeps that view on CPU, uses at least 16 columns at 16,384 points and at least 32 columns at 8,192 points. For heights under 128 rows, small transforms require twice the table width. A separate 32 KiB run improved the 4,096-point measurement from 31.7 to 20.2 ms at 1,024 columns. Larger FFTs were slower with the larger workgroups. Only 4,096 points request the larger leaf when supported.

At a 2,048-point FFT and 256 columns, increasing the fractional view's hop from 1,024 to 8,192 samples changed packed CPU / GPU times from 37.6 / 15.1 ms to 106.8 / 102.8 ms. Source reads dominate sparse views. For integer offsets, ordinary unwarped project-rate clips can use a shared direct stereo read. A second run at 2,048 points and 1,024 columns without hardware timestamps measured 203.3 ms reference, 114.0 ms packed and 9.7 ms GPU. The direct reader used 0.7 ms median in that GPU case.

Across the main sweep and adversarial checks, worst amplitude error was 8.40e−8 and worst power error 9.85e−8. At −90 dB the worst displayed difference was 0.00265 dB and at most one RGB code. At −120 dB it grew to 0.059 dB, and at −160 dB to 12.41 dB. The largest raw difference reached 40.21 dB near a null. The lowest-level precision remains a reason to keep the CPU path.

Canceling a partly submitted tile returned AbortError. A retry succeeded. Destroying the real device 77% through a separate probe caused a clean reference retry with bit-identical output. Under CPU-only launch flags the production controls passed Chromium, Chrome, Edge, Firefox and Windows Playwright WebKit tests. The opt-in Chrome UI test changed only 6 of 1,143,408 RGBA bytes by one code, switched to CPU at −150 dB, and recovered after the worker's actual device was destroyed.

After adding selectable native stereo pairs, the four-channel hardware probe used channels 4 and 3 with unrelated signals on the unused channels. The largest displayed difference among power, right and side at the −90 dB floor was 0.00087 dB. The updated [spectral editor](SPECTRAL.md) passed Chrome and Edge hardware tests with a one-code change in 7 of 1,014,832 RGBA bytes and a clean retry after device destruction. Wide, warped and fast multichannel reads now split at output-frame boundaries with one shared source read per pair. A 96 kHz four-channel test at 16× checked every mapped output position, including fractional source phase at the read seams.
