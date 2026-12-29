# Review picture changes

Choose **Video → Picture changes** or find it with Ctrl+K. Keep a portable backup of the original mix before applying editorial revisions.

## Supported input

Choose or paste two UTF-8 [CMX 3600 edit decision lists](https://github.com/OpenTimelineIO/otio-cmx3600-adapter/blob/main/README.md). The current implementation reads one picture track with constant-speed straight cuts. Each event needs a numeric event number, reel, track, C transition, source in/out and record in/out timecodes. It recognizes title and FCM headers, black and gaps. FROM CLIP NAME and SOURCE FILE comments can help distinguish AX sources. A path in a comment is never followed. The app skips audio-only events. Flatten dissolves, nested timelines and speed changes in the source editor before exporting the EDL.

Use the same rate and frame labeling for both lists. For a film or broadcast start such as 01:00:00:00, set the timecode corresponding to project sample zero. Leaving the field blank uses the earlier first record start across both lists. The drop-frame setting is available for 29.97 and 59.94. The parser checks the header, rejects skipped labels, and converts real frame counts to project samples at exact rational rates.

Each input is bounded at 2 MiB and 2,048 picture events. Dense overlapping matches and large automation expansions have additional limits. Split long programs into reels when needed.

## Match and review

- **Same** and **Moved** compare a matched span against the old record position. A shot can split across several source matches. **Repeated** indicates an already used portion of the old event.
- **Ambiguous** requires a selection. Choose the earlier event using its timecode and the available picture handles. Empty space is also an explicit choice. The app never decides between multiple valid performances by their current order.
- **Inserted** and **Gap** add time without copying a source clip. Processing tails can ring through a gap. New picture for those events must be supplied separately. Review **Deleted intervals** for removed old material.
- Click a row to compare original and proposed audio at the new time. Switch **Automation**, **Markers and dialogue**, and **Reference picture** as needed. Linked picture always follows its sound. The musical tempo map remains at its existing positions. A split dialogue line retains its take references and requires another approval.
- **Download cut review** writes the choices, unresolved matches, handles, timecodes and omitted intervals. **Create recut branch** activates a separate version. Undo returns to the original cut. Save full history to keep both.

## Timing checks

The layout copies complete source intervals and preserves both channels. At fractional rates two equal-duration shots can span different numbers of audio samples depending on their absolute position. The app trims or pads at most one boundary sample for a matched interval and reports the count. It never consumes the next shot’s first sample to fill the gap. Hard edits can still need manual fades.

Generated fixtures in [conform.test.ts](../tests/conform.test.ts) and [conform.spec.ts](../tests/e2e/conform.spec.ts) verify repeated sources, partial overlap, blank intervals, deletion, related microphone/automation positions, dialogue approval, effect spotting and branch recovery. Exact render comparisons covered 24, 25, 23.976, 29.97 DF and 59.94 DF. The two list fields operate offline.
