# Spectral repair

Select one audio clip, open **Analysis** and choose **Spectrum**. The view follows the visible part of that clip. Its hover guide also marks the corresponding time in the arrangement. Hovering the arrangement places a guide in the spectrum. The playback marker continues to follow the transport independently.

## Inspect and select

- Choose an FFT size from 256 to 16,384, a Hann, Hamming, Blackman or rectangular window, log or linear frequency, display limits and a display floor between −160 and −20 dBFS. Larger FFTs resolve closer frequencies at the expense of time resolution. The floor only affects the picture.
- Drag a rectangle to set the time and frequency limits. Shift-drag affects time only. Alt-drag affects frequency only. The time selection is shared with the arrangement. Dragging the band alone can target the entire clip. **Clear** removes the time selection and outline while retaining the numerical band. **All Hz** sets the full project bandwidth.
- Choose **Options** to type exact start and end frames relative to the clip. The end is exclusive. **Selection** zooms to that range and band. **Fit** shows the whole clip and resets the visible frequencies to 20 Hz through 20 kHz.
- The horizontal zoom buttons, Ctrl or Command plus the wheel, and the + and − keys move the linked project view. Alt with a wheel or either zoom key adjusts frequency. Shift-wheel scrolls time.
- Focus the spectrum and press Left or Right to seek by a displayed pixel. Up and Down step through frequency bins. Ctrl or Command reduces the step to one project frame or 1 Hz. Add Shift to extend a range or band. Home and End seek to the clip boundaries. Enter previews the edit. Escape stops the preview or clears the selection.
- The displayed component also controls repair. **Power** treats each audible channel separately. Left and right edit one side. Mid and side change the signed half sum or difference of the selected pair. Side needs stereo. Unused native channels remain unchanged and contribute silence to the removed file.

## Check what will be removed

1. Choose **Reduce band**, **Keep band**, **Noise reduction** or **Repair isolated clicks**. Set strength. The spectral modes allow a time-edge fade in milliseconds and a raised-cosine frequency transition outside the band. Zero disables the chosen transition.
2. For noise reduction, select steady noise at least one native FFT window long. **Pin noise print** retains that interval as a dashed outline. Select a different target or leave the whole clip selected. Without pinning, the selected time is the noise reference and the target is the whole clip. Higher transient protection backs off reduction for unusually sharp, high-energy frames.
3. For clicks, select time and adjust sensitivity. This detector looks for a short discontinuity returning to smooth surrounding audio. It ignores the frequency band. Very short percussion can resemble a click. Check the removed signal before applying the result.
4. Use **Original**, **Preview** and **Hear removed** to compare the isolated source, result and signed difference at the same playback position. The worklet uses dry audio with a common −6 dB monitor pad. Project gain, fades, effects and automation are bypassed for comparison. The excerpt starts near the playhead if it is inside the target, otherwise near the target start. Choose 1, 3, 6 or 12 seconds in **Options**. The 24 MiB PCM ceiling can shorten the excerpt on wide, fast or high-rate sources. Stop restores the previous graph and transport position.
5. **Print removed** creates a muted audio track. **Apply** switches the selected clip to a new lossless float source in one undoable revision. The old media and other linked instances remain intact. The changed clip becomes independent and its detected transient guides are cleared. A cancelled or empty edit publishes no revision. On browsers without Web Audio, print the removed signal to check it through offline export.

Analysis settings and repair controls are saved locally. Audio, clip identities, preview data and pinned noise intervals are excluded from the spectrum preferences. Pinned intervals are tied to the current clip, source, direction and channel mapping. Reset forgets those intervals and restores the default controls. Forward and reversed playback both work with the same tools. A source with warp anchors or a linked picture must be bounced to ordinary audio before repair.

## Implementation and limits

The display worker retains the latest immutable source and bounds transform scratch. A 24 MiB cache of visible tiles includes source identity, offsets, speed, channel mapping, warp, processing backend and display geometry. It is released on unmount. Optional GPU calculation is confined to display tiles. See [Acceleration](ACCELERATION.md) for the measured dispatch thresholds and precision fallback. Display bins use the project-rate analysis view. A sparse overview can miss very short events. Zoom in before placing a tight selection.

The DSP worker reads native samples in blocks of at most 262,144 frames or about 12 MiB, plus local analysis context. The selection, edge duration and frequency band are converted from project units using source rate and speed. Native samples strictly outside the selection remain identical. Fractional-rate playback interpolation can spread the audible effect by the support of its filter. Up to 256 additional native samples are retained at each end of a cropped source to preserve playback phase.

All windows use a quarter-window hop. Synthesis divides by the exact sum of squared windows at each hop phase. Float64 overlap-add accumulates the component to remove on a global frame grid. The original samples remain available throughout. The complementary file subtracts the rounded Float32 edit from the original. Noise estimation samples up to 160 complete windows, trims outlying groups when enough are available, smooths adjacent spectral powers and applies a bounded attenuation ratio. Click repair considers a discontinuity up to about 0.17 ms long, capped at 24 samples. It checks both edges and surrounding slopes before interpolating a bounded cubic bridge. It needs clean context on both sides.

Full printing uses a separate cancellable worker, staged float WAV or RF64 Blob parts and a decode check before the new revision is created. The output consumes browser-managed storage proportional to the clip length. This preserves float headroom and the native channel count. No limiter is inserted. Review any over-0 dBFS warning before integer export.

### Reversed clips and source metadata

Time selections use playback order. In a reversed clip of length L, a half-open range [a, b) maps to [L − b, L − a) before conversion to native sample positions. Noise prints and bounded audition excerpts are mirrored independently. Both the repaired and removed files retain forward native order. The clip retains its original direction, gain, fades and timing. Switching direction does not reuse a preview prepared for the other direction.

The writer preserves a valid WAVE speaker mask, including nonadjacent mapped channels, and carries title, artist, album and integer track tags where available. For Broadcast Wave originals, the file’s native crop start is added to the original sample reference. This includes samples retained for interpolation. The adjusted clip offset cancels that shift when placing a forward, original-speed source. The description, originator, originator reference and valid origination date and time are carried into the standard broadcast fields. Labels follow the WAV writer’s size and character limits. Invalid speaker masks and sample references outside the supported exact integer range produce a warning. A derived file has new float samples, so the original integer precision, UMID, coding history and measured loudness are left with the retained original.

Embedded cue points inside the crop move with its origin. Cue regions are intersected with the retained samples. The edited file is decoded again and checked for channel layout, sample reference and cue count before publication.

## Verification

Run from the project root in PowerShell.

```powershell
npx tsx --test tests/analysis.test.ts tests/align.test.ts tests/accel.test.ts tests/spectral.test.ts
$env:MX_SPECTRAL_SCALE='1'
npx tsx --test --test-name-pattern "three minute" tests/spectral.test.ts
Remove-Item Env:MX_SPECTRAL_SCALE
npm run build
npx playwright test tests/e2e/spectral.spec.ts tests/e2e/analysis.spec.ts tests/e2e/gpu.spec.ts
```

Measured with deterministic generated fixtures on 2026-12-26.

- The four-window tests kept selected sine probes within 0.000001 peak error. The edit and complement recombined within 0.00000004. The selected click and five-sample burst fixture changed exactly seven damaged samples. Peak bridge error was 1.20 × 10⁻⁷. The sustained attack and untouched region remained identical.
- A noise-only reference containing one outlier yielded 12.75 dB noise reduction. The retained 0.20 probe measured 0.19990 and a sharp transient measured 0.821. These values describe this fixture only.
- A generated three-minute, 48 kHz stereo float source printed 69,120,056 bytes in 5.84 seconds under Node. The largest input read was 2,129,920 bytes. Three preview slices matched the print sample for sample, with 1.44 × 10⁻⁸ peak deviation from the expected retained probe. This measures the DSP and output Blob construction, excluding import and durable save.
- Chrome, Edge, Firefox and Playwright WebKit passed the five UI scenarios. The Web Audio comparison ran on the first three. One Chrome measurement at 750 and 4,500 Hz was 0.11026 and 0.05513 before repair, less than 10⁻⁹ and 0.05513 after repair, then 0.11026 and less than 10⁻⁹ in difference mode. Portable histories before and after listening were identical. The tests also check cancellation, muted residual, printed sample complement, undo, redo, reload, profile independence, four-channel mapping, keyboard control, bidirectional hover and a scoped accessibility scan.
- A reverse-playback four-channel fixture selected just three samples on source channel 3 of the chosen 4 + 3 pair. An independent RIFF walk verified float format, speaker mask 0x33, a sample reference above 2³² shifted by exactly 9,744 frames and a cue at frame 84,255. The repaired and removed files summed to the exact retained input. A second, unselected pulse remained intact. Chrome, Edge and Firefox measured the removed signal at 0.198835 peak. A separate 44.1 kHz, 1.5× varispeed case verified fractional phase at both ends of every preview.
