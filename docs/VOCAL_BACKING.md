# Backing vocals

Open **Backing vocals** from Studio tools or search for it with Ctrl+K. Choose a lead clip in the panel. Without an audio clip, **Choose audio** opens the ordinary file picker. Opening this tool never requests microphone or MIDI permission.

Use an isolated voice. A stereo pair should contain the same performance on both sides. The source follows clip offset, speed, reverse, warp and channel mapping. Analysis and printing use the dry sound before fades, clip automation, inserts, mixer moves or master processing. The original lead stays unchanged.

## Generate voices

1. Choose **Analyze phrase**. The display shows the detected pitch in blue and proposed targets in green. Click the pitch graph or a start time to focus a note. The list reports pitch confidence and the target of each section.
2. Select a rule. **Fixed interval** moves the line by a specified number of semitones. **Key and scale** starts from the nearest scale member and moves by the chosen number of scale steps. In a seven-note scale, +2 gives a third above. **Chord lane** follows the project chords at their tempo-mapped positions, including changes during held notes. Choose a positive preferred interval for an upper part or a negative one for a lower part.
3. Inspect the target list. **Auto** follows the current rule. Choose a pitch within one octave of the detected note to override it, or **Omit note** to leave a gap. Manual targets appear in amber. The lead's fine pitch deviations and vibrato carry through. Low-confidence notes and sections without an active chord are omitted unless a pitch is selected explicitly. Use **Reset note choices** to return to the current rule.
4. **Add harmony** or **Add double** builds a stack of up to four parts. Select a card to edit it independently. A double varies an existing performance. Timing and pitch variation do not create new words, singers or independent microphone recordings.
5. Adjust placement, expression and protection, then choose **Prepare preview**. Changing a setting clears the prepared sound so the next print reflects the visible controls.

| Control           | Meaning                                                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Level and pan     | Mixer values for the new track. The individual WAV uses unity gain before pan.                                                               |
| Delay             | Move the complete part by up to 120 ms in either direction. A part cannot start before zero.                                                 |
| Detune            | A constant fine offset in cents.                                                                                                             |
| Drift             | Slow seeded pitch movement on voiced material, up to 45 cents.                                                                               |
| Timing            | Seeded displacement of attack positions up to 50 ms. Close neighbors reduce the amount automatically.                                        |
| Seed              | Repeat the variation with the same controls and source.                                                                                      |
| Level drift       | Seeded gain variation by voiced note, up to 5 dB.                                                                                            |
| Breaths           | Set the unvoiced bed from −60 dB to unity. Detected pitch gaps and consonants stay untransposed. Independent timing variation can move them. |
| Confidence        | Threshold for automatic pitch choices. Recheck weak, noisy or very short events.                                                             |
| Preserve formants | Apply a bounded spectral envelope correction during voiced pitch changes.                                                                    |

## Align performances

Choose a lead and a separate recording of the same phrase. Clips from different sections of one recording can also be used. Copies of an identical source range and channel mapping are rejected. For two long clips, **Use selected time range** takes the intersection of each clip with the selected timeline range.

**Analyze phrase** compares relative attack intervals, vowel duration, consonant lead-in, voiced proportion, spectral brightness and level shape. Pitch contour contributes weak evidence. There is no sample or phase correlation between singers. The score describes the fit of these features and cannot establish that the words are the same.

- For a reliable result, inspect the gray suggested pairs, then choose **Use matched anchors**. Each row shows lead and take times relative to the start of the respective clip window, the proposed change in project milliseconds and a local score.
- Repeated, sparse or poorly matched speech requires a manual decision. Mark the same event on the blue and green waveforms, or type each clip-local time in milliseconds. **Add anchor** accepts an explicit pair. Mark at least two. Edit any row, remove it, or use **Undo anchor edit** and **Redo anchor edit** before rendering. Up to 64 prior anchor edits are retained while reviewing the phrase.
- Anchor times must increase on both performances with at least 30 ms between pairs. **Alignment strength** interpolates from the original timing at 0% to the proposed timing at 100%. The requested delay applies afterward. The take's lead-in and tail are retained. A movement before zero must fit the available headroom without exceeding the stretch limits.
- The time map has short, unit-speed guards around attacks wherever the local ratio permits. Processing uses the existing local Signalsmith Stretch studio kernel with no pitch shift. A rigid translation uses the original mapped samples. Each stretch segment stays between 0.5× and 2×.
- **Mute original take when adding the aligned track** is optional and off by default. It applies only to an editable full standalone clip. It is unavailable for cropped selections, linked groups, take lanes, dialogue assignments, locked or frozen tracks, and setups loaded from prints. Otherwise mute the old take manually if the new version should replace it in the mix.

Automatic proposals require at least four usable attacks per recording, at least four matched pairs and 72% coverage. A monotone alignment permits skipped attacks on either side and compares each pairing against alternate complete paths. Repetitive timing, low score, inconsistent local tempo or extreme rate differences block the automatic proposal. No proposed pair changes a clip until explicitly accepted, prepared and added.

## Listen, print and recover

**Original A**, **Result B** and **Difference** use the shared playback engine. For generated parts, A is the isolated lead and B includes the new voices. For alignment, A uses the original performance and B the aligned one, both against the lead. **Solo backing** removes the lead from the result and from both sides of a two-performance comparison. A common 6 dB monitor pad leaves headroom. Stop preview to return to the arrangement. Waveforms, levels, **Download voice WAV** and printing remain available without live monitoring.

**Add tracks** commits the prepared voices together in one undo step. Printing uses 48 kHz mono or stereo 32-bit float WAV. The on-screen peak and the optional individual WAV refer to the dry voice before its mixer settings. Check the combined mix for clipping. Cancelling terminates the current worker or file operation before committing any project edit. A subsequent preparation rebuilds the working cache as needed. Closing the panel releases the cache and removes transient previews.

Each complete printed clip stores its own version 1 setup. Select it and choose **Load original setup** to edit from the recorded source. **Use visible clip** switches back to the actual clip. A subsequent trim, stretch, channel remap, reversal or source replacement prevents stale setup reuse. Moving a complete print shifts its source placement by the same amount. A chord-based rerender follows the current chord lane. Existing printed audio remains fixed.

The recipe stores only raw source mappings, relative positions and voice settings, with no recursive clip references. Both original recordings of an alignment remain reachable through current-only and full portable files and cross-project track transfer. Loading a setup creates a new part on the next commit and leaves previous versions available.

## Bounds and verification

- Use 80 ms through 90 seconds of monophonic audio per source. The detector looks for sustained pitches around 58–1,050 Hz. Strong bleed, layered voices, consonant-only passages and highly irregular attacks can produce missing or misplaced notes. Check targets and listen before printing.
- Resident mapped inputs are limited to 64 MiB per phrase. Streamed inputs use bounded native reads. Prepared outputs share a 128 MiB limit. A pass supports up to four voices, 4,096 note overrides, 512 anchor pairs and 8,192 original warp anchors. A dedicated worker performs pitch analysis, alignment and resynthesis. Nothing is downloaded from a model service.
- The normal voiced path uses pitch-synchronous overlap-add with shared source marks across channels. The existing studio processor handles exceptional shifts. The formant option smooths and corrects the energy envelope. It cannot recover the exact natural timbre of a different singer.
- In synthetic tests on 44.1, 48 and 96 kHz input, maximum measured steady-tone interval error was 0.0001 cents. Anti-phase stereo and the tested unvoiced noise prefix were preserved. A generated resonant envelope centered at 1,008 Hz shifted to 1,270 Hz without preservation and 1,036 Hz with it.
- For eight synthetic attacks at different pitches and variable offsets the rendered maximum onset error was 2.15 ms, with maximum measured vowel pitch deviation of 2.27 cents. An additional seeded test perturbed the same detected features. The matcher accepted 198 of 200 jittered sequences and rejected all 200 shuffled sequences. These fixtures do not establish accuracy for a population of real singers.
- Indicative local Node 24.15 medians across five runs on a four-second mono synthetic phrase were 21.7 ms for analysis, 57.8 ms for a harmony, 112.1 ms for a double and 45.6 ms for alignment rendering. These timings exclude worker launch, UI, file writing and decoding.
- Focused production Chrome checks cover manual settings, A/B, waveform downloads, undo and redo, byte-identical reprinting after reload, crossed-anchor rejection, local anchor repair, cancellation and retry, compact layout and WCAG 2.1 automation. No real devices, voices or private files were used.

Run focused checks from PowerShell in the project directory.

```powershell
npx tsx --test tests/vocal-backing.test.ts tests/vocal-backing-storage.test.ts
$env:MX_DIST = 'artifacts/vocal/backing/dist'
$env:MX_PORT = '4687'
npx vite build --outDir artifacts/vocal/backing/dist
npx playwright test --project=chrome tests/e2e/vocal-backing.spec.ts --output=artifacts/vocal/backing/chrome
```
