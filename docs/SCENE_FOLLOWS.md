# Conditional scene follows

Open **Performance**, select a populated cell and choose its **Follow action**.

- **Next scene** uses the next scene on the same track, wrapping to the start when the set has another scene.
- **Stop** silences the track until another launch or a return to the arrangement.
- **Go to scene** selects a named destination within the current set. The connection uses its saved scene identifier, so a rename keeps the link.
- **Weighted choice** gives A and B independent destinations. Each may name a scene, follow the next scene or stop. Set **Chance of A** from 0 to 100. B gets the rest. A zero always chooses B, and 100 always chooses A.

Set **After** to the desired number of cycles, from 1 to 128. A one-shot or non-looping cell follows after one pass. For a four-bar phrase, use a four-bar beat-based cell with one cycle, or a one-bar beat-based cell with four cycles. Beat-based layers follow tempo ramps. Absolute-time audio retains its duration in frames.

**Copy follow to scene** copies the selected rule and cycle count to the scene’s other visible, unlocked cells. Each track keeps its own content, loop mode, clock and gain. Launch the whole scene together for a common draw on simultaneous boundaries. Different durations or cycle counts can produce independent boundary times. An empty slot, deleted named scene, or next action without another scene resolves to a stop. You can deliberately choose the current scene by name to repeat it. The engine schedules each repeat at a later frame.

## See and override a transition

During playback the follow strip shows the selected track’s next transition, or the earliest active rule if the selection has none. It includes the current pass, chosen branch, destination, bar position and exact project frame. Use the destination menu and **Override** to schedule another scene or a stop at that same frame. The replacement applies across tracks following out of the same scene at that instant. The destination must have a corresponding cell for each affected track. **Cancel launch** keeps the previous plan. Another queued launch, a boundary under 75 ms away, or a boundary beyond the current render window may require waiting or using the ordinary launch controls.

The transport compiles up to 60 seconds of ordinary clip placements ahead. A scene launch shares a seed across its tracks. The launch seed and absolute boundary determine each draw, so refreshing the window preserves decisions. The audio engine owns the frame boundary. The display polls the prepared intervals. Stop clears scheduled launches, pending follow display and the refresh timer.

Quantized cell recording can arm while backing media is still buffering. The worklet keeps the pending media request independent of the recording generation. Starting a take or ending it before the first sample preserves that request. The interrupted-start regression holds playback at frame zero until a delayed ready reply, then verifies a 256-frame lead and exactly 384 captured frames across five 128-frame callbacks. Early cancellation yields zero captured frames and the same buffered playback start.

## Capture the result

Enable **Capture launches** before starting. **Finish capture** or transport Stop writes the performance to the arrangement as editable clips in one revision. The in-memory log retains the actual confirmed windows, including manual changes and silence. A cancelled launch has no capture entry. Reopening a captured arrangement plays the resolved clips. Starting another live scene can produce new choices.

If a launched track becomes locked, hidden or unavailable, the edit is held in memory and no tracks are partially printed. Use Undo to restore a removed track, reveal hidden tracks or folders, unlock the destinations and choose **Retry capture**. **Discard capture** requires explicit confirmation. A pending capture is not durable. Keep the tab open until the arrangement has been saved. Hidden numbered takes remain recoverable when a capture replaces their active material.

## Checks

```powershell
npx tsx --test tests/performance.test.ts tests/conditional-scenes.test.ts
npx vite build --outDir artifacts/comp-build
$env:MX_DIST='artifacts/comp-build'
$env:MX_PORT='4791'
npx playwright test --project=chrome --project=msedge --project=firefox --project=webkit --output artifacts/comp-tests/follows tests/e2e/conditional-scenes.spec.ts
```

The generated two-track calibration session crossed a 240 to 300 BPM ramp at frame 171,374 after four bars. The manual override changed both tracks at that exact boundary, then the reopened print reproduced the expected samples. Unit tests cover both probability endpoints, repeated weighted decisions, legacy next/stop, missing and empty targets, interval refresh, both archive layouts, protected tracks and alternate takes. Chrome 150, Edge 159 and Firefox 162 passed all five dedicated browser checks. Windows WebKit passed the editing and restoration check. Its four live checks were excluded because this host has no AudioWorklet there.

These are local scene rules. No peer connection, shared tempo network, participant discovery or remote synchronization is enabled.
