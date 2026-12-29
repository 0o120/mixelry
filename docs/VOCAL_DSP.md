# Vocal pitch kernel

The input should contain one dominant pitched voice. The processor derives a common tuning trajectory for both channels. Start with a voice range that includes the singer’s lowest and highest sustained notes, then choose the intended pitch classes. **Correction** controls distance to the target in cents. **Retune time** controls how quickly the center moves there. **Vibrato retained** restores cyclic movement around that center. **Preserve formants** changes how much of the short-term spectral shape survives retuning. **Breath protection** favors the original timing of aperiodic sounds and sharp attacks.

## Timing and integration

The fixed latency in samples is `ceil(rate × 16 / 1000)`. Both the dry and processed paths use this delay. The host supplies controls for the **output timeline**. An offline renderer compensates the reported latency once, primes before the selected interval and flushes the same number of frames to include the end. The delay stays fixed through wet changes, silence and temporary loss of pitch. Hardware, driver and audio graph latency add to this delay during monitoring.

| Host rate | Delay in samples | Delay in ms |
| --------- | ---------------: | ----------: |
| 32,000    |              512 |      16.000 |
| 44,100    |              706 |      16.009 |
| 48,000    |              768 |      16.000 |
| 88,200    |            1,412 |      16.009 |
| 96,000    |            1,536 |      16.000 |

Integer rates from 32,000 through 96,000 Hz are supported. An unsupported rate passes audio through with zero reported delay. If WebAssembly compilation is unavailable at a supported rate, the TypeScript adapter keeps a compensated dry path and exposes `available === false`. Nonfinite inputs and samples outside the finite Float32 range become zero. Normal floating-point headroom is preserved.

### Shared interface

- `src/vocal/dsp/vocal.h` contains the original header-only C++17 implementation. Allocate one `mxv::Kernel` per independent stereo stream and call `reset(sampleRate)` before processing. The object contains no persistent pointers. A host can copy it between compatible instances at the same rate. Clear the state on a discontinuous seek, input change or rate change. `mxv::Kernel::latency(sampleRate)` reports the fixed compensation.
- `src/vocal/dsp/kernel.ts` exports `VocalKernel`, `vocalLatency` and `vocalReady`. The constructor prepares its private memory. `reset()` clears histories. `inherit(previous)` copies state for a compatible handoff and otherwise resets. Read `hz` for the detected fundamental, `cents` for the current pitch offset on the corrected branch, and `confidence` for periodic similarity inside the analysis window on a 0–1 scale. A zero Hz reading means no tracked voice.
- The TypeScript and C++ processing argument order is shared. Use in-place planar Float32 or Float64 buffers, up to 1,024 frames per ABI request. The adapter also subdivides longer requests. The high-level adapter supplies a single integer sample count. Neither branch allocates, grows memory, acquires a lock or calls an external function inside its audio loop.

```ts
kernel.process(left, right, count, mask, amount, speed, vibrato, formant, protect, low, high, wet)
```

| Control   | Accepted values                                                                      |
| --------- | ------------------------------------------------------------------------------------ |
| mask      | Absolute 12-bit pitch classes, bit 0 = C, bit 9 = A. 4095 permits every pitch class  |
| amount    | 0–1 in pitch distance                                                                |
| speed     | 0–200 ms. The center approaches 90% of a step in approximately this time plus 1.5 ms |
| vibrato   | 0–1 retention of modulation around the estimated note center                         |
| formant   | 0 follows transposition, 1 preserves local pulse shape                               |
| protect   | 0–1 transient and breath protection                                                  |
| low, high | 40–180 Hz and 320–1,600 Hz respectively                                              |
| wet       | 0–1 processed proportion                                                             |

Changes to the mask start at the supplied block boundary. Range decisions occur on detector hops about 2.75 ms apart. Other controls are smoothed per sample. Setting amount, wet or mask to zero on a sounding correction holds the last pitch offset and crosses to the delayed original over 4 ms. Starting dry or resetting with those settings gives an exact delayed copy from the first sample. A fast gate can also return to dry during consonants.

### Signal path

1. Per-channel DC removal and low-pass filtering precede decimation. The tracker favors the stronger channel, which avoids cancellation on opposite-polarity inputs. Additional low-frequency weighting reduces false locks to a bright vowel resonance. The native waveform remains available for verification.
2. Rolling correlation sums span 18 ms. Normalized similarity peaks identify periods. A local five-point fit and a native-grid refinement for short periods improve high-register accuracy. Shorter harmonic checks, spectral balance and full-band similarity reject many whistles, breath bursts and octave errors. A weak onset needs multiple compatible observations.
3. A sustained center, recent turns in the pitch contour and a separate attack detector distinguish drift, vibrato and a new note. The selected note uses hysteresis while moving, then narrows its tolerance on stable material. The tuning reference is equal temperament with A4 at 440 Hz.
4. Both channels share a phase accumulator and interpolating read positions. With formants retained, two overlapping pitch-synchronous grains advance locally at the original rate for steady material. A slowly corrected excitation landmark anchors the overlaps. For small changes, sine-interpolation weights reduce modulation of the fundamental. Formant-following upward reads blend in a 44-tap windowed-sinc bank to suppress folded high-frequency images.
5. A short full-band similarity check looks just ahead of the delayed sample. A separate curvature detector protects unusual impulses across the full reach of the moving read positions. The correction phase can advance through a brief protected sound without an arbitrary restart. After 625 ms of exact digital silence with no active voice or wet signal, an idle path skips redundant analysis.

The 16 ms signal delay is fixed. Estimating a low fundamental can require longer observation, particularly below 70 Hz. The onset may therefore remain dry while the detector acquires the pitch. During correction, individual waveform cycles move as part of the tuning process. A partial wet setting can cause interference between those cycles and the delayed original. High correction amounts on sparse masks can alter timbre and level. The protection logic is heuristic. Chords, overlapping voices, heavy ambience, vocal fry and clipped inputs may produce ambiguous readings.

## Build and verification

The regular app uses the checked-in `kernel-built.ts` bytes. Rebuilding the DSP uses local Clang and wasm-ld 21.1.1. `CLANGXX` and `WASM_LD` can point to the tools. The compiler targets wasm32 with bulk memory, explicit floating-point contraction disabled, no libc, no exceptions and no RTTI. The scalar module is 26,862 bytes, with zero imports and two fixed 64 KiB memory pages. The 97,064-byte state includes both waveform and detector histories. The same header accepts native float or double planes.

```powershell
node scripts/vocal-kernel.mjs --emit
node scripts/vocal-kernel.mjs --check
node --import tsx --test tests/vocal-kernel.test.ts tests/vocal-insert.test.ts
node scripts/vocal-kernel.mjs --candidate-float
node scripts/vocal-kernel.mjs --candidate-simd
node --import tsx scripts/vocal-kernel-bench.ts --float --simd --sweep --deep
```

The two optional candidates stay in `artifacts/vocal/dsp`. The float-input C++ candidate and the TypeScript Float32 adapter matched bit for bit on 483,525 stereo frames at the four standard rates, including single-sample and irregular calls with changing controls. The SIMD candidate matched the scalar samples. The timing comparison gave no consistent SIMD advantage. The shipped implementation uses scalar WebAssembly.

### Generated signal results

These checks used synthesized calibration probes, no recordings or device playback. They evaluate signal behavior and reproducibility. Natural vocal quality and physical monitoring still need separate listening and hardware checks.

| Check                                                                     | Result                                                                                               |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 72 stationary probes from 40 to 1,600 Hz                                  | Maximum detected error 0.00339 cents, corrected error 0.00219 cents                                  |
| Extended frequency sweep                                                  | 1,036 cases across seven host rates, maximum settled output error 0.00197 cents                      |
| Out-of-range sweeps                                                       | 560 probes passed through unchanged                                                                  |
| 226 Hz carrier with ±38-cent, 5 Hz modulation near a pitch-class boundary | Output contour standard deviations 1.31, 13.23 and 26.03 cents at 0%, 50% and 100% vibrato retention |
| Synthetic first-resonance centroid, 96 → 110 Hz                           | Input 1,249 Hz, following 1,431 Hz, preserved 1,248 Hz                                               |
| Synthetic first-resonance centroid, 141 → 110 Hz                          | Input 1,249 Hz, following 976 Hz, preserved 1,248 Hz                                                 |
| Synthetic first-resonance centroid, 178 → 220 Hz                          | Input 1,248 Hz, following 1,541 Hz, preserved 1,257 Hz                                               |
| First folded high-band partial, six upward ratios at 48 kHz               | Worst measured level −55.21 dB relative to the injected partial                                      |
| 120 isolated attacks on a 0.0936-peak carrier                             | Every impulse retained its sample value at the compensated frame. Maximum off-center sample 0.10289  |

Pitch measurements use independent interpolated zero crossings or a narrow-band phase measurement. The resonance test weights harmonic power from 740 to 2,100 Hz. The anti-alias test places one harmonic above the destination Nyquist limit and measures its folded component. It does not characterize the entire stopband.

### Local profiling

Node 24.15.0 measured 5,000 warmed 128-frame blocks per case on the development host. All times below are milliseconds per block. Input preparation and reporting were outside the timing interval. Each parallel run used eight simultaneous, phase-aligned processors. The more expensive upward case forces a shared high target with partial formant retention so the anti-alias bank is active.

| Rate     | Block duration | Natural p50 | Natural p99 | Partial formant p99 |
| -------- | -------------: | ----------: | ----------: | ------------------: |
| 44.1 kHz |          2.902 |      0.0253 |      0.0442 |              0.1084 |
| 48 kHz   |          2.667 |      0.0263 |      0.0519 |              0.1167 |
| 88.2 kHz |          1.451 |      0.0226 |      0.0410 |              0.1074 |
| 96 kHz   |          1.333 |      0.0220 |      0.0391 |              0.0944 |

Eight natural processors together measured 0.3630 ms p99 at 48 kHz and 0.2992 ms p99 at 96 kHz. Eight upward processors measured 0.8334 and 0.7415 ms p99, with maxima 1.4698 and 0.9285 ms respectively. These timings cover the local DSP and adapter. A real browser callback must also accommodate the rest of the session, scheduling, device buffering and any other processors.
