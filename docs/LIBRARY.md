# Local audio library

Open **Library** above the project shelf. Choose **Project audio** for collected sources, **Folder index** for a reusable browser-local catalog, or **Drum kits** for original percussion. All file scans require an explicit file or folder choice.

## Project audio

**Collect audio** and **Collect folder** copy selected audio into the current project and attach a collection name. Full-history project saves include collected media. Choose a sound, check its waveform and use **Insert original** to place it on a new audio track at the playhead. Project audio also supports dragging from the shelf to the arrangement. Missing project media can be reconnected in **Projects → Recovery**.

**Generate local kit** still collects the original 16 Studio hits. Their source bytes and identifiers are unchanged. Each generated hit carries its provenance in the collection and asset metadata.

## Drum kits

Choose one of eight locally synthesized kits. As each pad becomes available, select it to hear one hit. Arrow keys move the selection, Home and End jump to the first and last pads, and Enter auditions the selection. Preview gain starts at −12 dB and stays out of the rendered mix. On a browser without Web Audio, collection and offline rendering remain available.

**Soft** sets MIDI velocity 56 and **Firm** sets 110. You can enter any velocity from 1 to 127. The seven additional kits use independent strikes at velocities 1–76 and 77–127. Each strike has its own excitation, damping and noise. The small waveform on each pad emphasizes the attack. The readout gives actual duration, channel layout and sample peak for the chosen layer.

| Kit | WAVs | Collected size | Character |
| --- | ---: | ---: | --- |
| Studio hits | 16 | 6.27 MiB | Original centered drum synthesizer, one strike per pad |
| Close room | 32 | 2.68 MiB | Compact shells, bright snare wires and a short room |
| Sub pulse | 32 | 2.31 MiB | Long low kick, rounded pitch bend, subdued metal |
| Circuit | 32 | 1.47 MiB | Rapid pitch drops and short, bright impacts |
| Soft brush | 32 | 3.07 MiB | Felt beater, brushed wires and soft cymbals |
| Woodwork | 32 | 1.67 MiB | Hollow wood resonance, hand percussion and dry beads |
| Foundry | 32 | 7.59 MiB | Inharmonic metal impacts with short stereo reflections |
| Arena | 32 | 11.47 MiB | Deep shells and long, wide stereo tails |

The catalog contains **240 distinct one-shots across 128 pad assignments**. All samples are 48 kHz. Studio hits are stereo 32-bit float. New hits use 24-bit PCM, mono through Woodwork and stereo for Foundry and Arena. No songs, loops, performances, external recordings or third-party kits are included. Bundled synth presets are counted separately.

- **Collect hit** adds only the chosen velocity layer to project audio. **Collect kit** adds all strikes. Duplicate IDs reuse the existing media and retain edited tags. Search by kit name, pad, instrument family, style or strike.
- **Create drum track** adds an empty MIDI part at the playhead and a velocity-mapped sampler in one undoable edit. The piano roll opens in drum mode. A key release lets a one-shot reach its natural end. Open, pedal and closed hats share a choke group. The kit contains no prewritten events.
- **Download .mxpack** collects the mapped sampler, original WAVs, layer ranges, credits and checksums without inserting anything into a project. Reopen the file with [Instrument packs](PACKS.md).
- **Remove kit from collection** affects the chosen bank only. It preserves active clips, sampler maps and their referenced files. **Show history files** exposes unused hits from earlier revisions. Undo restores the collection. A current-only portable save can omit unreferenced media. Full history keeps all originals. Removal leaves disk files alone.

The pad layout reads left to right across the four rows. The numbers are MIDI key numbers.

| Column 1 | Column 2 | Column 3 | Column 4 |
| --- | --- | --- | --- |
| Kick 36 | Snare 38 | Closed hat 42 | Open hat 46 |
| Rim 37 | Clap 39 | Pedal hat 44 | Crash 49 |
| Floor tom 41 | Low tom 45 | Mid tom 47 | High tom 50 |
| Ride 51 | Tambourine 54 | Cowbell 56 | Shaker 70 |

## Folder index and permissions

For larger libraries use **Folder index → Index folder** or **Index files**. A browser with no folder selector can use the file picker. The scanner accepts supported audio and self-contained media containers. It skips unrelated extensions before reading their contents, reports unreadable or unsupported files and ignores silent picture-only assets. Preview, insertion and metadata detection require access to the original bytes or an already verified project copy.

The index stores base filenames, byte lengths, codec and channel information, native rates and frame counts, SHA-256 digests, 384 signed min/max waveform pairs, accepted tempo metadata and the local labels you edit. Original audio, full source comments, folder paths, file handles and decoded PCM are excluded. The persistent records live in the `sounds` store of the separate `mixelry.library.index.v1` IndexedDB database. A browser that denies this database can still use an in-memory index until the tab reloads. Indexed metadata does not travel in a project archive by itself.

A browser-granted File reference lasts in the active tab until **Disconnect**, removal, clearing or a reload. After reopening, reselect files or a folder using the same index buttons. Identical bytes reconnect under the existing name and retain their labels, including when the source has moved or been renamed. Edited files become separate entries. Disconnected entries can still be searched and their stored waveform thumbnails inspected. **Available** limits the view to accessible sources.

**Forget this index entry** removes its browser metadata. **Clear folder index** asks for confirmation before removing this entire browser index. Both preserve project media and original files. **Disconnect** keeps metadata and drops this tab's external file references. Scans are cancellable before their metadata transaction commits. Closing the panel stops previews and aborts an active scan.

## Find, audition and insert

- Search uses all entered words across name, codec, collection, tags, tempo, root and rights text. Search is case- and accent-insensitive. Filter by collection, rating, availability or favorite. Sort by name, rating, duration or tempo. At most 48 rows are rendered at once. Arrow keys, Home, End, Page Up and Page Down move through the results from a focused file.
- Select a row to inspect its format, duration, size and checksum prefix. Toggle frequently used tags, enter comma-separated tags or add rights and credit notes. Rating and favorite changes apply to the current project or the folder index according to the active view. **Detect metadata** runs the local [timing and pitch analysis](MUSICAL.md) and applies supported tempo and key estimates. Uncertain estimates leave existing labels intact.
- Preview is limited to the first 12 seconds of both source and output. The first stereo pair or mono source is played at the chosen preview gain directly through Web Audio and excluded from project renders. A browser without Web Audio can still import and print. The preview mode uses a draft local stretch and short edge fades.
- **Match BPM** integrates the active project tempo map from the current playhead, including step and ramp changes. **Match key** moves to the nearest occurrence of the active project root. C is the fallback when no key has been set. A root shift transposes the source without changing its mode. Review the target length and transposition before inserting.
- **Insert matched** uses studio-quality local stretch and pitch processing, then records a new native-rate float WAV. The result keeps the source digest, its filename and relevant collection credits. For a folder-only source, just the rendered result is collected when an actual transformation is required. **Insert original** always preserves the original rate, pitch and timing. Both options verify the selected source before creating a track in one undoable edit.

## Implementation and limits

Drum synthesis and kit preparation are loaded on demand. Studio hits use the existing media renderer. New banks use a focused worker for percussive resonances, seeded friction and bead sounds, 2× saturation with filtered decimation, DC removal and optional room diffusion. It returns ready pads in small batches. Switching banks or closing the browser stops preparation. One bank at a time is staged with a 32 MiB combined WAV and decoded PCM limit, excluding worker overhead and scratch buffers. The largest selected bank uses 26.76 MiB by this measure. Collecting every bank uses 38,317,174 WAV bytes and 48,859,572 decoded sample bytes, plus project and browser overhead. No sample recordings are transferred at application startup.

One worker handles each batch. It hashes selected files before decoding, skips prior digests and already decoded duplicates, and discards working PCM after reducing an indexed waveform. For PCM files up to 64 KiB, hashing and parsing use the same exact read. Larger media use bounded reads and the [local codec pipeline](MEDIA.md). Index scans and folder previews request temporary decoder backing. They do not create a persistent decoded audio cache. Collecting an entire folder into a project still requires memory and storage for the project copies. Use the folder index to avoid collecting every sound.

Matching uses native sample counts and 48 kHz project positions with a 960 PPQ tempo map. The planner adapts intermediate anchors through ramps and rejects extreme speeds outside 1/16× to 16×. A matched print accepts up to eight channels, 128 MiB source PCM and 256 MiB combined input and output PCM. The local stretch processor accepts 8–192 kHz. Format support and compressed decoder availability vary by browser. For larger or unsupported sources, insert an original and edit a shorter section.

## Verification

```powershell
node --import tsx --test tests/library.test.ts tests/library-kits.test.ts
npm run build
npx playwright test tests/e2e/library.spec.ts tests/e2e/kits.spec.ts
$env:MX_KIT_AUDIT = '1'
node --import tsx --test tests/library-kits.test.ts
npx playwright test tests/e2e/kits.spec.ts --grep 'all native bank identities'
Remove-Item Env:MX_KIT_AUDIT
$env:MX_LIBRARY_FILES = '4096'
$env:MX_LIBRARY_LONG = '1'
npx playwright test --project=chrome tests/e2e/library.spec.ts --grep 'bulk indexing|folder throughput'
Remove-Item Env:MX_LIBRARY_FILES
Remove-Item Env:MX_LIBRARY_LONG
```

All fixtures are generated locally. Tests exercise unsupported-file filtering, digest recognition, controlled storage denial, cancellation, fresh-page reconnection, waveform content, quick tags, rights, keyboard paging, active song references and current-only cleanup. FFmpeg independently decodes the matched print. A four-second 44.1 kHz anti-phase calibration signal tagged at 90 BPM is transposed one semitone into a 120 BPM project and must produce exactly 144,000 frames at 48 kHz with the expected target frequency and zero residual between inverse channels.

### Recorded browser checks

The optional kit audit compares the ordered SHA-256 source IDs of every pad against versioned fixtures and independently hashes decoded PCM. All 240 source IDs and PCM hashes were distinct. The 224 additional samples started and ended at zero. Their highest measured true peak was −5.14 dBTP and the largest absolute mean was below 5×10⁻⁹ full scale. Maximum absolute zero-lag correlation between the corresponding soft and firm strikes was 0.659. A separate one-shot check triggered the long Arena crash one tick before a clip boundary and verified every output sample after the release against its expected scaled source with peak error below 4×10⁻⁸. These are numerical checks. Independent listening on physical equipment is unverified.

All 15 kit journeys passed in Chromium, Chrome, Edge, Firefox and Windows Playwright WebKit. Each target reproduced all eight ordered sample ID lists in `tests/library-kit-fixture.ts`. A downloaded sampler reopened on a fresh origin and rendered the same isolated kick sample for sample. For the seven new kits, the first enabled pad appeared in 69–284 ms and all 16 pads were ready in 0.49–1.66 s. Studio hits took 2.26–3.00 s to prepare in full. These are UI observations including browser scheduling and Playwright polling, measured on a shared test machine. They exclude audio device latency. The compact 480×720 layout was also checked in Chrome and Windows WebKit. The optional audit writes `artifacts/media-kits-<browser>.json`.

The following Chrome measurements used a local production build on Windows 10 and an AMD Ryzen 9 3900X with 32 GiB RAM. GPU acceleration and cross-origin isolation were disabled. Power mode was unknown. The large folder run needs about 283 MB of temporary space and deletes only its own test files. Results are written to `artifacts/media-library-*.json`.

| Generated batch | Worker scan | End to end | Notes |
| --- | ---: | ---: | --- |
| 1,024 unique 40 ms mono WAVs plus nine renamed copies | 0.33 s | 1.36 s | Search to a single visible result took 28 ms. Re-reading a small PCM file for each header previously cost 1.74 s worker time on this workload. |
| 4,096 unique 40 ms mono WAVs plus nine renamed copies | 1.44 s | 4.63 s | Reconnecting all 4,105 files took 1.22 s of worker time and introduced zero records. A search took 30 ms. |
| 256 four-second stereo WAVs selected as a real directory | 3.25–3.39 s | 3.43–4.09 s | 282,942,464 input bytes at 44.1, 48, 88.2 and 96 kHz. There were 393,216 peak bytes and 78,098 serialized metadata bytes in the index. |

The worker time covers hashing, decoding, waveform reduction and duplicate checks. End-to-end times include the file selection test command, worker startup, persistence and visible completion. The scanner performs one sequential pass and releases PCM between indexed items. At 4,096 entries, the page's measured retained JS heap rose by 3,392,304 bytes and backing storage by 6,295,734 bytes. Of that buffer growth, 6,291,456 bytes were waveform pairs. For the separate 256-file scan, the buffer delta was 396,999 bytes while connected and 1,231 bytes after clearing and closing the panel. Measurements are Chromium protocol snapshots after garbage collection. They exclude the separate worker's peak, native file mappings, disk database overhead and the rest of the browser process.

All 20 browser checks passed on the root path across Chromium, Chrome, Edge, Firefox and Windows WebKit. They exercised activation, permission-scoped indexing, disconnected metadata, renamed-file relink, matched print, storage denial, kit removal and undo. Firefox's short scan occasionally completed before its cancel-button click settled. The progress display was stabilized and the cancellation case now uses an independent 1,024-file batch. Three consecutive Firefox cancellation and retry journeys then passed. The folder chooser is used where available, with individual-file selection as a fallback. Browser support does not imply persistent permission to inspect a user's filesystem.
