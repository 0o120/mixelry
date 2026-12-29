# Working in mixelry

[Professional workflows](WORKFLOWS.md) covers track exchange, recording and MIDI tools, alternate arrangements, snapshots and releases.

## Get a first sound

Open the studio over HTTPS or from the local server. A new session starts at 48 kHz, 120 BPM and 4/4. Click the name at the top to rename it. On an empty timeline, choose **New** for templates, **Open** for recent projects and portable files, or **Recovery** for unfinished takes and saves. The last browser project normally reopens automatically.

- **Audio** · Drop one or more files into the timeline. On an empty timeline the first drop starts at zero. On an existing project the drop position sets the start. Use **Import audio** for the file picker. Click Play or press Space.
- **Microphone** · Choose **Record**. An empty session creates and arms an audio track. Allow access only to the input you intend to use. Stop to place the take. Use **Input and count-in** to select a different device, a stereo pair or an exposed mono channel. Turn on monitoring only through headphones. Disarm idle tracks to release the microphone.
- **Instrument** · Click **Instrument** or choose a sound in the Library. Click a piano-roll row to draw a note. Play the keys at the left to preview sounds. **Typing piano** enables the A–semicolon row for playing. The drum button creates a kit with a step grid.

Press **Space** to play or pause, including just after clicking Solo, Mute, a fader or a toolbar button. **Enter** activates a focused button. Text fields keep their usual editing keys. The Play button pauses at the playhead. The square stops playback or finishes recording. **Return after stop** returns to the position where playback began. Clicking the clock opens exact positioning. The master button opens the master inspector.

To hear dry audio under the pointer, Alt-drag the ruler or turn on **Scrub audio** beside the grid. Both directions work. Release to seek or press Escape to return. **J** and **K** jog by one second. Shift shortens that to 100 ms. Click the clock for scrub trim and selected-only listening. This preview uses the source edits and fades. Inserts, track levels, instrument notes, microphone monitoring and the click are excluded.

**Shift T** opens the tempo and regions lane. Double-click the graph to add a tempo change. Drag horizontally to move it and vertically to set the BPM. Shift fixes its tick and Ctrl enables fine adjustments. You can also type exact values, select a point with the keyboard and use the arrow keys. Turn on Ramp to interpolate to the following point. In the position dialog you can give a ramp its own end BPM before a jump.

## Stretch one clip or a selection

1. Hold **Ctrl** and drag either clip edge to change its length. Pitch stays fixed by default. Move out to lengthen or in to shorten. The other edge stays put. For a left edge at the beginning of the project, move the clip later first if you need more room.
2. To stretch several clips, Ctrl-click their title bars across the tracks. Hold **Ctrl+Shift** and drag an edge. Each selected clip scales by the same percentage around its own opposite edge. Audio and MIDI clips can be in one selection. MIDI notes and controllers move with the new duration.
3. Read the percentage, new duration of the grabbed clip and number of clips at the pointer. Disable **Snap** for free movement. Release to hear a pitch-preserving preview. High-quality audio finishes in the background. You can zoom, play, pause, trim, move, nudge, split or Alt-copy while it runs. The audio preview uses a low-latency calculation. The final render can sound different on transients, extreme timing changes or phase-linked tracks. **Esc** cancels the current drag or the most recent pending edit. **Ctrl+Z** undoes one gesture across all affected tracks. Let “Finishing stretch” return to “Saved in this browser” before closing. Save and export wait for completed audio.
4. Press **Shift+E** or select **Stretch selected clips** from the clip menu for precise values. Choose percent, seconds or frames, select the edge to keep fixed and apply. A single audio clip shows its cumulative stretch. A group uses a percentage of each clip’s current length. In a group the displayed duration is for the clip named at the top. Aligned native sources with the same timing and pitch settings can share one calculation up to eight channels.
5. Split a clip, stretch it, then drag either edge normally to expose or hide audio at the stretched rate. A trim within a completed render reuses the same audio. An extension reads the hidden part from the original recording. A normal extension keeps overlapping samples intact. Pitch shifts, varispeed or a new warp can require a fresh render. Unlock locked tracks and detach a linked picture first.

### Time and pitch in the Clip Editor

Click an audio clip and open **Editor → Clip**. The time and pitch controls affect that clip. Enter a value and press **Enter** or click outside the field. **Esc** cancels typing.

| Control | How to read it |
| --- | --- |
| **Time stretch** | The duration relative to the original source slice at normal varispeed. **150%** makes two seconds last three. Enter **100%** to remove just the stretch. |
| **Effective speed** | The overall playback rate. A 150% stretch at 1× varispeed gives **0.667×**. This readout divides Varispeed by the stretch ratio. Warp markers can vary local speed. |
| **Preserve pitch** | On by default. Turn it off to let pitch follow timing, including Ctrl-edge drags. Switching modes also changes how the current stretch sounds. |
| **Pitch shift** | Independent transposition in semitones (st). **+12** raises pitch one octave. **Curve** opens existing pitch points in Warp & pitch. |
| **Varispeed** | Changes speed and pitch together. **1×** means no extra playback-rate adjustment. A clip can still be stretched at 1×. **Total pitch** includes this rate change and the independent shift. |
| **Reset to original** | Restores the retained source for the current slice, its duration and pitch, sets Varispeed to 1× and turns Preserve pitch on. The left edge stays fixed. Existing splits, trims, gain and placement remain. Undo restores the previous settings. |

The time and pitch settings travel with the project, including current-only portable saves. Applying a new pitch render to a linked copy detaches that copy. Reset uses the recording retained for this edit. A mixdown or a file with older pitch processing already printed into it has no earlier settings to recover. Use a saved version for those edits.

## Repeat a clip

Drag a single clip’s right edge past the available material. The waveform or notes show where each new repeat starts. Release to add linked copies that share the source media. A final partial copy is cut at your chosen end. You can still trim, move and split the individual copies. Completed copies share edits through their link. Select **Unlink copies** for an independent edit. One **Ctrl+Z** undoes the entire drag. Use **Add one loop** beside Stretch to add exactly one copy of the selected section.

The hidden part of a split recording or MIDI part comes first. Trimmed notes and controllers remain available when you reopen either kind of project file. To share only the audible MIDI events, choose **Export MIDI**. A deleted note stays deleted when you extend the part. Shift-drag bypasses snapping and prevents additional repeats. To disable automatic repetition, open **Studio settings** and clear **Repeat when dragging beyond the right edge of a clip**. An empty note part can be extended without adding repeats. Ctrl-drag and Ctrl+Shift-drag always stretch.

## Edit a take

1. Click the waveform, notes, an empty lane or the ruler to place the playhead. With **Editor** open, clicking a waveform also shows that clip’s audio and controls. Click another clip to switch sources. If the lower panel is collapsed, double-click the clip to open its editor. Press **Space** to play or pause. After a waveform click, **S** splits that clip at the playhead.
2. Drag across the waveform or empty space to select time on just the rows you cross. Drag the ruler for the same time on all visible tracks. To change the nearer boundary, Shift-click the ruler. Ctrl-drag near a ruler boundary for fine adjustment. Press **L** to loop the selection or **Esc** to clear it.
3. Click the **title bar** to select a whole clip. Ctrl-click or Shift-click other titles to add or remove clips. With a clip focused, Tab or Shift+Tab selects a neighbor in time order. Press **Ctrl+Shift+A** to select the current track’s clips.
4. Drag the title to move a clip. Drag either edge to trim. Selected clips trim by a common time amount within available source handles. Hold Shift to bypass the grid. Alt-drag the title to copy. Ctrl+Shift moves the clip to another track at the same time. Alt+Shift makes a copy there. Ctrl+Alt slips the source under fixed edges. Ctrl+Alt+Shift slides the clip, and Alt+Shift on a shared edge rolls the cut. Escape cancels the gesture.
5. Overlap two clips on one track and press **X** to make an equal-power crossfade. The crossfade handle moves the overlap where both sources have room. Double-click a clip for numeric editing. Fade lengths are in 48 kHz timeline frames. Source offsets are native sample positions.
6. The clip editor includes reverse, zero-crossing search, gain, normalization, channel selection, speed, repeat and bounce tools. **Absolute** audio keeps its timing when tempo changes. Beat locking adjusts playback rate. For independent time and pitch use **Warp & pitch**, set anchors, and render a new source. Undo recovers the previous clip.

### Edit a time selection

To move several clips together, drag a selection across them, then drag the **title bar** of any highlighted clip. Even a partial overlap includes the whole clip. The clips move by the same amount and keep their relative timing. The grabbed clip controls snapping. Hold **Alt** while dragging to copy the group, or press **Esc** during the drag to cancel. A single click on a title selects just that clip. Use **Ctrl-click** on titles to pick clips on nonadjacent tracks.

The highlighted area takes priority over whole clips. **Delete** splits clips at the boundaries and leaves a gap. Later clips, track automation and markers keep their timing. **Ctrl+X** does the same and copies the removed material. **Ctrl+C** copies without removing it. Locked, frozen and hidden tracks, folded folders and hidden takes are protected. **Ctrl+Z** undoes the edit across all affected tracks.

After a cut the playhead is at the start of the gap. Press **Ctrl+V** there to put the audio or notes back. Click elsewhere on the ruler to paste on the original tracks at that time, or click a lane to choose a new top destination. The copied tracks keep their spacing and any silence before the first clip. To replace just part of a recording, drag a new destination range and paste. Only the receiving tracks change and pasted clips stop at the right boundary. Audio needs audio tracks and MIDI needs instrument tracks.

### Position and zoom

Scroll over clips, empty lanes or the ruler to zoom around the **playhead**. The wheel, zoom buttons and zoom slider keep the playhead in place on screen while the timeline scales around it. During playback each zoom follows the current playback position. If you pan the playhead out of view, zooming brings it back near the center, where the start of the song permits.

Shift-wheel pans horizontally. Scroll over track headers to move through tracks vertically or over a fader to adjust its level. Ctrl-wheel also zooms around the playhead. Use **F** to fit, **Shift F** to see individual samples, and arrow keys to nudge.

The playhead and selection edges catch nearby grid lines. Between widely spaced lines they stay close to the pointer. At sample zoom they follow the displayed sample divisions. Hold **Ctrl** while clicking for free placement or set snapping to **Off**.

**Grid** follows zoom, from groups of bars down to individual samples. Press **G** to use the visible grid and align exactly to its lines. The magnet toggles snapping. Choose a fixed musical division or time interval to keep that spacing as you zoom. The separate relative-position button preserves a clip’s offset from the grid. Shift-drag bypasses the grid when moving or trimming. For free stretching choose **Off**, or press Alt after starting a Ctrl edge drag.

The strip below the tracks shows the active Grid spacing next to the zoom scale. At high zoom, **fr** means a 48 kHz project sample frame. When the clip starts outside the view, an arrow at the edge of the ruler shows the position you are moving. Escape cancels that move.

Rows with many tiny cuts use one waveform overview. Click the top strip to select a cut and drag it to move. Click below the strip to seek, drag below it to select time or Ctrl-drag an edge to stretch. Use the arrow keys to move between cuts and Shift with the arrows to extend a selection. Press Enter or double-click to zoom to that cut and reach the full trim and fade controls. Shift+F10 opens the clip menu.

**Events** snaps to edit edges and markers. In the audio editor, **Transient snap** detects attacks in the selection or up to two minutes from the visible left edge. Choose **Hits** to snap to those attacks and MIDI note starts.

**Editor → Source** shows the file metadata. For multichannel audio, assign a mono channel or any two channels as a stereo pair. **Extract mono tracks** creates a muted track per channel without copying the audio. Cues inside a clip can be imported as project markers. Select multiple Broadcast Wave clips from the same recording day to place them by time reference. Leave the relative option checked to align the earliest timestamp to your playhead.

Use the corners of an audio clip to drag its fade lengths. The inline gain editor overlays the envelope on the waveform. Hold Shift to fine-tune a fader and Escape to cancel the gesture. To roll an adjoining cut or slide the center clip between two neighbors, use **Slide clip**, **Roll left cut** or **Roll right cut** in the clip editor and enter a signed frame change. On the timeline, Ctrl+Alt+Shift and a title drag slide a clip. Alt+Shift on an edge rolls a shared cut. An edit that would exceed a neighbor's source handles stops at the available material.

When thousands of clips fit on screen, a track can switch to a single drawing surface. Click the top strip or use the arrow keys to select a clip. Double-click for a closer view. The automation editor also limits the number of visible handles when points overlap. Use the point selector and keyboard to reach individual points. All clips and points still participate in playback and export.

### Tracking and comping

In **Input and count-in**, select the input device and the requested count, then **Connect input**. The default request is stereo. The engine checks what reaches it, up to eight channels. Some browsers deliver only a stereo mix even if the device reports more. Changing devices or channel count resets the assignments.

Arm the destination tracks. Choose a mono input or stereo pair per track, or expand **Map multiple armed tracks**. **One track per input** and **One track per pair** reuse the armed tracks in track order and create the rest. An odd last channel remains mono. Check the input meters before recording. The number on each meter holds the largest peak since connection or reset. **CLIP** means the input reached full scale. Lower its level before the next pass. The track header shows the selected input numbers and the track meter follows that assignment. The mixer continues to show the track signal. Monitoring is off initially and plays the first pair when enabled. The take stores one shared source, so you can change each clip's mapping later in **Editor → Source**.

Arm several audio channels to record different mappings from the same exposed device. **Record from** can instead capture a channel or the master after its processing. The internal tap excludes metronome and software input monitoring. Do not play an identical print and its source together unless doubling is intentional.

For loop takes, set a loop and record across several passes. Stop and open **Editor → Takes**. Choose one complete pass, mark ratings and select a time range. **Comp range** copies that part from another pass with the chosen crossfade length. The dry source and unused passes are retained. If you record with **Replace** enabled, clips in the recorded interval are cut nondestructively. An ordinary overdub leaves them layered.

For alternate arrangements, open **Effects → Playlists** on a source track. Duplicate the active list or start a blank one. Rename and switch lists without changing the channel, inserts or track automation. The inactive clips still travel with a current-only project. To compare MIDI patterns inside a part, use **Pattern variation** in the piano roll. Linked parts follow the same variation. Splitting a part trims each pattern to its own side of the cut.

Splitting a numbered take keeps a complete copy of that pass as it was just before the cut. The visible pieces form an **Edited comp**. In **Editor → Takes**, audition a numbered pass, then choose **Edited comp** to bring the pieces back together. The cuts remain editable. Creating a new comp from a numbered pass replaces the previous comp in the current revision. Use Undo or Versions to return to the earlier one. A split with no clips selected affects the visible, unlocked material under the playhead. Hidden passes stay intact.

A comp can start or end right on a split. The transition uses the available audio inside the selected time. If the new cut falls inside a previous crossfade, the existing blend at that point fades into the chosen pass. Material outside the selection keeps its original fade curve.

For a manual timing adjustment, enter **Placement advance** in 48 kHz project frames. A positive value moves new takes earlier. A negative value delays them. The original audio remains intact, including any lead-in before project zero. The app remembers offsets for the browser input, output, requested channels, audio mode and rates. Verify the offset again after changing system devices or driver buffers. You may need to re-enter an offset saved in an earlier development build.

**Measure wired round trip** is optional. Use only a known line-level route. Disconnect speakers and headphones and turn off software and interface monitoring. Connect the left line output to the first line input. Confirm the connection and measure. Two low-level test pulses must return with consistent timing and polarity. Inspect the result before applying it. Remove the cable and clear the wiring confirmation before monitoring. If the routing is uncertain, skip the test and use a manual offset.

For punch recording, turn Loop off, mark a precise range and enable **Punch into time selection**. Pre-roll and post-roll are entered in milliseconds. The worklet records the selected portion only. The placement advance is a separate per-device/rate adjustment in project frames. An optional line-level loopback test sends two low-level pulses only after you confirm the wired setup. Disconnect speakers and headphones. Do not create an acoustic feedback loop.

Open **Audio diagnostics** in the status bar for the actual context rate, callback size, device estimates, measured delay on the current route and the last take's raw frame count and integrity checks. The downloaded report leaves out file names, project content and device IDs. Keeping this report alongside a portable copy can help diagnose intermittent glitches.

### Arrange sections

Use the ruler menu or **Ctrl K** to insert or remove time or move a section. Section operations can include automation, markers and tempo. Duplicating as linked shares note edits, name and gain for complete copies. Positions and fades remain independent. Trimmed copies can be unlinked. Right-click a track for settings, color, folder, edit lock, height, fader group, bus creation or a reusable track template. Click **Tracks** above the headers to search routing and restore hidden tracks.

Drag a track number to move the channel. The guide shows the new order and folder. Drop on a folder heading to add it there, or below the last track to move it to the top level. Pause near the upper or lower edge to scroll. Escape cancels the move and returns to the original view. With the number focused, Alt+Up or Alt+Down reorders siblings, Alt+Left leaves a folder and Enter opens track settings.

Use / between folder names, such as Band/Drums, to create nested folders. Folding a parent keeps the state of its subfolders. **Edit group** selects aligned clips with the same start and length on related tracks. One drag or nudge edits the matching clips together. **Fader group** is separate and affects levels.

In **Arrange section**, set a range in frames. Use Scope to pick a folder, edit group or individual tracks. Save a name to return to those tracks and times later. A region nested inside a larger compatible range appears indented. Moving a section leaves the other tracks alone, except for explicitly selected global tempo, key, meter or picture edits. Check the destination and included data before applying. Undo reverses the change as one edit.

## Tune and layer vocals

Select one clear vocal clip. Open **Tools → Vocal studio** or type **Vocal studio** into Ctrl+K. Choose **Natural** first. Use **Detect key** on a backing clip and choose a suggestion, set the root and scale directly, or use **Follow project chords**. Lit notes are allowed. **A · Bypass**, **B · Tuned** and **Difference** share a timeline. Space pauses and resumes a comparison. **Add Vocal tune** or **Update Vocal tune** saves a reversible track insert. [Vocal studio](VOCAL_STUDIO.md) explains the tuning and headphone controls.

Use low-volume headphones to avoid feedback. **Arm and connect input** requests access to the device. Choose **Monitor tuned** to hear pitch correction while the original device take stays dry. With this track as the only armed device destination, **Apply and record** saves the insert and starts the dry take. The pitch processor adds about 16 ms on top of device and browser latency. **Off** silences monitoring. **Disarm all** releases the device.

For one misplaced note, choose **Tools → Vocal note editor → Track pitch**. Drag a note vertically to adjust pitch or sideways for timing. Try **Preview**, then **Measure preview**. Use **Correct pitch** to print and **Reopen edits from original** to revise the source later. The [note editor](VOCAL_EDITING.md) previews the dry recording. A track insert remains active in the arrangement.

**Tools → Backing vocals** generates harmony, makes a double, or aligns a separate take to the guide. Choose **Analyze phrase** and check the anchors. A repeated or ambiguous pattern may require manual placement. **Prepare preview** and compare before adding tracks. [Backing vocals](VOCAL_BACKING.md) describes the limits and controls.

## Use a WebCLAP effect or instrument

Open **Tools → Music and MIDI → WebCLAP plug-ins**. Select **Load Vocal tune** to try the built-in example. To use a browser plug-in you trust, choose a .wclap, .wasm or .wclap.tar.gz file and choose **Load in worker**. Pick the device and an audio or MIDI clip. Change the controls and tail, then choose **Render preview**. Compare the print, download a WAV or choose **Add print track**. Numeric controls and ramps are remembered on the print. The original stays available.

Opening a saved project never launches external code. Choose the matching file again to reuse a print's settings. [WebCLAP plug-ins](WEBCLAP.md) explains the worker, supported controls and limits. For most desktop VSTs, use a printed WAV from a compatible host.

### Windows VST3 lab

**Tools → Windows VST3 lab** is a separate experiment for **Open Utility 0.5.0, Windows x64**. It needs the exact local developer runtime and effect files. The first start takes about 90–120 seconds on the development computer. No native plug-in is opened by a project. Choose an audio clip up to one minute, set a control and use **Render preview**. **Keep lab open after printing** reuses the guest. **Stop lab** releases it. The [lab guide](VST3_LAB.md) explains the limits.

## Compose

Double-click inside an instrument lane to create another part. In the piano roll, drag a note’s body to move it or its right edge to resize. Hold Shift to transpose while retaining the start time. Alt-drag copies, Ctrl-drag moves in single ticks, and Ctrl-click or Shift-click toggles selection. Tab and Shift+Tab step through notes. Esc cancels a drag or clears the selection. Focus the roll and press D to draw, W to select or E to erase. Right-click also erases. Ctrl+Alt+K toggles the typing keyboard. When typing is active the letter keys play notes. Use **Tools** for snapping to a scale, chords, transpose, humanize, quantize strength, swing, probability, split, repeats, tie and arpeggiation. Operations affect the selection, with whole-part transforms where indicated.

Select multiple instrument clips on the timeline and open **Piano roll** to edit them together. Choose the writing part for new notes and expression. The colored strip above the notes shows its extent. Toggle the part count to isolate it. A linked repetition follows the source and appears once in the editable set.

The bottom lane edits note velocity, release velocity, probability, pressure, bend, program or a MIDI controller. Drag through several grid positions for one undoable stroke. Expand the controls at the right for channel, tick, signed value and removal. **Key AT** means pressure on an individual pitch. Pitch bend and timbre can address separate MIDI channels.

Open **Score** to edit notation or print a selected range. Score quantization is for reading unless you edit an event. See [score details](SCORE.md). Import type 0 or type 1 MIDI by dropping a .mid file. An empty project imports its map. A populated project places notes against the current tempo. **Ctrl K** finds the type 0 and type 1 export commands. Tempo ramps export as a series of tempo events.

Open the instrument name in Piano roll or **Instrument settings** in the inspector. Choose a preset, favorite it or add another layer. Drum outputs can be split to buses. Drop a local audio file, select its clip and use **To pads** for an editable trigger pattern. The original is muted so it can be restored later. Sampler zones control pitch and velocity limits, alternate order, levels, loop points and choke groups. See [instrument packs](PACKS.md) for SF2, SFZ and .mxpack support.

During MIDI recording, look below the live keys or in **MIDI devices** for **First recovery checkpoint saved**. You can also hover over **Recording MIDI**. Finish the take and wait for **Saved in this browser** before closing. An interrupted MIDI recording can leave a local checkpoint in **Projects → Recovery**. Download the MIDI file to keep a copy, or restore it to a new instrument track. A held note ends at the last checkpoint. The newest events can be missing after a crash. Only the tab that is recording can change an active take.

**MIDI** opens optional Web MIDI. Choose an input, channel and instrument. An output is separate and initially off. Enable clock, note forwarding and controller feedback only after checking hardware routing. **Panic** releases held notes. No device or SysEx permission is required for typing and touch entry.

Choose **Incoming MIDI clock** inside MIDI devices to inspect the external tempo and timing deviation. After at least a steady beat, **Match project tempo** can update a stopped, single-tempo project in one undoable edit. **Follow MIDI transport** listens for Start, Continue, Position and Stop. The next pulse launches playback. A lost clock stops only playback started by the controller. Recording and local playback keep priority. Clock output and transport follow cannot be enabled together. The audio clock runs locally, so check the offset on long takes.

## Mix and automate

Scroll over a volume fader to adjust that channel by 1 dB per wheel step. Hold Shift for tenths of a dB. The same pointer behavior applies to mixer and processor sliders. One continuous adjustment undoes together. Escape cancels a wheel gesture before it commits.

Click a track's **Effects** button or volume readout to open the inspector. The inspector and mixer act on the same channel. Reorder, bypass, remove or reset inserts. For a filter, drag the response graph or enter frequency, gain and Q. For a compressor, choose a sidechain key. **Shared delay** creates or reuses a wet-only return. Use **Tracks and routing** to assign buses. Feedback cycles are rejected before a new revision is published.

For a long rack, use **Jump to insert** and the collapse or expand buttons. Alt+Up or Alt+Down on an insert name moves a whole parallel stage. Turn on **Parallel with previous** to join neighboring stages. The parallel outputs are time-aligned and averaged. Unlock the processors before changing their order.

**Rack presets** saves a named chain in this browser. Download and import .mxrack files to move it between devices. Import shows the contents before **Append** adds the rack in one undoable edit or **Keep** saves the preset locally. Macro targets on the inserted effects, wet levels and locks travel with the rack. Other macro targets, project automation, sidechains and media are project-specific. Use a full project for an impulse response or project routing.

Open **Effects → EQ** for a larger graph. Drag a point to move a filter, Shift-drag vertically to change Q or hold Ctrl for fine changes. Double-click the plot to add a bell. The green curve shows the combined static filters. The blue spectrum, where available, analyzes the real post-insert output before the fader. It pauses during capture. Lock a band to prevent accidental changes. Its parameters can still be automated.

To send a cue mix to another device, open **Separate cue output** in the cue controls. Choose an available output, keep the level low and select **Start separate cue**. Close the route with **Disconnect cue output**. The route is temporary. If the browser cannot select a speaker, listen to the cue on the main output. A second device can have a different delay and its own clock.

**Automation** edits the selected track, bus or master. Choose a parameter and click to add points. The curve value applies to the segment after the point. Positive curves enter slowly and negative curves enter quickly. Select several with Shift. The optional LFO follows tempo. Clip gain envelopes use positions relative to their clip. Read can be disabled for a lane without deleting it. The readout distinguishes the base curve, any tempo LFO and the last measured value when the engine is reporting modulation.

For real-time writing, select the desired lane. The changing control is heard through the audio engine and the red trace is the unsaved gesture. Escape cancels the gesture and restores the original level. A finished pass creates one edit. **Touch** returns to the original value after release. **Latch** holds the last value until stopped. **Write** begins when playback starts. **Trim** adds an offset to the previous envelope. Move the write slider and finish the gesture. Review the curve, then undo if necessary. Write controls are session tools and do not rearm after reload.

To protect other material, mark a time range and enable **In selection** before starting a pass. Writing stops on the first loop wrap. **Trim** can move an edit group relative to each track's existing envelope. Select **Clip · Gain** to write directly to one clip. **Off** suspends a lane and preserves its points.

A fader group moves several channel levels by the same amount. A VCA applies an additional automated multiplier after those individual levels. The processor manager supports search, categories, favorites and an undoable bypass of enabled inserts. Project files cannot request scripts or arbitrary plug-in URLs.

A notice in the status bar identifies missing processors and convertible settings. Click it to open the processor manager. Replacing an unknown insert starts with the selected built-in's defaults. Versions still contains the original state. Before rendering a mix with missing voices or effects, check which parts will be silent or bypassed.

Use **Freeze track** on eligible source tracks to print expensive instruments and processing. The original settings remain in the session. **Unfreeze** restores them. Tempo changes invalidate frozen timing and restore the editable source. Routes with external dependencies can be printed to a muted audio track. **Commit** replaces the source track with a print in a new revision.

## Perform and analyze

- **Performance** · Create a set. Select a cell and place the selected clip, pick a track clip or drop a library item. Choose beat, bar, two bars or immediate launch. Cells support one shot, toggle, gate, looping, follow actions, level and note mapping. Launch a scene from its column header. **Arrangement** returns control to the timeline. Capture launches writes the active intervals into the arrangement in one edit. The normal arrangement loop pauses during live playback.
- **Live controls** · The progress bar follows each sounding cell across scene changes. Hold the mouse, touch or Enter key to play a gate. Releasing, cancelling or leaving a focused gate ends the hold. Space stays assigned to transport. For MIDI pads, connect an input and select a cell. Use **Learn cell** or **Learn scene**, then play a pad. A note can have one destination in a set. Click a note badge to unassign it. Pads apply in the displayed set while the performance grid is open or live, outside ordinary MIDI take recording.
- **Layer gain** · Select a layer in a cell. Open its envelope to add and drag points or type the frame, level and curve. The curve belongs to the following segment. Disable **Read** to leave the layer's points in place and hear the static level. The cell gain also adjusts the active envelope and is included when capturing the performance.
- **Cell recording** · Select an empty audio or instrument cell and press Record. Audio uses the configured input. MIDI accepts the touch row and active port. Finish on a grid boundary. **Overdub as layer** adds another performance to the same cell.
- **Drum kits** · Open **Library → Drum kits** to audition single hits locally. Add a kit as an instrument to open its drum grid. The eight banks include 240 distinct strikes. The seven dual-velocity kits have separate firm and soft recordings from the local percussion synthesizer. Save a reusable kit in a .mxpack file.
- **Library** · Browse and preview local files. Favorite, rate or tag assets. Detect or enter tempo and key for preview. The preview can match project tempo or root. Insert places the original. Folder collection copies chosen audio into the local project.
- **Analysis** · Choose the target audio clip. Spectrum provides FFT size, window, stereo view and frequency limits. Select a time and band. A noise print needs a noise-only selection and applies across the clip. Choose **Removed signal** for a separate muted residue track. **Apply** prints to a new source. Master shows output activity and pitch, with an explicit full-mix measurement independent of monitoring.
- **Align** · Choose a related reference. Review correlations, polarity, estimated drift and early, middle and late timing probes. An accepted correction positions the target against the reference. Material before zero is trimmed from the clip, with original source media retained. Inversion affects the entire target track. Silence and repeated or inconsistent matches should be aligned manually.
- **Detect beats** · Open **Analysis → Beats** and click **Detect beats**. Auto checks both channels across the full clip. Turn on **Time selection** to narrow the scan. The primary tempo and any half-time or double-time alternatives preview a grid. **Review** means the estimate needs checking. Try an option or tap your own tempo. **Drift** means beat spacing changes over time. **Set project BPM** applies one tempo. **Save beat snap points** keeps measured spacing on the clip.
- **Pitch** · Analyze one sustained voice. Select the notes to correct and adjust semitone targets. Extracted MIDI starts muted.
- **Separate source** · Right-click a mixed clip and choose **Separate source**. **Download & separate** makes aligned, muted estimates. **Preview & choose** lets you audition and keep individual parts. Choose **Two parts** for vocals and accompaniment or **Four parts** for vocals, drums, bass and the remaining instruments. These models are optional. See [source separation](SEPARATION.md) for download sizes and offline setup.
- **Video** · Import supported local picture, use the video dock for stepping and edits, and render a movie or aligned audio. See [media details](MEDIA.md) for the tested container and browser combinations.

## Save, compare and deliver

Use **Versions** to name a snapshot, enter a branch name and add notes. Select a previous version for A/B audition, loudness matching, a blind switch or a difference signal. End preview to resume editing. Restoring adds a revision and keeps the alternate. **Compare timelines** shows each current lane above its saved counterpart at the same absolute time. **Restore one part** can copy a clip, one automation lane, all automation, the effects chain or a whole track. Review any missing dependencies first. If a clip moved to another track or playlist, select **Keep both copies** to create an independent copy. **Branch from this version** starts a new branch with the chosen revision as its parent. Both branch tips remain available.

**Ctrl S** opens the portable save panel. Full history includes the original media and branch graph. A current-only export excludes the other revisions. Keep a copy outside the browser. If storage is low, open **Project → Storage**. If a previous save or take was interrupted, use **Recovery** on the same origin. See [storage and migration](STORAGE.md).

For a sample comparison, select the saved revision and expand **Compare rendered audio**. Set A's start and the length in project frames, up to 60 seconds. Choose the same absolute frame or the same musical tick for B's start. Later tempo differences remain audible. Use B trim or loudness matching and choose **Render both versions**. The renders include the earlier state of delays, dynamics and instruments. The result gives a sample-peak and RMS difference, correlation and the first and largest differing frames. Use the locate buttons to inspect the timeline. **Download difference WAV** writes A minus adjusted B as 48 kHz stereo float without changing either revision.

**Export** supports a complete mix, exact selection, loop, tracks, dry stems, processed outputs and marker sections. For a linear recombination, print top-level channels and each shared return once, with master processing excluded and no normalization or dither. A separate nonlinear master can sound different when reapplied. Use 32-bit float WAV when handing off an unclipped working mix. Use integer WAV or FLAC for final lossless delivery and choose final dither deliberately. Review peaks, true peak and loudness in the report. If a file would overload, adjust the mix or select an appropriate ceiling.

### Batch export

Open **Export → Batch export** or search for **Batch export** with Ctrl+K. Name a matrix and tick the intersections you need. Click a row or column name to toggle its visible cells. Full mix includes the master strip. Master inputs give each direct contribution to the sum, including shared returns, once. Track and bus taps can overlap. Dry tracks retain clip gain and fades. Switching the output view keeps checked cells from other views. **Clear** removes all selections in the current matrix.

A range marker uses its exact bounds. A point marker ends at the next distinct marker or the end of the project. A saved selection uses fixed frames. Loop and marker positions follow subsequent edits. Names follow the original IDs, so renaming a source keeps its assignments. Review missing cells after deleting a track or changing its route. Handles add surrounding timeline audio. Tails extend only ranges reaching the project end.

Review the filenames and timing, then choose **Save to queue**. This is an undoable project edit, included in portable saves. Enabled jobs render in order into one ZIP. Choose **Save as** where available for large outputs. The queue supports WAV with Broadcast Wave timing, AIFF, FLAC and 320 kbps MP3. Up to 32 saved matrices and 4,096 selected cells fit in a project.

**Check previous batch** accepts an original batch ZIP or its JSON report and audio files together. A matching file digest proves that the bytes agree with the supplied report. Use a trusted report. A separate comparison checks paths, timing, render settings, build and upstream inputs against the current queue. For ordinary audio, edits after a range can be skipped. An effect can carry earlier audio into a later range, even when the clipped audio stops before that range. These paths include the full processing history. Instruments, clip modulation and uncertain sources can require a wider update. **Render updates only** creates a new ZIP containing the changed, missing or unverified files. Keep the earlier files that remain unchanged. Removed items are listed for review and never deleted from your disk.

## Keyboard essentials

Focus a clip, track options button or timeline ruler and press **Shift+F10** for its commands. Move with arrows, Home or End. Escape returns focus to the invoking control.

| Action | Default |
|---|---|
| Find a command or edit bindings | Ctrl K |
| Play or pause, play selection once | Space, Shift Space |
| Record or finish, loop, metronome | R, L, M (also C) |
| Add marker, play from next or previous marker | Ctrl /, Ctrl Space, Ctrl Shift Space |
| Move the playhead by 20 ms or 1 ms | Ctrl ←/→, Ctrl Shift ←/→ |
| Snap to visible grid, toggle snapping, edit position | G, Alt G, Shift G |
| Snap to a measure or fixed notes from 1/2 through 1/64 | 1, 2 through 7 |
| Nudge by one frame or one grid step | ←/→, Shift ←/→ |
| Move selected clips vertically or change active track with no selection | ↑/↓ |
| Select a track’s clips, all visible clips | Ctrl Shift A, Ctrl A |
| Arm an audio track, mute, solo | Ctrl B, Ctrl M, Shift S |
| Clear all mutes or all solos | Ctrl-click a track Mute or Solo |
| Release held MIDI notes | Ctrl Shift M (also Ctrl .) |
| Beginning or end, jog by one second | Home, End, J / K |
| Split, crossfade, edit clip, stretch selection | S, X, E, Shift E |
| Copy, paste, duplicate, join slices | Ctrl C, Ctrl V, Ctrl D, Ctrl J |
| Undo or redo | Ctrl Z, Ctrl Shift Z |
| Fit, sample zoom, incremental zoom | F, Shift F, − / + |
| Nudge, delete, cancel gesture | Arrow keys, Delete, Escape |
| Portable save or open file | Ctrl S, Ctrl O |

The browser or OS can reserve some combinations. Use the command palette or visible controls if a binding is unavailable.

