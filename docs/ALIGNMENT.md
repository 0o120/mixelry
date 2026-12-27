# Timing alignment

## Compare related sources

Choose the **target** audio clip. In **Analysis → Align**, choose another clip as the **reference** and select **Measure alignment**. Use recordings of the same underlying signal. A separate performance can share rhythm without sharing samples. For that task use onset and beat tools.

Positive lag means the reference event occurs later in the target's local audio. The report uses 48 kHz project frames and parts per million. **Position only** moves by the median accepted lag. **Position and clock drift** fits one affine relation. **Local anchors** handles supported changes of speed. Corrections are absolute in time. Linked targets detach when applied.

- The chart compares separate verification windows against the active timing proposal. Crosses identify unconfirmed windows. The sample overlay displays a real dry reference channel, aligned target and difference. Choose the start, middle or end to inspect a measured point at one pixel per project frame. Move over the overlay or use its arrow keys for sample values.
- **A**, **B** and **A−B** use the same playback position in the existing transport. Both plans bypass the mixer and clip processing except for timing and channel mapping. A shared −6 dB listening pad leaves room for summation. Switching is smoothed by the engine. Stop restores the previous position and graph.
- **Match level** applies the measured RMS ratio. An inverse-polarity target can be corrected relative to the reference. The polarity switch affects the entire target track and starts off if that track carries multiple clips. If the two clips share a track, the inversion is available for the comparison only.
- **Sampled null** gives the dry difference relative to the reference over inspected windows. The floor is −160 dB. The statistic is neither a full-song null nor an integrated loudness measurement. Edited timing replaces the measured null with a warning to audition the change. The RMS and peak timing errors are recalculated against the retained probes.
- Review, adjust, insert or remove timing anchors. Crossing anchors and rates beyond ±3% are rejected. **Apply alignment** creates one undoable edit, preserving original media and remapping clip-local fades and automation. A lead-in before frame zero is trimmed from the appropriate end of the source. **Reject** discards the proposal without moving a clip.

## Method

Analysis runs in a worker. The default search rate is 8 kHz. Available coarse rates are 4, 8, 12, 16, 24 and 48 kHz. Reference windows receive energy, occupancy and self-similarity checks. Signed, mean-centered normalized correlation finds the strongest offset and its distinct runner-up. A secondary short-window rate sweep reuses the longer operand's FFT when ordinary correlation is weak. Early anchors can recenter the search on long files with accumulated drift.

Fine windows at the project rate estimate local slope from opposite sides of the event and refine its central lag with a subframe peak fit. The longest physically plausible, sign-consistent chain must cover enough of the common audio. A robust pairwise slope and median intercept give the initial clock model. Nonlinear fits require additional support. Adjacent measured tangents can locate continuous bends. Otherwise, adaptive bisection supplies extra observations. Redundant pins are simplified within a 0.28-frame fitting tolerance.

Separate verification centers check the whole overlap and the interior of each proposed anchor interval. A sustained plateau followed by a different plateau, an abrupt splice or incompatible dry channels can veto the correction. Long-period repeats are checked to a bounded 12 seconds. A successful match still calls for listening, especially near an edit or unmeasured endpoint.

For a reference-local frame `x`, target time is `x + lag(x)`. The inverse maps target boundaries back to the arrangement. Integer placement keeps the fractional component in source coordinates. Existing monotone source warps compose with the new map. Verification uses the live renderer's interpolation through `AudioRegion` and actual channel samples at selected centers. Original performance data stays untouched until the user applies the result.

For reverse playback, measurement still operates in audible time order. The correction mirrors each stored anchor through both the original and corrected last-sample coordinates. Source warp positions remain ascending. The source offset represents the phase of the last audible sample, so a fractional fit can shorten the result by one frame to avoid reaching before the original data. A clip that sounds different when reversed must still pass the same independent timing and signal checks.

## Evidence and boundaries

```powershell
npx tsx --test tests/analysis.test.ts tests/align.test.ts
npm run build
npx playwright test tests/e2e/analysis.spec.ts tests/e2e/align.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit
```

On 2026-12-26, 12 existing analysis tests and 19 alignment tests passed on deterministic, generated signals, including a mapped pair with strong unrelated signals on unused channels. The 44.1/48 kHz three-bend fixture needed five timing anchors. A dense sweep found a maximum error of 0.0221 project frames, verification RMS of 0.0075 frames and sampled dry residual of −20.98 dB. The nonzero null includes the fixture's independent linear interpolation and rate changes. A one-hour synthetic, lazy-read signal recovered 1,024 frames of delay and 319.99999 ppm against 320 ppm. It read 26,502,496 bytes, with a largest individual slice of 4,654,100 bytes. This workload generated requested windows on demand. It did not read a physical file or measure a hardware clock.

An early fit bridged an abrupt 200-frame splice between reliable probes. The regression now rejects that jump, plus 8- and −4-frame edits. Additional cases cover opposite polarity, long and short repeated blocks, silence, sparse impulses, inconsistent stereo sign, unrelated signals, smooth rate changes, mixed rates, streaming and cancellation.

The three new UI journeys passed on Chrome, Edge, Firefox and Windows Playwright WebKit. A test-only analyser on the existing worklet measured nonzero A and B and then zero peak difference while still playing on Chrome, Edge and Firefox. WebKit lacked live audio in this environment. The tests also checked a 0.25-frame anchor edit, crossing rejection, one-step undo and redo, portable content and reload. The unchanged original visual alignment test passed on Chrome.

The additional reverse-playback UI test aligned a delayed copy by 4,321 frames, inverted the target track, undid and redid placement, reopened the project and rendered a float mix. An independent FFmpeg decode measured a zero peak over the entire overlap and a 0.49057 peak in the remaining reference-only tail across all four browser targets. Unit tests also verify mixed-rate fractional source coordinates, existing warp composition, nonlinear drift and rejection of different reversed signals.

Windows can overlap and are sampled, so these checks cannot rule out every intervening edit. An inferred rate map changes pitch with timing. Use a separate stretch render for pitch-preserving changes. Picture-linked targets require an audio bounce. No claim is made for unrelated musicians, very sparse sources or proprietary editor compatibility.
