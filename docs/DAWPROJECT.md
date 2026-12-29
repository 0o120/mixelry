# DAWproject exchange

Use **Project → DAWproject exchange** or search for **DAWproject** with Ctrl+K. This is an editable interchange subset of [DAWproject 1.0](https://github.com/bitwig/dawproject/tree/ee4dcdde75940f30e14e55401a26955a58b8322b). Keep a full portable mixelry project for revision history, devices and alternate material.

## Bring in a session

1. Drop a single `.dawproject` on the studio, or use **Import → Choose DAWproject**. Ask the sender to include the original audio. External paths and network addresses cannot supply media.
2. Review the title, track list, clip and event counts, the rounding summary and transfer notices. **Save report** downloads the list as a text file. Unavailable instrument sounds, omitted processing and unsupported controls appear here. No incoming device or plug-in state is loaded.
3. **Open as new project** checks the current save before switching to a new project ID with the incoming tempo and meter. **Import selected tracks** opens the regular track-mapping dialog instead. Choose tracks, controls and routing, then choose seconds or musical placement against the receiving clock. You can return to the exchange review or undo the merged tracks in one edit.
4. Check the timeline and replace any placeholder synthesizers. Compare with the sender's aligned reference mix or WAV tracks, using just one version of a sound at a time.

A cancelled import discards the staged candidate. Invalid archives, missing referenced audio, corrupt data, unknown routing destinations and oversized input stop before the active project is replaced. A successful import can be saved offline like any other project.

## Send an arrangement

**Export → Download DAWproject** packages the current arrangement. The export review appears before downloading. Complete referenced media may contain trimmed-out material and original recording metadata. Verify those files before sharing.

**Include aligned WAVs and MIDI in an exchange ZIP** creates a separate outer ZIP containing the editable project, a report and these backups.

- `Mix.wav` includes the master path. Individual post-fader WAVs include channel processing, sends as heard through return channels, and current mutes and solos. All prints are stereo Float32 at 48 kHz and share the same zero and end, including estimated tails.
- Track, bus and return prints can overlap in the signal path. Mix only one routing level at a time, and mute the reference mix when using individual prints. A sum of tracks can differ from a processed master.
- `Arrangement.mid` is a Type 1 Standard MIDI File at 960 ticks per quarter note when MIDI clips are present. Event conversion to integer MIDI ticks has its own rounding. The editable file uses decimal beat times.

For a very large project, use the editable file alone and export selected stems separately. If plug-ins exist only in the originating DAW, request that DAW's audio print. A substitute synthesizer in mixelry cannot recover the original sound.

## What transfers

| Area | Supported behavior | Limits to review |
| --- | --- | --- |
| Time | Project timeline at 48,000 frames/s, seconds and quarter-note beats, fractional ticks at 960 PPQ, step and beat-linear tempo changes, meter changes and markers | Seconds-linear tempo ramps use bounded steps that preserve the integrated endpoint. A ramp ending in a jump can require a point just before the next node. Negative project time is trimmed. Region ends and marker track membership can be lost. |
| Arrangement | Named tracks and groups, basic channel roles, output routes, pre/post sends, mute, solo, gain and pan, selected automation targets | VCA links, custom mixer layouts, compound pan laws, nonstandard control curves, macros, live routing and sends with independent pan need review. Linked clips become independent. Loops expand into visible slices. |
| Audio | Embedded originals, sample rate, native trim handles, seconds or beat placement, fades, muted clips and timing pins | Pitch-preserving algorithms differ by host. Monotonic audio warps use variable playback speed. Reversal, explicit channel remapping, complex fade phase and clip automation can require a region print. A printed region retains its audible duration and loses hidden handles. |
| MIDI | Note timing, duration, pitch, velocity, note-off velocity, channel, overlapping notes, ordinary CCs, channel and key pressure, program changes and pitch bend | Continuous controllers become discrete messages. Fractional normalized velocity is rounded. Per-note expressions, local probability rules, generators and hidden takes or patterns can differ or be omitted. Imported notes initially use a local synth. |
| Media and processing | WAV, AIFF and FLAC originals can pass through unchanged. Other locally decodable sources can be transferred as native-rate Float32 WAV. | Video, launcher scenes, project collections, reference tracks, unselected takes, device states, proprietary instruments, effects, sidechains and reference monitoring require another handoff or audio prints. |

The archive uses `project.xml`, `metadata.xml` and relative media paths such as `audio/0001.wav`. Complete originals are deduplicated by digest on import. Repeated use of an unchanged source needs one embedded member on export. Original samples are read using native source offsets. Project boundaries round once to the nearest project frame. The report counts fractional frame rounding above numerical noise and records the largest change. Clip and channel gain use linear amplitude in the editable file. Center pan is 0.5 normalized.

## Input limits and privacy

Processing stays in the browser. No model, plug-in or file host is contacted. ZIP entries use stored or Deflate compression. The importer checks the central directory and local headers, rejects unsafe paths, duplicate names, encrypted data, links, overlapping entries, multi-disk files and Zip64, and verifies checksums when reading XML and referenced audio. It skips unreferenced members and plug-in data. XML must be UTF-8. DTDs, entity declarations, extra processing instructions, active markup, unknown reference IDs and circular timeline references are rejected. Runtime checks enforce the supported subset. Independent schema validation is separate.

| Limit | Bound |
| --- | ---: |
| Archive and sum of declared uncompressed members | Below 2 GiB |
| Individual ZIP member | 1 GiB |
| ZIP member count / central directory | 2,048 / 8 MiB |
| Maximum expansion ratio | 1,200× |
| Project XML / metadata XML | 8 MiB / 512 KiB |
| XML elements / nesting depth | 230,000 / 32 |
| Tracks / audio files / clips | 512 / 512 / 30,000 |
| Events / nested timeline visits | 165,000 / 400,000 |
| Staged decoded audio with previews | 384 MiB after each source |

The staging budget excludes source Blobs, worker copies, rendering and temporary decompression buffers. Browser memory or quota pressure can impose a smaller practical limit. A diagnostic text file is available in the dialog before confirmation. The project is staged again for the destination's track mapping and revision checks.

## Reproduction

The regular test suite uses independently assembled Deflate archives, generated impulses and noise, and single-key overlapping MIDI events. It never opens personal sessions or contacts a remote DAW. Use an existing build and the project test environment.

```powershell
node --import tsx --test tests/dawproject.test.ts
npx playwright test tests/e2e/dawproject.spec.ts --project=chrome --project=msedge --project=chromium --project=firefox --project=webkit
```

For an independent check, provide local copies of [Project.xsd](https://github.com/bitwig/dawproject/blob/ee4dcdde75940f30e14e55401a26955a58b8322b/Project.xsd) and [MetaData.xsd](https://github.com/bitwig/dawproject/blob/ee4dcdde75940f30e14e55401a26955a58b8322b/MetaData.xsd) in a schema directory. The optional Python script uses an existing lxml installation and checks those schema digests. It is intended for the small generated test files only. Supply the path to `roundtrip.dawproject` from the test output. Choose a new, unused return filename.

```powershell
python -B tests/dawproject-validate.py $schemas $generatedArchive --edit artifacts/return.dawproject
$env:MX_DAWPROJECT_RETURN=(Resolve-Path artifacts/return.dawproject).Path
npx playwright test tests/e2e/dawproject.spec.ts --project=chrome -g "independent XML"
Remove-Item Env:MX_DAWPROJECT_RETURN
```

On 27 December 2026, five archive and export unit tests passed. Thirty-five browser checks passed across Chrome, Edge, Chromium, Firefox and Windows Playwright WebKit. Independent validation checked 34 XML documents in 17 archives, including all 15 browser exports and both generated interchange fixtures.

The 44.1 kHz source started at arrangement frame 6,000 with 11,025 hidden source samples. A muted 48 kHz source started at frame 57,600 with 6,000 hidden samples. Both source hashes survived. The fixture changed from 4/4 to 7/8 with a tempo ramp, carried two overlapping events and three controllers, and included an unavailable device. Its normal, warped and reversed re-exports passed both official XSDs. The reverse print matched every expected Float32 sample. The independent XML editor changed the second event to tick 360 with duration 240, changed a fader and renamed a marker. The browser imported those edits while retaining the audio handles.

An XML schema validator and an independent ZIP/XML editor do not cover how commercial DAWs interpret an arrangement. Two independent workstation round trips remain unverified. For that check, open the generated project in each target application, record its version and import warnings, adjust one isolated test event, save a self-contained file, then compare the returned timing, audio hashes, levels, fades, routes and MIDI with the answer sheet above. Record any application-specific conversion or error before claiming interoperability.
