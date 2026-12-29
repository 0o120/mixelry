# Playable instrument patches

Choose **Patch** in Instruments or search for **Playable instrument patch**. A patch collects the active built-in instrument, its layers, the effects rack, named controls, and connected mixer and MIDI channels. The original `.mxpack` sampler format and `.mxrack` insert format remain available separately.

## Build and play

1. Choose a source instrument, name the patch and choose one to four columns. The keys below the name play through the input stage. If an instrument has mapped sample zones, the panel offers their roots.
2. Use **Add control**, expand its name, and assign destinations. One control can move several parameters. Enter each amount in that parameter’s own units. A negative amount reduces the value. The displayed range shows the base setting and the endpoint at full control, bounded by the destination’s limits. Other active modulators can also affect the result. Reorder controls using the up and down buttons.
3. **Shared modulation** offers a MIDI controller, note velocity or a sine LFO. The change applies to the shared instrument parameter or mixer destination. Existing supported follower connections travel with the patch. Written timeline automation points stay in the original project.
4. **Per-voice pressure** maps polyphonic key pressure to gain and brightness independently for each channel and pitch. With custom mapping off, the instrument’s normal pressure response is unchanged. With it on, a fully pressed key can change gain from −36 to +12 dB and brightness by up to 100 percentage points in either direction. Gain applies to all layers. Brightness is audible only on voices with a compatible tone or filter. Channel pressure remains shared across that channel. Two overlapping voices on the same MIDI key and channel receive the same polyphonic key pressure.
5. **Add generator input** creates a muted note-source channel. Configure the linked MIDI stage for transposition, velocity scale, channel filtering, arpeggiation, intervals or echo. Play through the source channel to hear the generator. Local notes already on the destination instrument keep their direct path.

## Save, recall and share

**Save patch in browser** creates an independent local copy. **Local patches** lists, reviews, downloads and removes saved patches. A confirmed removal deletes the local preset only. Loaded projects retain their own controls and media.

This library belongs to the browser profile and exact origin, including port. Clearing site data, storage eviction and private browsing can erase it. Project library backups do not include the independent patch library. Download `.mxpatch` files before changing hosts or browsers.

**Download patch** writes a portable file. **Include original audio files** embeds the complete original samples and impulse responses with their file names and media tags. Review source licenses before distribution. A reference-only file records the dependency descriptions. The receiver must have the matching media or locate the originals. Matching uses the exact bytes, independent of filenames.

Drop one `.mxpatch` into the studio or use **Open patch file**. Review the channels, output destinations, sends, detector sources, instrument outputs and sample list. **Load patch** is available when all dependencies are present. The app verifies and decodes required audio before applying one undoable edit. It creates fresh track, insert, parallel-group, macro and articulation-library IDs and remaps internal references. The incoming master endpoint connects to the receiving master. A new empty MIDI part opens on the playable input. The receiving tempo and existing tracks are unchanged.

The package omits clips, takes, comments, markers, written automation, solo state and physical input/output selections. An external sidechain or audio follower receives a fresh channel with its static processing and routing. Supply its performance or external feed after import. A standalone note effect attached to a particular MIDI clip stays with that clip. Use a linked MIDI generator for a reusable live note transform.

## Format and limits

Version 1 starts with the seven bytes `MXPATCH` and byte `0x1a`. Its 48-byte little-endian header contains the version, reserved flags, UTF-8 manifest byte count and SHA-256 of the exact manifest bytes. In bundled mode the original audio payloads follow, ordered by their lowercase SHA-256 IDs. Repeated uses of one asset share its payload. Unknown processors, unsupported fields, missing targets, cyclic routing and mismatched media fail verification. Only built-in device data is accepted. The reader never loads code from the file or retrieves external resources.

The bounds are 32 channels, 32 instrument layers including their roots, 4,096 zones, 128 inserts, 64 macros, 256 macro destinations and 512 source files. Settings can occupy 4 MiB, original files 192 MiB in total, and decoded audio 512 MiB in total. Each file must fit the 64 MiB resident-sample limit. Bounce a shorter WAV for long streams and extract video sound before packaging.

Local storage uses a separate IndexedDB library named `mixelry.patches`. Only an explicit save writes a preset. Payloads are staged in 2 MiB blocks. The final summary becomes available after the last block commits. Cancellation and write errors remove pending data. An interrupted entry older than one hour can be removed from the list. Listing the library reads only summaries.

## Verification

```powershell
npx tsx --test tests/patch.test.ts tests/rack.test.ts
$env:MX_PATCH_BENCH='1'
npx tsx --test tests/patch-performance.test.ts
Remove-Item Env:MX_PATCH_BENCH
npx playwright test tests/e2e/patch.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit
```

On 2026-12-27, seven dedicated unit tests checked all bundled presets and inserts, layered key pressure, remapping, macro values, malformed records, reference matching and cancellation. A generated stereo sampler isolated two simultaneously held pitches on the same channel. A −12 dB pressure change altered only its requested voice. The neighboring channel remained bit-identical. A two-layer brightness probe reproduced the same isolation and returned to neutral after controller reset. Two independent installations of the same instrument, effect and generator graph matched sample for sample.

All twelve production patch cases passed in Chrome, Edge, Firefox and Windows Playwright WebKit, including a failure injected during the second local block and a successful retry. WebKit’s initial Blob storage failure motivated the portable byte-block implementation.

The Node 24 Windows CPU probe timed 128-frame blocks with 32 held Prism voices at 48 kHz. Each observation averaged 128 blocks. After six warmups, 25 observations gave the following medians and 95th percentiles in microseconds. The pre-change and post-change default and legacy-pressure sample checksums matched exactly.

| Configuration       | Previous median | Current median | Previous p95 | Current p95 |
| ------------------- | --------------: | -------------: | -----------: | ----------: |
| Default             |          218.88 |         221.00 |       242.91 |      250.47 |
| Legacy key pressure |          232.67 |         219.20 |       254.61 |      257.96 |
| Custom mapping      |               — |         226.05 |            — |      262.20 |

The optional response adds one shared 1 KiB lookup table per instrument channel. The probe excludes browser dispatch, driver latency and live deadline measurements. No physical device performance is inferred.
