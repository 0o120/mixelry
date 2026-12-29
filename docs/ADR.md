# Dialogue and effects

Open **Video → Dialogue and effects** or search for **Dialogue and effects** with Ctrl+K. Import a picture first to see it in the prompt. You can also rehearse and record against a blank screen.

## Set the picture clock

Choose the rate of the cue sheet and the timecode of project sample zero. At 29.97 or 59.94 fps, enable **Drop-frame timecode** for drop-frame labels. A one-hour origin lets `01:00:00;00` refer to project zero. This clock stays with the sheet when more lines are added. It labels the existing arrangement without changing its speed, tempo or picture settings.

Choose **Import table** and paste a table or select a UTF-8 CSV or TSV. The first record names the columns. This example uses a 29.97 drop-frame clock and a one-hour origin.

```csv
ID,Actor,Character,Text,In,Out
L01,Sam,Guide,"Check one, then two.",01:00:01;00,01:00:03;00
L02,Rio,Pilot,Ready.,01:00:04;00,01:00:05;15
```

- ID, character, text, in and out are required. Actor defaults to character. Quoted fields may contain commas, doubled quotes and newlines. Use a unique line ID for each new row.
- **Import lines** validates the entire addition before creating an undo step. **Add lines** appends to the sheet. **Write a line** can use the current selection or start from the playhead. Once a line has takes, its direct time fields stay fixed so editing the text cannot change a recording's position.
- Use **Actor**, **Status** and search to narrow the list. Previous and next step through matching lines. This browser remembers the selected line ID and whether to resume its actor filter. The script, names, timing, take ratings and approvals live in the project. Save a portable project to transfer them.
- **Export report** writes UTF-8 CSV with each line's clock, take count, approved ID, rating and review state. Spreadsheet formula prefixes are escaped. Importing this report as text into a new sheet never grants approvals or links external recordings.

## Rehearse and record

Select a line, choose the countdown and press **Rehearse**. The picture and script share the transport position. A moving white bar crosses the picture during pre-roll. The number turns into **GO** at the cue. The bar respects reduced-motion preferences. At project zero the missing pre-roll runs as a cancellable silent countdown before audio starts.

**Rehearse** plays the arrangement with the line's previous takes muted. **Listen** plays one isolated take. Both restore the original transport graph and position and leave history untouched. Rehearsal requires no input permission.

1. In **Line input**, choose the configured microphone or an internal post-fader source. **Recording input** opens the shared interface, channel and latency controls. Disarm other inputs first to change the source. A dedicated dialogue track receives the take so unrelated armed tracks stay untouched.
2. Press **Record microphone take** or **Record internal take**. Check the device permission and use headphones for a microphone session. The countdown and streamer are visual only. The monitor disables the arrangement loop and click temporarily. A scheduled punch records the cue range, including any required input-offset compensation. Recording needs a line at least 10 ms long.
3. **Stop recording** cancels preparation or finishes a real partial take. Closing the panel also stops the active line. An empty pre-roll cancellation adds no take. Audio goes through the existing local PCM journal. A successful edit adds both clip and take, and the recovery copy is removed only after the project flush succeeds. An interrupted recording remains recoverable as audio in **Projects → Recovery**. Check it manually before assigning it to a line.
4. **Import take** places the beginning of a file at In. With **Use BWF stamp**, the file must cover In. The original time reference determines its lead-in in native samples, retaining even odd-sample offsets at 96 kHz. A shorter file leaves silence at the end of the cue.
5. Rate each take from one to five or clear its rating. **Approve** makes the chosen clip audible and mutes matching alternates. **Revoke** mutes the choice. Unapproved imports and new recordings start muted. Mixer mute, solo and routing still apply to the arrangement. A moved, missing or replaced clip, a changed mute state or an audible partial recut prompts **Review**. Whole repeated shots can retain independently editable approvals.
6. **Print approved BWF** downloads a stereo 48 kHz, 32-bit float Broadcast Wave covering exactly In through the sample before Out. It uses only the selected clip with its source mapping, fades and clip edits on a fresh unity strip. Other arrangement tracks, track effects, master processing, picture and visual prompts are excluded. An internal recording contains the signal present at its original source tap.

## Position an effect

Use **Set clock for effects** to start without a dialogue table. In **Spot effects**, choose a time-based audio clip. Use an unlocked clip without linked copies, picture, loop takes or dialogue associations. A clip with visible handles may already be trimmed.

1. Enter the sync point as a zero-based source sample, choose a detected transient or use **Sync at playhead** while the playhead is inside the source.
2. Enter a target timecode, choose a line boundary or use **Target playhead**. The arrows step one picture frame. **Preview target** monitors the current arrangement around the target.
3. **Place effect** moves the existing clip in one undo step. The saved sync point stays on the native recording even after trimming a lead-in. **Recall sync point** restores that target and source position. If a trim removed the sync point, restore the handle or choose another point. A placement that would start before zero is rejected.

## Timing and limits

The 48 kHz project clock uses integer samples and half-open ranges. In and out are converted independently from the same picture-frame origin. Calculations use exact rational rates with one nearest-sample rounding, including signed differences for change lists.

| Display rate       | Clock        | Drop-frame support                                                   |
| ------------------ | ------------ | -------------------------------------------------------------------- |
| 23.976             | 24000 / 1001 | No                                                                   |
| 24, 25, 30, 50, 60 | Integer      | No                                                                   |
| 29.97              | 30000 / 1001 | Skip labels 00 and 01 at minute boundaries except every tenth minute |
| 59.94              | 60000 / 1001 | Skip labels 00 through 03 on the same schedule                       |

A semicolon requires drop-frame mode. A colon can also be used with an explicit drop-frame setting. Invalid skipped labels are rejected. Labels count past midnight without wrapping. Broadcast Wave time references count samples from midnight at the file's rate. The operator must use a consistent day and origin.

The table reader accepts files up to 4 MiB, 64 columns and 8,192 characters per cell. A sheet allows 10,000 lines, 256 takes per line and 10,000 effect positions within normal project metadata and local storage budgets. The cue list displays at most 100 entries per page. Picture decoding and display refresh can lag the audio clock. The transport schedules the punch, independently of display refresh.

## Verification

`tests/adr.test.ts` exercises drop-frame boundaries, rational clocks, native BWF offsets, malformed tables, undoable approvals, full and current-only portable transfers, isolated float prints, impulse placement after trimming, reverse and warped mappings, and preserved versus shortened shot links.

`tests/e2e/adr.spec.ts` exercises the production interface with generated cue sheets, titles and impulses. It checks actor resume, two-take selection, the downloaded waveform and report, spotting, browser accessibility, internal worklet recording, cancellation at zero, full sheet traversal and synthetic input release. The live tests require a working browser AudioWorklet. This test session uses no physical microphone, external recordings or measurements of hardware display latency.
