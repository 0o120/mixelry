# Vocal studio

Use this insert for a single singer or another source with one clear pitch. If the recording includes a band or multiple independent singers, start with the isolated vocal. Open **Tools → Vocal studio**, search for **Vocal studio** with Ctrl+K, or open a **Vocal tune** insert in the mixer.

## Compare a recording

1. Select a clip, or mark a shorter time range. Choose the destination track, then start with **Natural**. A newly added insert takes its key from the project when one exists. Otherwise it starts chromatic.
2. Set **Voice range** to include the singer’s lowest and highest notes. Choose the tonic and scale. Lit notes are valid targets. Click a note to toggle it. At least one must remain lit. **Reset notes** restores the scale.
3. Choose **A · Bypass**, **B · Tuned** or **Difference**. All three use the same timeline. A bypasses this insert while keeping the rest of the chain. Difference is the source minus the tuned mix. Start at a low volume. **Solo for preview** isolates this track temporarily. Turn it off to check the mix.
4. Adjust controls during playback. Space pauses and resumes the current comparison from the audible position when focus is on a button or range slider. Enter operates the focused button. A native select, checkbox or text field retains its ordinary keys. Stop ends the comparison and restores the previous playhead.
5. **Add Vocal tune** places the processor before existing effects on this track. **Update Vocal tune** keeps its slot, parallel routing and automation and enables the edited insert. Either operation creates one undoable change. Close the dialog to discard the insert draft. Input monitoring is independent.

## Choose a key

Use **Key detection source** to pick a recording containing several clear notes. An accompaniment often gives a stronger answer than an isolated lead. **Detect key** reads an overlapping selection or up to the first 120 seconds of that clip. Select a suggestion after listening. A sustained test tone alone does not establish a key. A weak or absent result leaves your existing targets alone.

**Follow project chords** uses the chord tones under the playhead. The lit notes apply before the first chord, through gaps marked *No chord* and whenever there is no chord lane. Choosing a detected key returns to scale mode. Add and edit chords under **Tools → Chords and harmony**.

## Shape the correction

| Control | What to listen for |
|---|---|
| Correction | How far the note center moves. Lower it when a singer’s small deviations sound intentional. |
| Retune time | How quickly the center settles. Short settings emphasize steps. A longer time retains scoops and movement. |
| Vibrato retained | Amount of movement around the center. High settings keep the original oscillation. |
| Preserve formants | How closely the shifted vowel retains its original resonances. Reduce it for more obvious pitch-shift color. |
| Breath protection | How much unvoiced sound and sharp consonants pass through unshifted. |
| Wet mix | Blend with the delay-aligned dry voice. Intermediate settings can create audible beating. |

**Gentle** moves the center less and more slowly. **Tight** is faster with less vibrato. **Hard tune** uses a zero retune control and suppresses vibrato. All presets keep your current targets, input range and wet mix. The graph shows the estimated applied shift in cents, with an input note, estimated tuned note and confidence. The graph clips its display at ±100 cents. The actual correction is bounded to ±610 cents. The graphic is a guide. To independently measure a prepared waveform, use the [Vocal note editor](VOCAL_EDITING.md).

The mixer provides automation lanes for each continuous control and the wet mix. Existing lanes can override the base values you enter. Key, scale, range, custom note choices and chord following are static per insert. The processor uses the same engine for playback, individual prints and offline mixdown.

## Monitor a singer

1. Use wired headphones at low volume. Disable speaker monitoring and remove any calibration loop. Turn down duplicate hardware monitoring if you hear a delayed copy.
2. Select a writable audio track. If you need one, **+ Track** adds a track immediately. **Arm and connect input** requests the device and arms the destination. **Input setup** changes the device, recording assignment, count-in, latency calibration and requested channel count.
3. Select the channel carrying the voice and choose **Monitor tuned**. **Dry** monitors the first pair. **Off** silences the monitor. Monitoring starts off. The device is never opened by simply displaying the dialog.
4. Listen while changing the tuning settings. The monitor uses the controls in this dialog, independent of the track rack and fader. It stays enabled after closing. Switching tracks leaves the previous monitor settings in place until you explicitly choose **Monitor tuned** again.
5. With this track as the only armed input, **Apply and record** saves the insert and starts a dry take. It respects the existing monitoring choice. For multiple tracks, add or update the insert and record normally via Input setup. Device recording saves the input samples delivered to the browser. The monitored pitch shift is never added to that audio. Recording a processed internal bus instead deliberately captures its processing.
6. Turn monitoring off when done. **Disarm all** releases the microphone. A missing channel or unsupported monitor configuration stops tuned monitoring while preserving the recording path.

The processor delay is 768 samples at 48 kHz, or about 16 ms. This is added to the device, browser and output buffering during live monitoring. Delay compensation aligns recorded-clip playback and offline renders. Do not add a second recording offset for the insert. Live processing supports 32–96 kHz. Browser input processing and physical round-trip latency depend on the selected device.

## Continue editing

The [Vocal note editor](VOCAL_EDITING.md) handles individual pitch and timing corrections against dry audio. [Backing vocals](VOCAL_BACKING.md) creates harmonies and doubles or aligns a separate performance. Fresh note scans start with the enabled track tuner's targets, or the project key at the scan start. An explicitly reopened print keeps the earlier recipe. Backing vocals uses compatible scale and chord settings from the printed note plan, the enabled insert or the project key. Review manual pitch targets when a note has unusual tuning. A printed note correction and an enabled insert will both affect track playback.

The [WebCLAP file](WEBCLAP.md) exposes the same pitch processor for compatible hosts with its own controls. It has no access to mixelry’s project chord lane. [DSP verification](VOCAL_DSP.md) describes the test signals, performance and limits.
