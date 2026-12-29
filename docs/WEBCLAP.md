# WebCLAP plug-ins

Open **Tools → Music and MIDI → WebCLAP plug-ins**. You can also search for **WebCLAP** with Ctrl+K or go through the Processor manager. This tool renders an effect or instrument into a separate audio track. The source stays available, as does the print when the recipient has no plug-in installed.

## Try the bundled effect

1. Select a clean, unaccompanied vocal. Choose **Load Vocal tune**.
2. Set **Root note** and **Tuning scale**. Adjust **Correction**, **Retune time** and **Vibrato retained**. Click a control, then use the wheel while hovering over its slider. Shift makes finer steps.
3. Choose **Render preview**. Listen to **A · Source**, **B · Print** and **Difference**. Each uses the same timeline. Start with low headphone volume. Space pauses and resumes the comparison when focus is on a button or slider. Enter activates the focused button.
4. **Save WAV** downloads a 48 kHz float file. **Add print track** adds that audio as a separate track in one undoable change. Clear **Mute source when adding print** to leave both versions playing. A locked source, a group member, a take or an ADR assignment keeps its current mute state.

For live pitch correction, headphones, the editable note mask, key detection, project chords or mixer automation, use [Vocal studio](VOCAL_STUDIO.md). Its **Vocal tune** insert and the standalone plug-in use the same pitch algorithm.

**Download Vocal tune** saves a self-contained mixelry-vocal-tune.wclap file for another compatible host. Use the host’s WebCLAP loader and parameter interface. The file offers stereo Float32 or Float64, CLAP state, sample-offset parameter events, 22 controls, a reported delay of 768 samples at 48 kHz and 32–96 kHz activation. Select **Custom** in the scale menu to use the twelve individual note switches. All switches off leaves the voice dry. The file has no bundled graphical editor or independent project chord lane.

## Bring a browser plug-in

Use a WebCLAP build from a source you trust. A desktop .vst3, .dll, .component or .clap cannot be used here. The [WebCLAP specification](https://github.com/WebCLAP) describes the single WebAssembly file and directory bundle formats. The [example collection](https://github.com/WebCLAP/examples) includes independent effects and instruments.

1. Choose **Choose WebCLAP file** or drop one file onto the panel. Files can be .wclap, .wasm or .wclap.tar.gz containing one module.wasm. Selecting an external file does not start it. Choose **Load in worker** to run it locally. The browser may ask where to save downloads.
2. Use **Device** to select one plug-in from a multi-device module. Choose an audio clip for a processor or an existing MIDI clip for a sound generator. Use separate clips up to two minutes long. Audio arrives after clip edits, fades and channel mapping but before track effects and sends. An instrument gets the chosen part’s timed note events. The host applies note chance, chord mapping, note chains and tempo changes. The MIDI dialect can also carry controller data. The native CLAP note dialect uses note-on and note-off.
3. Search the controls or filter by **Modified**. An arrow next to an automatable control adds a ramp from its starting value to the selected end value. Up to eight ramps can run together. A ramp uses sample-offset events at intervals of at least 64 frames, capped at about 8,192 events per control. **Reset** returns controls to the device defaults.
4. Add up to ten seconds in **Tail after clip** when a sound rings out. A reported latency up to two seconds is removed from the start of the print. The processor gets the extra frames required to keep the end. For a mono input the two clip channels are averaged. The preview includes headroom. If the print peaks above full scale, the added track starts with attenuation. The WAV retains the floating-point samples.
5. A parameter change invalidates the prepared audio. Render again to hear it. **Unload plug-in** or close the panel when finished.

## Restore settings

**Save settings** exports numeric controls, ramp endpoints and the tail. **Load settings** accepts a matching settings file. **Save device state** and **Load device state** are available when a module exposes the optional state interface. Use state files only from trusted sources for the same device. A plug-in may decline to serialize its state. Keep a WAV print for exact playback.

After reopening a printed clip, load the same file and device, then choose **Use print settings**. The displayed short fingerprint helps identify the right file. Matching uses the full SHA-256 of the file. A different release, and even differently packed bytes of the same release, can require manually transferring the values. If the original clip has been removed, choose a replacement. Hidden state, external sample libraries and randomness may prevent exact recreation from numeric controls alone. Opening a project never loads a guest module.

## Limits and safety

- Only the selected module runs, in a fresh, cancellable worker for each action. The interface uses host controls. Bundled scripts, plug-in UIs and links are ignored. Guest code has no network, disk, microphone, MIDI hardware or host environment imports. Inputs are bounded PCM or event buffers. No plug-in path or executable payload goes into a project.
- A worker alone cannot establish trust. A constrained wasm32 import list, explicit memory limits, validated offsets, bounded state, cancellation and a watchdog limit impact. The watchdog stops a job after six seconds with no progress, or two minutes overall. Use code you trust.
- Up to 32 MiB per file, 64 MiB expanded archive, 4,096 entries, 64 MiB initial and 128 MiB maximum Wasm memory. One mono or stereo main output, at most one mono or stereo audio input and the first compatible note port. Up to 128 devices per module, 256 parameters and 1 MiB of optional state.
- The host uses Float32 stereo or mono at 48 kHz in blocks of up to 512 frames. Extra buses, MIDI-only output devices, dynamic latency, separate plug-in threads, custom UI, auxiliary files, hardware dependencies, external authorizers and plug-ins that require a complete operating system are outside this workflow. An unsupported device or invalid sample stops the job before a track is added.

## Reproduce the checks

`npm run test:vocal` exercises the built-in engine, editable prints, WebCLAP reader, state and audio. `npm run dsp:check` compares checked-in bytes with a fresh build using Clang and LLD 21.1.1. `npm run dsp:build` regenerates the modules and writes the standalone file to artifacts/vocal/plugins. A normal web build uses the checked-in modules without requiring a C++ toolchain.

The optional independent fixture directory is selected with MX_WEBCLAP_SAMPLES. It must contain the exact three [WebCLAP examples](https://github.com/WebCLAP/examples) identified in tests/webclap.test.ts. The optional `node scripts/webclap-reference.mjs chrome msedge firefox` uses the developer-supplied [browser test host](https://github.com/WebCLAP/browser-test-host) clap-audionode directory, with its [host library](https://github.com/WebCLAP/wclap-host-js) in wclap-js and [WASI](https://github.com/WebCLAP/wasi.wasm) in wclap-js/es6/wasi. Set MX_WEBCLAP_HOST to this directory. These reference resources are excluded from the site and source archive.
