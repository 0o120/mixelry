# Comping a performance and editing drum timing

All positions in these editors are 48,000 Hz project frames. At that rate 48 frames equal one millisecond. Native source offsets stay at each recording’s own sample rate.

## Choose phrases across microphone takes

1. Record several loop passes, select the active audio clip and open **Editor → Takes**. Each row is one pass. The colored ribbon above the rows shows the current audible sequence. Short final passes occupy only their recorded time. The take editor displays up to 16 waveforms per page.
2. Check **Link mics** or the microphone count first. Tracks captured together in one new loop recording already share a take number and a recording ID. Older independent stacks stay independent. To link them, check the desired tracks, choose the appropriate set on each and press **Apply**. Check their pass numbers and alignment before editing. This control also removes links.
3. Drag across a waveform to choose that interval on every linked track. Either drag direction works. Shift bypasses snapping, and the zoom buttons support finer placement. A click without a drag seeks. During playback the draft passes through the normal audio graph. Release once to commit or press Escape to cancel. A locked track, missing pass or short recording stops the edit and names the affected microphone.
4. Drag a seam handle in the ribbon to move the transition, or focus it and use Left or Right for one frame. Shift moves ten frames. Enter opens exact frame and fade controls. The fade uses equal power with its center at the seam. The available source handles and shorter adjacent phrase determine the maximum shared length. Zero frames gives a hard cut. An odd fade puts the extra frame after the center.
5. For a keyboard-only phrase, focus a take waveform and press Enter, or open **Range**, choose the pass, enter **From**, **To** and **Fade**, then use **Preview**, **Before** and **Apply**. The preview includes a quarter second on either side. Leaving the editor ends that comparison. An edit to the whole group creates one history entry.

The numbered buttons audition complete passes by switching the active material in a normal edit. **Edited comp** brings the assembled sequence back. Ratings belong to the individual recording. Ordinary timeline selection also includes a uniquely matching visible peer, allowing a shared trim. Hidden alternates remain muted and preserve their original recordings. Starting a fresh comp from a numbered take replaces the previous comp in that revision. Undo or Versions can restore it.

**Comp range** still copies the timeline selection using fades contained within the range. It preserves the exact shape outside that range, including an earlier blend. A manually layered comp, split through a fade, gap, or modified source map may no longer have an unambiguous two-part seam. Use **Comp range** there, or return to an intact numbered take before making a new swipe.

## Move a kit using one guide

1. Select a microphone clip or a comp phrase. Open **Analysis → Beats → Drum timing**. The microphone count opens the participating tracks. Members of the selected take stack or edit group stay together. Include other visible microphones explicitly. Check that the recordings cover the interval.
2. Choose the kick and, optionally, snare guide. **Detect hits** reads the audible pieces before track processing, including clip level and crossfades. It runs in a local worker and supports resident or streamed sources. Select up to 120 seconds for a scan. **Use hits** reads existing clip markers. A selected comp is analyzed across its visible phrases. Time selection narrows the operation.
3. Review the proposed guide. The upper and lower stems distinguish the two sources. Amber marks identify merged, weak or closely spaced attacks. Observations within **Merge** are clustered by distance from the first member, and the strongest supplies the reference. The reference menu shows the microphone, absolute frame and relative strength. Merged or uncertain hits start deselected. Change the merge window to rebuild the guide. This resets individual targets.
4. Select all, clear detections only, or none. Use **Move** to include individual attacks. Click or use the arrow keys to visit a hit. Drag its target to the grid or hold Shift for free placement. Shift with Left or Right nudges one frame. An exact target overrides quantize strength for that hit. The movement limit always applies. **Use grid** removes the override.
5. Set **Pre-roll**, **Limit**, **Fade** and the curve. Leave more pre-roll than the earliest microphone lead. Protect an interval with **Protect** and exact frame bounds. Protected and unselected hits stay in place. For closely correlated adjacent material, linear fades preserve a constant level. Equal power can add level where both sides are in phase.
6. Check the total movements, shared cuts, fill and trim. The hit preview plays a short local comparison. **Preview** and **Before** audition the group across the chosen interval. **Apply timing** makes one revision across all tracks. Undo restores the original clips and source alignment.

The edit uses shared time shifts and overlapping native slices. A shift change of `d` frames needs a common dry corridor at least `abs(d) + fade` frames long. The planner looks between protected attack windows on every track and chooses the latest available corridor. Positive changes borrow the incoming pre-attack audio. Negative changes remove part of the existing tail. The first and final intervals return to zero displacement. No filler file, synthesized silence or new stretch is generated. A missing source, insufficient dry interval, locked member, conflicting layer or stale proposal stops the operation. Reduce the movement, fade or pre-roll, restore a handle, or leave a questionable attack in place.

The guides are a review aid. Undetected attacks can move with the surrounding phrase. Grouped edits preserve the clip maps, while track automation stays at its project time. A linked picture must be detached first. Commit or cancel other recordings, previews and pending stretches before editing. Guide choices are temporary. The resulting editable slices and their retained numbered passes are saved.

## Verification

The tests use generated multichannel tones, pulses and decays. Run the browser commands against an isolated build with local Playwright dependencies installed.

```powershell
npx tsx --test tests/comp.test.ts tests/transient-edit.test.ts tests/arrange.test.ts
npx vite build --outDir artifacts/comp-build
$env:MX_DIST='artifacts/comp-build'
$env:MX_PORT='4791'
$env:MX_PATH='/mixelry/'
npx playwright test --project=chrome --output artifacts/comp-tests/live tests/e2e/comp.spec.ts tests/e2e/transient-edit.spec.ts tests/e2e/visible-takes.spec.ts
$env:MX_COMP_BENCH='1'
npx playwright test --project=chrome --output artifacts/comp-tests/releases tests/e2e/comp.spec.ts -g 'measure 100'
Remove-Item Env:MX_COMP_BENCH
```

The eight-track, four-pass comp fixture compared every rendered sample with an independent equal-power calculation. Three swipes produced shared seams and preserved the known 13-frame offsets between consecutive microphone impulses. The 44.1 kHz source check round-tripped a 311-frame fade at project frame 35,879, then trimmed all outer edges. The timing fixture merged 48 kick and snare observations into 24 hits, moved 20 and protected four. Each of the eight reopened channels contained 24 tagged impulses at the expected offsets, with no inserted zeros in the nonzero background. A separate combined test moved a common attack after a linked swipe while keeping the other events and all four original passes.

On this shared Windows host, Chrome 150 at 1,366 × 768 completed 100 eight-track releases. Fifty used two-second passes at 48 kHz and fifty used 30-second passes at 8 kHz. The median time from pointer release to the first animation-frame callback with no active draft or blocking overlay was 6.8 ms, p95 was 9.5 ms and the longest was 15.8 ms. The test waits for a browser save afterwards. These measurements exclude output-device delay, panel scan time and display scanout. Physical microphone recording, listener judgment, touch handling and screen-reader use still require hands-on checks.
