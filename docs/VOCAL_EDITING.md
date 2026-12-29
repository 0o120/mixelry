# Vocal note editor

Select an audio clip, then open **Tools → Vocal note editor**, search for **Vocal note editor** with Ctrl+K, or choose **Analysis → Pitch**. The editor works on recorded audio locally. It is most useful on one clear voice or instrument at a time. Use **Vocal studio** for monitor and live insert controls. Use **Backing vocals** for additional voices and timing alignment between recordings.

## Work on a phrase

1. Leave a little space before and after the phrase for timing adjustments. An intersecting timeline selection can limit the edit. Check **Time selection**, the analysis channel and the detection range before choosing **Track pitch**. A scan covers at most 90 seconds. Choose a later section to continue.
2. Select a note block. The vertical axis is pitch. The ruler uses project time. The **Start** and **End** fields use milliseconds from the clip start. The block is the proposed target, the gray line is the tracked pitch and yellow is the predicted contour after strength and vibrato changes. Zoom in to expose handles on short notes. **Expand pitch editor** shows the selected note’s source waveform, frequencies and durations.
3. Drag up or down for whole semitones. Hold Alt for cents. Drag sideways to move a note or drag an edge to resize it. Shift snaps time movement to 10 ms steps. The first direction of the drag chooses pitch or time. Escape cancels an in-progress drag. Use **Target** for fractional MIDI values, where 69 is A4 at 440 Hz. The note list also accepts signed semitone offsets from the nearest measured note.
4. Double-click a block to split there. **Split** uses the playhead when it leaves at least 40 ms on both sides, otherwise it uses the center. Each half needs at least two reliable measurements. **Merge** keeps the first block’s settings and joins the next unprotected note when its center is within 125 cents and the gap is at most 20 ms. The editor recalculates the measured center after either operation.
5. **Protect** returns the note to its original audio and timing, then locks it out of proposals and dragging. A second click unlocks it. **Restore** removes the selected note’s edits. Resetting a moved edge also resets linked timing up to the surrounding unchanged anchors. **Clear** removes all pitch and timing changes while keeping the current note divisions and protected notes. The editor’s undo and redo buttons operate on up to 64 draft steps.
6. **Solo** auditions the selected note in isolation, including the union of its original and edited time spans. **Preview** prepares the complete scan at print quality. Switch **Original A**, **Corrected B** and **Difference** at the same position. Choose the four-second neighborhood, the solo interval or the full scan. Monitoring uses dry clip audio without insert, fader or master processing. Both signals receive the same monitor pad, normally −6 dB and lower when the two sample peaks require more room for subtraction.
7. **Measure preview** analyzes the actual processed PCM. Cyan shows the measured result. The selected note reports the median measured frequency away from its transitions and the offset in cents from the proposed center. An unstable note may have no reliable measurement. This is a fresh detector pass, so a result can differ from the proposal. Offline measurement and printing remain available without live Web Audio.
8. Choose **Correct pitch** to commit pitch and timing together. This creates one native-rate Float32 WAV and one project edit. The print reuses unchanged prepared audio when possible. A partial selection leaves the outer clip pieces on their original source. Changes to the analysis range, channel or detection settings require a fresh scan. Detach any linked picture and unlock the track before printing.

Compare the transition edges, consonants, breath sounds and vibrato on the actual recording before committing.

## Tuning choices

| Control | Effect |
| --- | --- |
| **Natural** | 70% correction, 12% flattening, 36 ms transition and formant preservation. |
| **Hard** | 100% correction and flattening, 4 ms transition and formant preservation. |
| **Auto-tune notes** | Proposes targets from the chosen root and scale for unprotected notes above the confidence threshold. Run it again after changing the lane or scale. |
| **Use detected key** | When supported by the scan, the button carries the specific key name. It sets the editor’s root and major or minor scale. Ambiguous scans stay uncertain. The project key signature is unchanged. |
| **Project chords** | Uses the active project chord at each proposed note onset, including an edited onset. Chooses the nearest chord tone. Empty or no-chord passages use the selected scale. Split a sustained note for separate targets across a chord change. |
| **Strength** | Interpolates from the original center toward the target. Timing changes remain active even at zero pitch strength. |
| **Flatten** | Reduces within-note pitch movement globally. A note’s **Vibrato** setting can override this from 0% through 200%. At full strength, 100% retains the tracked variation and 0% flattens it. This also affects slow drift within a note. |
| **Transition** | Sets the dry-to-corrected blend near note boundaries, capped at one third of short notes. |
| **Preserve formants** | Compensates the spectral envelope during pitch movement. A local **Formant** value shifts the envelope by up to ±12 semitones. A single resolved sine has no separate vocal envelope to move. |
| **Confidence** | Excludes weak automatic candidates. The preset buttons retain existing manual targets, reset local vibrato on eligible notes and set the global controls. |

A block’s check box enables centering. **Extract MIDI** creates a muted instrument track from the original measurement. Check **Use edits** for the proposed centers, split or merged notes and retimed positions. **Include bends** adds pitch-wheel data for a ±2 semitone bend range. Re-scan the printed waveform first if you need notes measured from the actual audio result.

## Timing and keyboard controls

Project positions use 48,000 frames per second. Source offsets stay in native samples. Scan endpoints are fixed so resizing never ripples through the surrounding arrangement. Adjacent notes share one boundary. Moving a note can change the lengths of both surrounding gaps or abutting notes. An edge touching a protected note or the scan endpoint stays fixed. At least 40 ms must remain in each note. A changed interval must remain between one quarter and four times its original duration.

The clip’s transient snap points follow its retimed attacks. Restoring an unchanged print also restores the exact original snap positions. If you subsequently edited those guides on the print, their current positions are mapped back through the note timing. Fades, gain rides and project markers stay at their arrangement times.

With a note block focused, the following shortcuts are available.

| Keys | Action |
| --- | --- |
| Left / Right, Home / End | Previous, next, first or last note |
| Up / Down | Shift target by one semitone |
| Shift + Up / Down | Shift target by one cent |
| Shift + Left / Right | Move note by 5 ms |
| Alt + Left / Right | Adjust onset by 5 ms |
| Alt + Shift + Left / Right | Adjust end by 5 ms |
| Ctrl+Z, Ctrl+Shift+Z | Undo or redo a draft step |
| Escape | Cancel a drag, or leave expanded view |

## Reopen and share

Opening the editor and scanning write no project media. The four most recent analysis drafts are kept in this tab while switching between tools. Temporary preview audio is released when the editor unmounts. A draft alone is not a portable save.

After **Correct pitch**, the printed clip stores compact note settings, the original and rendered media IDs, the analysis channel, and the native window and playback mapping. **Reopen edits** reads the dry original and reapplies the saved proposal without cascading earlier shifts. **Restore original** switches the printed section back to its dry source in one undoable edit. **Track pitch** on a printed clip starts a new pass from that print.

Both full-history and current-only `.mixelry` saves carry the original referenced by a printed note edit. Track import retains the recipe with the clip and transfers the required original. The receiving project can reuse matching media. Moving a complete, unchanged print preserves the recipe. Later trims, rate or direction changes, remapping channels or changing warp geometry can invalidate it. The editor then offers a fresh scan. Keep full history to recover earlier arrangements and prior passes.

## Rendering, limits and verification

- Existing [monophonic tracking and correction](MUSICAL.md) uses ten-millisecond pitch observations, voiced segmentation and pitch-synchronous overlap-add. Formant compensation applies a shared, bounded spectral gain to the selected channels. Large or unsuitable pitch shifts use the local spectral processor.
- Retiming uses the studio-quality Signalsmith Stretch path. Rigid isolated moves on the same native grid can copy samples directly. Continuous voiced spans share one stretch pass with up to 100 ms of context on each side to avoid a release and attack at an interior cut. The output outside affected spans stays untouched. Playback-rate changes across a warp use the engine’s band-limited phase-interpolated FIR to compensate pitch.
- Native, reversed, variable-speed, paged and monotonically warped clips are supported. The selected stereo pair moves together. Other native channels remain unchanged. To tune one side independently, map it as mono in the clip editor. Printing supports one to eight native channels and a 96 MiB input window including native interpolation margins. Timing edits require an 8–192 kHz source. Dense or extreme maps can exceed the 2,048 timing-span limit or stretch bounds. Select a shorter interval or bounce the mapped source first.
- Pitch targets can move up to 23 semitones from the nearest note within MIDI 0–127. The editor stores up to 2,304 note blocks per pass. Key estimation uses confidence-weighted pitch classes and note duration. A single pitch, overlapping voices, noise, strong harmonics and rapid glides can give uncertain or incorrect results.
- The tests use generated calibration signals. They exercise drag cancellation, shared handles, keyboard entry, solo and A/B, actual remeasurement, protected notes, both presets, chord-aware targets, split and merge, edited MIDI, waveform compensation, channel maps, archive transfer, dry restoration and cancelled jobs. No private recording, real speaker, microphone or hardware interface was used. Listening quality on real vocal recordings requires a separate evaluation.

```powershell
node --import tsx --test tests/vocal-editor.test.ts tests/music-pitch.test.ts tests/music-rhythm.test.ts
node --import tsx tests/vocal-editor-bench.ts
npx --no-install playwright test tests/e2e/vocal-editor.spec.ts
```

On generated 44.1, 48 and 96 kHz bursts, the measured onset and end locations matched all requested edits and the largest interior pitch error was 0.00644 cents. A 222 Hz signal moved across a 1× to 1.5× playback slope measured 222.000000 Hz after compensation. An independent rendered comparison on a 44.1 kHz source with fractional native offset, forward and reverse warp, fades and clip automation found zero difference outside the selected range. In a separate sustained-tone check, the lowest 10 ms RMS around moved splits was 0.2157 at constant playback rate for 0.32 peak-amplitude probes. The left plus right residual on opposite-polarity stereo probes was zero.

The 90-second benchmark uses 90 stereo calibration bursts, 182 timing anchors and 48 kHz source audio. On the Windows test host with Node 24.15.0, detection took 1.594 s, planning 0.011 s, rendering 3.334 s, and WAV encoding and recipe validation 0.314 s. Together that was 5.253 s, or 17.1× program speed. The 16,562-byte JSON recipe included all 90 edits. A separate 1.524 s detector pass found a maximum one-sample discrepancy in the remeasured boundaries. Independent center-frequency measurements found a worst error of 0.113 cents. Peak process RSS including test signals, WAVs and verification was 337.32 MiB. The timings exclude live devices and browser worker transfer.

Headless desktop checks use Chrome, Edge, Chromium, Firefox and Windows Playwright WebKit. Live Web Audio is unavailable in this WebKit build, so only its offline workflow is covered. Browser checks include the editor at 1366×768 and 390×740, an automated accessibility scan, solo and A/B on the supporting engines, and restoration after current-only transfer. These checks do not qualify Safari or a particular physical audio device.
