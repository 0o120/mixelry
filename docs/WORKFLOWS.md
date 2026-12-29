# Professional workflows in mixelry

Return to the [studio guide](GUIDE.md). **Ctrl+K** searches by command name. Each workflow below links to the relevant instructions and test limits.

## Prepare a session

### Import a revised track without replacing the project

1. Open **Project → Import tracks**. Choose a self-contained .mixelry file or another project stored in this browser. Opening the review does not change the current session.
2. Pick the source version. **Elapsed time** preserves event positions in seconds, including MIDI over tempo ramps. **Musical position** maps clip starts and written notes to the receiving beat grid. Audio duration stays intact. Choose the project start or the current playhead for source zero.
3. Select source tracks. Each can create a new track or target a compatible unlocked channel. **Clips only** retains the receiving fader, inserts, sends and track automation. Replaced performances are preserved as playlists. A complete new track also brings inactive playlists. A partial import of a frozen track uses its print.
4. Review required channels, missing controls, native sample rates, and reusable media. A sidechain source or shared bus may be needed even when it is outside the selection. Choosing a source that feeds a reverb does not import every unrelated channel on that return.
5. Choose **Import selected tracks**. Undo restores all receiving tracks together. The original source, master strip, scene grid and cue settings remain independent.

To include both editable originals and processed audio for a collaborator, choose **Portable prints** from Save portable project or Processor manager. Read [portable print details](PORTABLE_PRINT.md) before restoring any missing devices.

For another workstation, see [DAWproject exchange](DAWPROJECT.md). Review the transfer notices before choosing an editable file or aligned fallback.

### Record and recover performances

- [Linked take lanes and drum timing](COMPING.md) covers swipe comping, linking earlier takes, protecting hits and editing several microphones together.
- [Two cue mixes](CUE_MIXES.md) explains separate headphone balances, routing and the difference between a browser bridge measurement and physical latency.
- [Keep last phrase](MIDI.md#keep-last-phrase) recalls recent MIDI before Record. The history is local to this tab. Turn it off and clear it from MIDI devices or command search. Crash recovery during a recorded take is separate.

## Edit and compose

### Save an editing sequence

Press **Ctrl+K → Command sequences**. Set a name and optionally focus the shortcut field and press a combination. Backspace clears it. Conflicts are shown before saving.

The starting example isolates the selected time on the chosen audio clips, lowers the phrase by 3 dB and applies short fades. Choose the active track instead to use all its visible overlapping clips. **Entire selected audio clips** performs the operations without cutting at the time selection. Verify the channel names and cut count.

Choose **Add step** to change gain, set a level, fade, move by frames, reverse, mute, unmute or unlink selected material. Steps run in order. **Run sequence** applies the displayed recipe once. **Save sequence** stores the recipe in this browser for command search and shortcut use. One Undo reverses a complete edit. A locked track, unavailable source or unsafe link prevents a partial edit. Clips tied to picture and some take operations need the dedicated editor.

### Compare two arrangements

1. Select the passage on the ruler, then open **Versions → Alternate arrangements**. The default is the selection, enabled loop or whole song. Use a named version for older material.
2. The left overview shows the original timeline. On the right, enter a new part length in bars or set the exact input frames. Append a region, repeat a part, reorder the list or remove a part. Only the first seven non-empty source rows appear in each overview.
3. Choose which tracks and automation move. A full-song edit can carry tempo, meter, key, chords, markers and picture. Tracks without a matching identity in the other version need a narrower selection. Repeated complete clips can share later content edits. The saved alternate remains independent of the working version.
4. Switch **Original** and **Alternate** during playback. Cuts preserve the source samples. Listen at the joins before promoting. The displayed time difference is the shift of the material that follows.
5. **Save alternate** creates a separate named version without moving the working head. Use a full-history portable copy to keep other versions. A region moved once keeps its saved batch assignment. If several repeats replace the original, choose the intended region again in Batch export. **Promote** applies the proposed material and shifts the following clips in one edit. Undo returns to the earlier arrangement.

Use [Playable instrument patch](PATCHES.md) to save an instrument with its effects, macros and dependencies. The panel can store patches in the current browser or export them as .mxpatch files.

[Grooves and note chains](MIDI.md#grooves-and-note-chain), [chord following](HARMONY.md) and [articulation maps](ARTICULATIONS.md) cover MIDI tools that preserve the written performance. [Conditional scene follows](SCENE_FOLLOWS.md) explains weighted transitions and launch capture.

## Mix and deliver

### Punch a mixer snapshot

Open **Mixer → Snapshots**. Pick a capture frame and select controls across channels and buses. Filter by channel name or parameter. **Select matches** covers all matching pages. **Capture snapshot** stores the base automation values in the project. Macro offsets, low-frequency oscillators, VCA offsets and other modulation continue running during playback.

Choose the saved state, enter the destination start and exclusive end frames and set the entry and exit ramps in milliseconds. The editor previews the earlier curve in gray and the planned values in green. Short regions proportionally shorten the ramps. Locked or frozen tracks, locked effects, disabled automation and removed controls are protected. Clear any other controls to preserve them.

Listen to **Play original** and **Play punch**. Closing the dialog cancels audition. **Write automation** changes only selected available controls. One Undo restores the prior curves.

### Assemble an album

**Project → Album mastering** accepts the working mix, a named version, another local project, a portable project or a finished mono or stereo file. Review each master, then **Add to release**. Project mixes are printed locally to 48 kHz stereo float WAV and kept alongside the project. A finished audio file retains its native rate.

- Give the songs names and credits. Use **Move song up/down** to reorder them. A positive spacing value inserts silence before the selected song. A negative value creates an equal-power crossfade. An overlap cannot consume a whole song or collide with the preceding crossfade.
- **Play from song** and **Check transition** let you listen to the join. The release does not pass through the active session’s master a second time.
- **Check source mixes** refreshes linked projects kept in this browser. **Review new mix** prepares the replacement while keeping the earlier print. Portable sources must be selected again. A different project cannot silently supply an update. Accepting preserves the song name, artist, order, spacing and trim. Undo restores the old master.
- Choose **Review delivery** and **Measure release**. The item list shows levels before overlap. Check the programme measurement for peaks at joins. Each indexed file starts at its incoming song’s first frame. A continuous WAV carries a CUE sheet in a ZIP. CUE positions have 1/75-second resolution. The WAV files use the actual sample boundaries.
- Keep a portable copy with full history if earlier masters matter. Album entries use the approved prints even when another source project is unavailable. Prints made from the working session follow that session when you open a copy. A library backup restores links between projects included in that backup. An explicitly selected external file stays an external source.

See [batch export](GUIDE.md#batch-export) for saved render matrices, checksums, previous delivery comparisons and changed-only updates.

## Rehearse a set

Choose **Performance → Show setlist**. **Add cue** makes an independent print of the selected mix or takes an approved track from an album. **Add release** brings in the whole running order. **Choose backing** accepts a finished mono or stereo file or a portable project. The show uses complete backings, with separate cue levels and no metronome or album gaps.

- Enter stage notes, choose the order and set **After cue** to Hold or Advance. Each printed project carries its own tempo and meter settings. For other files you can enter a tempo. This changes the displayed clock without stretching the recording.
- Select **Backing only** or choose a live instrument track from the current project. The rack uses its local device settings and routes. Its timeline clips are omitted. Use the stage keys, or enable an existing connected MIDI input. Hardware control and patch changes are kept separate from loading a project.
- The studio checks the media and the active rack before changing a playing cue. Consecutive compatible cues can play as a single graph. A change of patch, a missing dependency or the resident preload limit introduces a hold. Select the next playable row to continue. Only enable held-note carry if the next cue uses the same instrument.
- **Space** starts or pauses the current cue outside text fields. **Page Up** and **Page Down** select a cue. During playback these actions start the new cue after its checks. **Stop all** or Escape stops the stage playback and releases notes. Rehearse device changes on the actual stage setup before a live show.

## Dialogue, picture and spatial delivery

Open **Tools** in the title bar. On smaller screens, press Ctrl+K or the keyboard button and choose **Tools**.

- [**Dialogue and effects**](ADR.md) lets you load a cue sheet, filter an actor’s lines, rehearse and record dialogue, rate takes and place an effect using a source sync point.
- [**Import AAF audio**](AAF.md) reads an editorial audio sequence. Match external media by choosing the local files. Review offsets, unavailable transitions and missing sources before opening the result or selecting tracks for an existing mix.
- [**Picture changes**](PICTURE_CHANGES.md) compares two straight-cut CMX 3600 picture lists. Choose the picture rate, drop-frame setting and timecode at project zero. Resolve ambiguous events by selecting an old cut or explicitly choosing empty space. Inspect the old and proposed edits, review the deleted intervals and use **Create recut branch**. Missing shots leave space for new material. Effect tails can extend into those gaps. The earlier version remains available.
- [**Spatial audio**](SPATIAL.md) opens an independent routing and export workspace for channel layouts, object paths, channel metering and a stereo listening fold. Check the file profile against the destination renderer before delivering it.

## Package game audio

Choose **Export → Batch export** and enable **Game asset package**. Choose a platform, adjust its format and sample rate, set the variant number and select the required regions and outputs. A short identifier and the target are appended to each filename. **Duplicate** on a saved job makes a new variant using the same asset identities. Change its platform and variant number as needed.

**Loop the selected range** excludes any lead-in, post-roll or effect tail. The loop is included in the JSON manifest, and WAV also carries a forward sampler loop. Choose a lossless format for loops. The package includes Game assets.json and Render report.json. Keep both with the files for later verification. See [game audio packages](GAME_ASSETS.md) for formats, loop units and the local ingest example. **Check previous batch** can use the complete earlier ZIP. **Render updates only** produces a separate package for the changed entries. Apply the update to the matching earlier delivery. Review retired entries before removing anything from a game project.
