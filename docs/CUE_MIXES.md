# Two performer cue mixes

Open **Mixer → Cue mix**. Choose **Cue A** or **Cue B**. An earlier project’s existing cue opens as A.

1. Choose **Create cue** or **Create cue B** to monitor the master at −12 dB. If the other cue exists, you can copy its current routing and levels. Name each performer so the two balances are easy to identify.
2. **Follow master** includes the master’s processing. **Copy channel balance** replaces that tap with individual post-fader sends from the tracks and buses directly feeding Master. Enable other sends as needed. Sending both a bus and its inputs can double the same audio.
3. Each send taps after inserts. **Pre-fader** sends exclude track balance, pan and fader. Track mutes and solo routing still apply. Set the performer’s send levels, cue fader and click independently. Raw device monitoring stays on the main listening path.
4. **Listen to cue** and **Listen to cue B** switch the local listening feed with an 8 ms transition. Use isolated headphones to make that audition private. **Return to main** restores the main feed. Neither cue is recorded in an internal bus print or included in the offline master or stems.
5. For an independently routable destination, stop playback, open **Separate cue output** or **Separate cue B output**, and choose a distinct headphone device. Start at a low trim. Each destination needs its own explicit selection. One output cannot be assigned to both performers. Where a browser exposes no separate device, use the local audition controls. The device trim and output identifiers stay in this session. Project history stores the named mixes, sends, levels and click choices.

## Disconnect and timing

The destination starts muted. The host checks the selected sink, stream, context and safety trim before unmuting. Known aliases of the main device are filtered when the browser exposes their grouping. The host mutes on a device-change notification, checks enumeration and sink identity again, and disconnects with a warning if it cannot verify the route. A 150 ms watchdog also checks stream and endpoint state. A failed or cancelled route never requests the default sink. Manually reconnect after a loss.

Browser notifications can lag an operating-system change. Device names, aliases and driver fallback can differ by platform. The application cannot guarantee physical isolation before a browser reports a change. Verify actual routes and unplug behavior at a low level with the intended hardware before relying on them in a session. No physical destination configuration has been qualified here.

**Monitoring delay** distinguishes processing compensation and the browser’s main-output estimate from an optional internal measurement. Stop playback, disarm live inputs and disconnect separate cue streams first. **Measure internal delay** compares four generated pulses in the same AudioContext with their return through an isolated MediaStream. Only digital silence reaches the destination. The result reports a median and range in native frames. Same-frame delivery is possible within one browser graph. The measurement excludes converters, an external sink, the driver, the headphone amplifier and physical round-trip delay. Use a physical loopback for those.

## Implementation

`Song.cue` and `Song.cueB` use the same mix type and validation. The processor produces the main stereo pair and two independent stereo pairs. Cue B creates send buffers, graph alignment lines, transition history and monitoring nodes on demand. Changes to cue and send gain or pre/post selection use the existing 5 ms smoothing. Both clicks use the project’s metrical event clock. Clicks and cue faders are applied after capture. The resource estimate includes cue send and sum buffers and additional B transition storage. The actual delay-line memory depends on each channel’s path through the current mix.

The live API accepts `'a'` or `'b'` as the optional bus in `setCueMix(mix, bus)`, `cueStream(bus)`, `releaseCueStream(bus)` and `auditionCue(enabled, bus)`. Omitting it selects A. The current local selection is `auditionedCue`. The boolean `auditioningCue` remains available. Peak meter keys are `cue` and `cueB`.

Both cue faders and click gates continue moving during count-in. A stop or seek settles any pending removal before another take can start. A change to an unrelated send or a graph replacement preserves the remaining samples of an active level ramp. A replacement waiting for streamed source pages also receives current cue edits, so delayed activation cannot restore discarded routing.

The variable-quantum signal regressions check the 240-sample fader ramp at 48 kHz during a three-beat count-in, a handoff 64 samples into a move, a second take immediately after removal, and a delayed media swap. These tests compare both performer outputs and retain separate master and internal recording checks.

## Verification

```powershell
npx tsx --test tests/engine-cue.test.ts tests/engine-dual-cue.test.ts tests/engine-continuity.test.ts
npx tsx tests/engine-cue-bench.ts
npx vite build --outDir artifacts/comp-build
$env:MX_DIST='artifacts/comp-build'
$env:MX_PORT='4791'
npx playwright test --project=chrome --project=msedge --project=firefox --project=webkit --output artifacts/comp-tests/cues tests/e2e/cue-pair.spec.ts tests/e2e/cue-output.spec.ts
```

The dual-bus tests compare master and tap samples at 44.1, 48 and 96 kHz. They cover unequal insert latencies, independent clicks, pre/post positions, removal ramps, interrupted graph fades, one-cue sessions, scheduled scenes and cancellation. The browser run used generated PCM and isolated profiles. Chrome 150 and Edge 159 routed two real digital streams into simulated speaker targets. Losing one target and then changing the other target during capture stopped the affected streams. The recorded master stayed at the expected value in every sample. A pending route could be cancelled, and a local B audition remained selected when external A disappeared. No operating-system output was selected.

The initial four-browser run passed eleven applicable checks. Firefox and Windows WebKit omitted the Chromium-specific routing simulations. Windows WebKit also omitted the live bridge. Chrome and Edge reported 992 frames at 48 kHz for the internal bridge, approximately 20.67 ms. Firefox returned the same frame for each pulse. All four browsers reopened the two saved balances.

One direct Node benchmark on the shared Windows host used 32 resident stereo tracks and 1,560 measured 128-frame blocks at 48 kHz per case. With no cues, one cue and two cues respectively, p99 wall times were 0.128, 0.198 and 0.230 ms against 2.667 ms per block. No measured callback exceeded budget in that run. The master matched across all 230,400 stereo frames. The benchmark excludes driver, browser scheduling, decoding, additional inserts and external device latency.
