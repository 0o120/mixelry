# Standard MIDI Files

Open one `.mid` file through the file picker or drag it into the arrangement. mixelry recognizes the `MThd` signature. Use the piano roll’s **Export MIDI** button or the command palette’s **Export MIDI file** for type 1. Choose **Export type 0 MIDI** to combine the channel events into a single track. Save a full `.mixelry` project as well to retain instruments, recordings, versions, effects, inactive patterns and editor-specific controls.

## Timing

An empty session takes the imported name, tempo, meter, key and time division. A later insertion leaves the destination tempo map in place. The file clock determines how the imported performance fits.

| Input division                       | Placement in an existing arrangement                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------- |
| Quarter-note pulses, 1 to 32,767 PPQ | Keep musical offsets and durations relative to the insertion beat.                     |
| SMPTE −24, −25 or −30                | Keep elapsed time at 24, 25 or 30 frames per second relative to insertion.             |
| SMPTE −29                            | Keep elapsed time at 30,000/1,001 frames per second. Drop-frame timecode skips labels. |

The low byte of a SMPTE division gives ticks per frame, from 1 through 255. For example, −25 with 40 ticks per frame represents one millisecond per tick. The implementation follows the [MIDI Association SMF specification](https://midi.org/standard-midi-files-specification), [Microsoft’s description of MIDI timing](https://learn.microsoft.com/en-us/windows/win32/multimedia/timing-information) and the fractional rate in [SMPTE ST 12-1](https://pub.smpte.org/latest/st12-1/st0012-1-2014.pdf).

All track data is collected before the conductor map is applied. Simultaneous conflicting tempo, meter or key changes prefer the earliest track, then the final change at that position within it. A missing initial tempo or meter defaults to 120 BPM or 4/4. Clock-based positions become fractional 960-PPQ project ticks by integrating each tempo interval. When placing into another session, note starts and ends, controller positions and markers pass through real frame time and the destination tempo map. Subsequent tempo edits can move the resulting MIDI performance like any other musical clip.

The optional FF 54 SMPTE offset on the first track keeps its original five bytes in the project. It describes the timecode origin. It does not insert leading silence, move the studio playhead, control a video track or enable external synchronization. **Importing into an existing arrangement keeps that arrangement’s clock and origin.**

## Event fidelity

- Track names, markers, cue labels, key signatures, meter changes, metronome clock counts and notated 32nd-note counts survive the supported round trip. Metadata handling is described in the [SMF event reference](https://midimusic.github.io/tech/midispec.html).
- Unreleased notes on a given key and channel form a queue per source track. The oldest attack takes the next release. This retains repeated attacks and their explicit release velocities. A zero-velocity Note On remains a zero-velocity Note On on export unless its release velocity is edited. SMF has no separate note identity to disambiguate an arbitrary release order for overlapping attacks on the same key.
- Tied timestamps retain ordering when a normal controls-first, releases-next, attacks-last sort would change the performance. Examples include pressure immediately after a new attack and a retrigger immediately before the older key release. New material uses the normal ordering. Type 0 merges tracks and cannot keep separate matching queues for identical keys on different tracks sharing a channel.
- An attack and release at the same instant use a short positive display duration, no longer than one project tick or one quarter of the original file tick. Export keeps the original instant until the user changes the duration. Splitting, tying and repeating notes clear obsolete event hints. A dangling attack closes at the end of its track, with a minimum of one source tick. An unmatched release is ignored.
- Controller messages retain channel and value, including bank select, damper pedal, expression, per-key and channel pressure, program change and signed 14-bit pitch bend. Controller-only tracks survive. File channel numbers are zero-based. The editor displays channels 1 through 16.
- A stepped tempo uses the nearest representable microsecond period. For a tempo ramp, export integrates each interval and carries rounding error into the next interval. The step length is at most 1/32 quarter note where the output grid permits. Steeper ramps can use shorter intervals. The final tempo point can jump independently of the ramp endpoint.

## Trimming and extending MIDI

Drag a MIDI edge inward to hide notes and controllers. Drag it outward to reveal them again. Both halves of a split keep their own handles. With right-edge repeat enabled, extending a single part reveals its remaining material, including silent time, before starting the first repeat. Moving a clip can change how much of the left handle fits before the clip. The project begins at frame zero.

Ctrl-dragging an edge stretches the visible performance and the hidden portions together. The editor maps both ends of each note and each controller position through the tempo curve in project frames. The resulting positions can have fractional ticks. Ordinary tempo edits and clip moves preserve musical offsets. Pattern variations retain independent notes and controls.

A note crossing a trim boundary keeps its ID. Editing its pitch, channel, velocity or expression affects the whole note when the handle is revealed. Changing the visible note’s timing commits those edited endpoints. Deleting the visible fragment prevents the old tails from recreating it. A controller exactly on a split belongs to the right half. A final controller on the original end returns with the full length.

**Both full and current-only project files retain hidden MIDI events.** Anyone receiving either file can extend the clips. To share only the active MIDI performance, use MIDI export. Rendered audio, MIDI output and Standard MIDI Files use the visible events.

### Project representation

`MidiClip.midiWindow` stores the hidden extents `before` and `after` in ticks. The optional `active` payload contains wholly hidden notes and controllers in their original insertion order, with coordinates relative to the full part. A boundary note needs only its ID and original timing. The visible event supplies its musical data. Inactive variations carry the same sparse payload in `Pattern.midiHidden`. Duplicating a pattern assigns new IDs and updates its boundary records. Restoring both edges removes the window. Older projects without these fields open as before. Previously discarded events can only be recovered from a retained earlier revision or source.

The timeline passes `true` as the sixth argument to `sliceClip`, as does `splitAt`. By default, a new internal slice has no hidden payload and an existing cropped window stays editable. Passing `false` explicitly produces a disposable crop for a generated partial repeat. `midiRoom(clip, side, map)` returns the available extension in whole project frames at the current position.

## Format boundaries

`readMidi`, `placeMidi` and `writeMidi` are in `src/smf.ts`. New sessions export at 960 PPQ. Imported sessions use their preserved time division by default. The optional third argument to `writeMidi(song, kind, division)` accepts a complete 16-bit division word. Event times are rounded once on that output grid. An ordinary positive note duration gets at least one output tick. A coarse imported division can quantize later edits. Long silent spans use empty text events when necessary to stay inside the four-byte delta-time limit.

The parser supports synchronous file types 0 and 1. It rejects type 2, unsupported clocks, incomplete events, invalid running status, malformed lengths and invalid timecode labels. It skips system-exclusive data and unfamiliar metadata without forwarding them to hardware. System-exclusive and proprietary state, lyrics, score engraving, program-to-preset mapping, probabilities, inactive variations and the names of empty tracks are outside this interchange. An imported drum-only track on channel 10 uses the drum instrument. Other imported tracks get a local instrument that can be replaced. Export processes active unmuted MIDI clips and their generated MIDI routes. A mixer mute does not discard that track’s underlying MIDI part.

Both directions cap file size at 32 MiB and events at two million. The project position limits are 10 billion musical ticks and one trillion 48 kHz frames. One exported ramp is limited to 250,000 tempo events. Timing fields and order hints are checked again by the portable and local project readers.

## Grooves and note chain

Open **Grooves** in the piano roll or search for **Grooves and note chain**. Choose the active MIDI part. The piano roll and score keep showing the written performance. The chain changes what the instrument plays and what MIDI export writes.

1. **Capture** measures the original MIDI part at the chosen grid. Give the groove a name and choose a cycle of one, two, four or eight measures. The grid must divide that cycle evenly. Repetitions contribute the median timing displacement and velocity at each position. Alternatively, open **Analysis → Beats**, detect the onsets, adjust the guide and choose **Save groove**. Audio uses a four-beat cycle with four slots per beat.
2. Select the project groove, check the destination parts and choose **Assign groove**. Reassigning the same template preserves existing strength settings. Unmeasured slots leave the destination attacks alone. **Shared depth** scales every assignment. At zero, the groove passes through its input notes exactly. Other enabled steps continue to run.
3. Select a destination in **Active MIDI part** and edit the groove step’s timing and velocity amounts independently. The green bars show measured velocity. The blue dots show timing relative to the vertical grid. To delete a template, remove its assignments, including stored playlists, frozen material and live cells.
4. Add quantize, swing, humanize, transpose, chord, ratchet, arpeggio or echo steps. Use the arrows to change order and the power button to bypass a step. **Bypass** skips the whole chain. Humanize uses the stored seed and step position. An arpeggio walks the part’s written pitches, sorted from low to high, over the span from first attack to last release. Use linked MIDI generators when the arpeggiator should follow currently held pitches.
5. Compare **Source** and **Chain** on the active instrument. **Print to new part** creates a separate editable clip at the same position and mutes the source in one undoable edit. The printed clip holds the generated events directly. Its source retains inactive variations, hidden handles and the original note chain.

Playback, linked instruments, live MIDI output and SMF share one deterministic processing path. Controller timing stays on the original clip clock. Loop copies with the same source events and seed use the same random offsets. Per project, the template library accepts 256 entries with up to 256 slots each. A chain accepts 16 stages. Before allocating output, the software checks conservative bounds of 262,144 processed notes and eight million event visits across active chains. For a very large score, print sections or bypass a high-repeat step.

Run `npx tsx --test tests/groove.test.ts` and `npx playwright test tests/e2e/groove.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit` after building. On 2026-12-27 the generated test verified identical renderer samples and SMF bytes before and after printing a seeded chain feeding a linked instrument. All twelve browser cases passed. Browser tests covered captured audio and MIDI templates, per-part strength, shared depth, reorder, bypass, MIDI export, undo and reload. Chrome, Edge and Firefox also switched the live audition. Windows Playwright WebKit exercised editing and export.

## Verification

```powershell
npx tsx --test tests/midi.test.ts tests/midi-window.test.ts tests/controller.test.ts tests/expression.test.ts
$env:MX_SMF_JAVA='1'
npx tsx --test tests/midi.test.ts
Remove-Item Env:MX_SMF_JAVA
npm run build
npx playwright test tests/e2e/smf.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit
```

The optional independent test uses an installed JDK 17 or newer in source-file mode. It creates one temporary Java source file and removes it after the check. Generated MIDI bytes go through standard input and output. It opens no audio device and reads no private files.

Window tests cover 128 generated nested trims through tempo ramps, both stretch directions, deleted and edited boundary notes, alternate patterns, linked copies, malformed records and full and current-only transfers in both project layouts. The renderer’s samples, outgoing MIDI messages and exported SMF bytes matched the same clip with its hidden payload removed. On 2026-12-26, a Node 24 Windows run trimmed 32 clips with 24,576 events in 2.49 ms median and 6.49 ms p95 over 30 measured iterations. This measures the edit calculation only. A 60-tick crop retained eight hidden notes and four controllers per clip.

On 2026-12-26, [Java Sound](https://docs.oracle.com/en/java/javase/22/docs/api/java.desktop/javax/sound/midi/MidiSystem.html) on JDK 22.0.1 independently parsed all 150 generated channel packets in ten files spanning types 0 and 1, PPQ and the four SMPTE rates. It wrote the sequences back for a second import. The tests verified time division, tick counts, track count, release velocity, same-tick ordering, control values and SMPTE offsets. Long synthetic timing probes passed all four divisions. At 80 ticks per frame, 8,640,000 ticks of −29 material ended at exactly 172,972,800 project frames.

A 96-quarter ramp from 120 to 54 BPM with a jump to 180 BPM at the endpoint had 0.0834 frame maximum deviation across 30,721 checked positions. A run with 20,000 overlapping same-key attacks and 20,000 releases took 42 ms to read and 44 ms to write under Node 24 on the local Windows host. Every release was checked after reimport. Timings vary with system load.

Both production UI cases passed Chrome, Edge, Firefox and Playwright WebKit. They include actual file-input import, event order checked directly in downloaded bytes, an instantaneous note resized in the piano roll, undo, reload, both output layouts, an invalid clock rejected without replacing the open project and wall-time placement at 90 BPM. Physical MIDI input, output, device latency and timecode synchronization are separate from file interchange.

## Web MIDI transport and note ownership

The **MIDI devices** panel asks for access without SysEx and connects only selected ports. Incoming channel messages go through the channel filter. Repeated attacks on the same channel and pitch retain first-in, first-out destination IDs even across a track selection change. Panic clears destinations. Leaving an input port ends its remote transport. Cancelling a pending connection ignores a late permission result.

[MIDI 1.0 system messages](https://midi.org/summary-of-midi-1-0-messages) define 24 pulses per quarter note and six clocks per Song Position Pointer unit. At 960 PPQ one clock is 40 ticks. The scheduler works in half-open frame ranges. It maps each tick back to a rounded project frame before deciding which queue owns a pulse. A 14-bit pointer is sent low byte first with Continue for nonzero sixteenth positions. Positions inside a sixteenth are rounded down, and playback in the first sixteenth sends Start. Beyond 16,383 sixteenths, the app stops the outgoing clock to prevent a wrapped pointer. Output uses [MIDIOutput.send](https://developer.mozilla.org/en-US/docs/Web/API/MIDIOutput/send) timestamps over an 80 ms lookahead. The operating system, the receiving device and delivery jitter remain outside this schedule.

The receiver uses the browser's message timestamp, including when the device sends timing with transport stopped. A window retains up to 73 observations. It uses the median of 24-interval spans to estimate the clock period, then measures absolute residuals against a fitted phase. A result needs at least 25 pulses, a tempo between 20 and 400 BPM, a 95th percentile residual below the smaller of 4 ms and 24% of a period, and no deviation greater than 75% of a period. A pause above 280 ms starts a new window. A 600 ms absence counts as clock loss. A manual, undoable match is available only on stopped, writable single-tempo projects. Incoming events never rewrite tempo data.

Incoming and outgoing transport clock are mutually exclusive. Remote follow is session-only, opt-in, and implements Start on the next pulse, stopped-position pointers, Continue and Stop. Local edits, playback, recording and previews take priority. On clock loss the receiver stops only ordinary playback that it started and still owns. It shows estimated playhead offset. The audio engine runs from its own device clock throughout. There is no continuous speed adjustment, hardware phase lock, MIDI Time Code or sample-accurate external sync claim.

tests/midi-clock.test.ts checks every representable position, timing outliers, loss and a 128-beat map with 3,072 clock pulses through ramp and step changes. tests/e2e/expression.spec.ts exercises synthetic ports, a measured 125 BPM clock, remote cue and Continue, lost clock, protection during MIDI capture, output ordering at position 2 and a cancelled access request. The nine targeted cases passed in Chrome, Edge and Firefox on 2026-12-26. No real port was contacted.

## Recovered performances

The browser recording path saves timestamped input events and the originating clock in a separate local journal. Live cells and the MIDI devices panel show when the first checkpoint is pending or saved. The **Recording MIDI** button in the project bar gives the same information on hover. A saved checkpoint means that recovery can start from the first committed packet. Later events and the end of a held note may still be in flight. Normal recording creates one edit when the take ends. The app removes the journal after confirming that the saved project includes the edit. The Projects dialog can restore a checkpoint to an independent instrument track or download a type 1 SMF with the original tempo map. A downloaded file leaves the checkpoint intact. A live-cell interruption can be recovered without replacing the cell or another arrangement clip. See [storage and limits](STORAGE.md).

The transport samples frame and loop pass at the incoming event time. A held input crossing a wrap is split at the loop ends. If one continuous held key spans a complete repeat, its covered portion is stored once to avoid overdubbing that key on itself. Distinct note-ons remain independent. A channel's All Sound Off or All Notes Off closes only that channel's held keys. The timer advances even when no new controller events arrive. The last uncommitted events can be lost if a tab is terminated.

## Keep last phrase

Played an idea before pressing Record? Choose **Keep last phrase** beside Record, in MIDI devices, or through Ctrl+K. The review shows the instruments, input types, duration, proposed timeline position, notes and controller activity. **Refresh** updates the review with newer input. **Audition** plays the recovered parts on their own. **With song** plays them with the arrangement. Stop or close the review to return to the project.

- **Last phrase** starts after the most recent two seconds of silence. Notes held by the sustain pedal count as sounding. The bar choices cover the end of the latest performance, up to 64 bars. An earlier note still sounding at the left edge starts there, with the latest relevant controller state.
- While stopped, the app measures elapsed time between inputs and starts the phrase at the original playhead. During playback it uses the transport frame for each input timestamp. Loop passes are laid out in order so that a note held over several passes has one continuous duration. The existing loop and tempo remain unchanged. Disable looping to hear a recovered clip that extends beyond the loop end.
- Choose **Current playhead** to move the phrase. The app converts both edges of every note through the destination tempo curve to preserve elapsed time. **Insert phrase** adds one part per receiving instrument, or one new instrument track per part, as a single undoable edit. New tracks copy the available instrument without its separate drum-output routing. A missing instrument gets the default synth.
- Held keys and pedals close at the captured end. Repeated presses of the same pitch retain their individual velocities, channel and release order. A seek, panic, disconnect, transport change or new MIDI take separates performances. Review can still retrieve the last segment containing notes.

**Privacy.** Recent MIDI history starts on for the instrument inputs you use. It runs only in this tab, without requesting microphone or MIDI permissions. A device contributes only after you connect and select it. The typing keyboard and on-screen keys work without a device. Mapped controller commands, editor note previews and input during a MIDI recording are excluded. No hardware name, port ID, audio or raw keystroke is stored in the history.

Use **MIDI history settings** to choose participating inputs. A change clears the buffer. **Clear history** leaves the settings in place. **Turn off and clear MIDI history** is also available directly in command search. The browser remembers only the on/off options. Switching projects, reloading or closing the tab clears the performance. Only inserting a phrase puts its events into the project's normal save and undo history. The explicit recording journal described above operates separately.

The in-memory ring retains at most five minutes and 32,768 messages. It takes whichever limit arrives first. Very dense input can therefore shorten the time available. The review warns when its oldest retained segment was truncated. An evicted attack cannot steal the release of a later repeated note.

Run `npx tsx --test tests/phrase.test.ts` for generated clock, expression, ownership, bar selection and eviction checks. Run `npx playwright test tests/e2e/phrase.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit` after building. On 2026-12-27, five production journeys passed in Chrome, Edge and Firefox. The compact settings and privacy check also passed on Windows Playwright WebKit. Its four live-worklet cases were excluded. Tests used virtual ports, verified the project database before insertion and checked the downloaded result. Physical-device latency and Apple Safari remain unverified.
