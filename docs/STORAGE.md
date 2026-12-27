# Local storage and offline use

## Saving and moving a studio

- **Saved in this browser** means the browser completed its publication transaction. Clearing site data, losing the browser profile, storage pressure and private browsing can still erase it. Chrome and Edge can grant persistent storage through a user request. Treat the reported [storage estimate](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria) as advisory.
- **Unsaved changes** means keep the tab open. Free space or retry, and download a portable project. A browser download signals a handoff. A native save can report completion after its writable stream closes.
- If publication fails, the Projects dialog can hold a verified temporary copy with a 64 MiB total limit across tab copies. These can be reopened or downloaded from Recovery. They are lost when this tab closes or reloads. After a fallback download, confirm receipt only when you have the complete file.
- A full `.mixelry` file carries every retained revision and every original in that project's media table. A current-only file keeps the active revision, resets its parent and collects just its referenced media. Treat either file as private. It can contain recorded speech, original filenames, tags and notes.
- Large histories can use the compact layout. Open those files with a build that supports layout 2. To transfer just the active song to an older installation, a current-only file usually uses layout 1. Keep a separate full backup before omitting revisions.
- **Before rolling back the application**, make a full portable backup in a compatible build. Older builds can refuse a locally saved project containing compact revisions. Return to a compatible build to reopen it. Clearing site data would remove both the project and its recovery records.
- Restoring a previous save or importing a project should create a copy. Relinking requires the original bytes, even when a different recording has the same filename.
- A missing-file request leaves the current session untouched. In Projects → Recovery, choose **Search this browser** to check retained originals in mixelry’s own storage. You can also choose likely originals together or drop them onto the recovery panel. The app checks byte counts, content hashes and decoded dimensions. An explicit preview opens the remaining tracks read-only with missing clips marked. Relink before exporting.
- Recover unfinished takes and pending saves first. Restore any wanted projects from the trash. A `.mixelry-backup` contains all active saved projects, including complete histories with shared originals stored once. It excludes trash, pending journals, orphaned staging, unfinalized takes, settings and the offline shell. Import stages new IDs then publishes the entire batch in one transaction. A failed import leaves existing projects and the editor untouched.
- Browser storage follows the origin (scheme, host and port). Other applications under the same Pages host can share it. Folder prefixes organize storage without isolating it. Before moving to a custom domain, make a library backup, import it under the new host, reopen important versions and verify playback. Keep the old origin and backup until verified.

## Publication and recovery

The public APIs live in `src/storage/index.ts`. A dedicated worker handles save and load. Audio and MIDI use separate worker queues for recording. A serialized, interruptible worker handles portable transfers. Each request carries a protocol version, operation and request ID.

1. A [Web Lock](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API) named `mixelry.writer.<projectId>` admits a single editing tab. On opening a project the app waits up to 350 ms for a closing page to release its native lock. It then reads the project with the granted lock, or opens read-only if the other tab is still editing. Choose **Reopen to edit** after the other tab closes. The app requests a fresh copy before allowing changes. Other writer operations request immediate access. A durable ownership token also fences delayed messages. Without native locks a renewable IndexedDB lease lasts 45 seconds with a 15-second heartbeat. A background tab that lost its token must reopen or save a copy.
2. Originals use lowercase SHA-256 of their exact encoded bytes. At most 2 MiB goes into each hash read. Small files use Web Crypto where available and larger files use the pinned MIT [@noble/hashes](https://github.com/paulmillr/noble-hashes) SHA-256 implementation. The storage worker writes an immutable UUID file in [OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system) under `mixelry/media/`. It checks [sync-handle](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createSyncAccessHandle) write counts, flush, size, close and readback digest before publishing an address. If the API is unavailable, 2 MiB IndexedDB parts produce a seekable composite Blob.
3. IndexedDB `mixelry.studio` holds `catalog`, `generations`, `revisions`, `journal`, `leases`, `media`, `parts`, `takes` and `takeChunks`. Immutable revision documents and the ordered generation manifest are keyed by checksum. Saves transfer changed revision objects only. Media, edited revisions, manifest and journal are staged before the catalog changes. The worker checks new records on readback and checks the writer and expected generation at publication. A strict transaction swaps current and previous generation pointers and retires the journal. Repeated saves of the same generation keep the previous good pointer.
4. A crash before publication leaves the catalog unchanged. `pendingSaves` and `recoverSave` expose complete staged manifests. `previousProject` reads the prior committed generation. `loadWithMissing` identifies unavailable originals. `relinkMedia` checks the replacement length and hash before switching its address. Repairing a damaged file keeps the prior physical file for explicit cleanup.
5. Trash is reversible. Cleanup recomputes reachability with a separate shared/exclusive maintenance lock and fenced IDB claims. Active projects, trash, current and prior generations, pending journals and all recording chunks stay protected. A corrupt live generation or a missing media address stops the scan. Before deleting detached metadata, cleanup verifies every retained revision digest. Before deleting possible duplicate media, it verifies retained sources whose sizes match the candidates. These checks protect a recovery copy when a damaged address points at the wrong UUID. Preview bytes count logical document and media payloads. The browser's actual disk usage and reclaim timing can differ. Only detached UUIDs in mixelry's media directory and detached database entries are eligible.

Loading compares adjacent verified revisions and shares equal subtrees at the same position. The receiver freezes multi-revision histories again after the browser clones a worker message. Editing creates a new snapshot. Large imports stage immutable documents in batches of up to 32 records or 8 MiB of UTF-8 JSON. A larger individual record gets its own batch. Readback must equal the exact validated text. The maintenance gate protects staged records until publication. An interrupted staging batch can leave detached records for cleanup, while the visible catalog retains its earlier head.

### Local history representation

The IndexedDB version, store names, project schema and portable formats are unchanged. Existing complete JSON records keep their exact addresses. Opening a project does not migrate or overwrite any existing revision. A generation can contain both old and new addresses.

| Key in the `revisions` store             | Content                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A 64-character lowercase SHA-256 digest  | Original complete revision JSON. The digest covers its exact UTF-8 bytes.                                                      |
| `base1:<base digest>`                    | One immutable full snapshot used as a checkpoint. The digest covers its complete JSON.                                         |
| `delta1:<base digest>:<revision digest>` | One bounded operation against the indicated full checkpoint. The second digest covers the **complete reconstructed revision**. |

An edit is eligible at four or more retained revisions when both snapshots are at least 128 KiB, the checkpoint is no larger than twice the new revision, and the operation occupies at most one quarter of the full JSON and at most 256 KiB. A dense rewrite falls back to a complete record. A local edit can only use a full checkpoint, so no chain of prior edits needs to be replayed. The operation syntax is the same restricted literal, object and array representation as portable layout 2 below. The checkpoint is independent of musical ancestry and can support multiple branches.

The first qualifying edit can require an extra full checkpoint to keep earlier standalone records intact. Subsequent small edits reuse it. A worker can retain one parsed checkpoint up to 4 MiB of serialized data between saves. The cached value is reused only after comparing a new database read with the verified text. Editing replays the serialized operation against that checkpoint and compares the result with the complete intended JSON before staging. A read verifies the checkpoint and final expanded digest, then checks the ordinary revision schema and media dependencies. Where available, Web Crypto handles metadata blocks from 32 KiB through 8 MiB. The existing SHA-256 implementation covers the remaining sizes.

Repeated media lists have a separate optimization in `src/storage/references.ts`. Only a `delta1` entry can replace a list of at least four IDs with `{"sameAs":0,"count":4}`, for example. The index is zero-based within the stored revision order and must designate an earlier **literal** list with the exact count. Every referenced ID must exist. Lists with different order, shorter lists and standalone revision references remain literal. Reordering or pruning history recomputes all such positions. The 1,024-source, 1,024-revision reference-table test measures 316,156 bytes against 70,403,932 bytes for the equivalent all-literal legacy table, which exceeded the 64 MiB generation limit even before the asset table was added.

Cleanup follows checkpoint dependencies from active and previous generations, trash, journals and journal bases. A checkpoint can retain earlier metadata while a surviving edit uses it, including after the corresponding visible snapshot is pruned. A portable file includes only the retained project revisions and requested media. Unused records stay available for explicit cleanup. Recovery compares logical hashes and ordered asset lists and verifies the restored copy's actual records before removing the journal. Older releases that require bare hexadecimal revision keys reject a generation containing these new addresses before opening or cleaning it. Their digest-only orphan scans also ignore the reserved keys. An earlier generation remains useful for rollback only while it is still retained and readable by that build.

### Stretch source retention

A Ctrl-edge duration edit can attach `stretchSource` to an audio clip. The clip’s `assetId` points to the rendered file. The retained mapping records the original `assetId`, original length, native offset, speed and optional warp anchors. It also records `rendered` and `renderedLength` for the complete rendered file. Lengths and warp positions use 48 kHz project frames. Offsets and warp source positions use the original file’s native frames and can be fractional.

Extending a fractional cut can leave the first rendered sample at a fractional native position. The optional `stretchSource.renderOffset` stores that phase in native samples, from zero inclusive to one exclusive. A missing field means zero and stays absent on transfer. This phase belongs to the full rendered window. A later trim can change the visible clip’s offset independently. The reader adds the phase before rounding the expected frame count, using `max(1, round(renderOffset + renderedLength × nativeRate / 48000))`.

Validation requires audio in both assets, a matching render digest, equal native rates and channel counts, and the expected native frame count after rounding. A content-identical render can share its original digest. Trimming the visible clip leaves its full render length available for verification. A replacement such as a spectral repair, pitch correction or separated estimate clears the old mapping so a later duration edit cannot silently bypass the replacement.

The editor and storage reader both call `checkStretchGeometry` in `src/storage/stretch.ts`. It checks source bounds, positive speed and duration, an available native sample range and forward warp anchors spanning the original clip. Empty anchor lists use the linear mapping. Whole-file durations round to the nearest project frame with a minimum of one. This can put the nominal end a fraction of a project frame beyond the native file, or span several native samples for a very short high-rate file. The original bytes remain intact.

The existing revision scan collects both content hashes wherever the clip lives, including alternate playlists, live cells and frozen sources. Local saves, both portable layouts and library backups retain the original bytes. A current-only archive can omit intermediate renders while retaining the current audio and its root for further editing. Missing or damaged original files need relinking even if the rendered audio is still available.

### Recovering detached originals

The search starts only on request. It can recover media after a missing or incorrect database link when the original bytes are still present. It cannot recreate an erased recording. A partial result lists the files still needed. After all originals are relinked, ordinary project loading checks them again before switching sessions.

1. The worker verifies the saved project generation and the requested asset IDs, byte counts, rates, frame counts and channel counts. It scans only original-media UUIDs in the `mixelry/media/` OPFS directory and block keys in the `parts` store of `mixelry.studio`. It skips subdirectories, unfamiliar names, addresses owned by other content IDs, incomplete chunk groups and unsupported registry records. It leaves recordings in progress, caches, user folders and other applications alone.
2. The read-only pass filters by size and calculates SHA-256. Only exact matches return to the editor. It decodes them and confirms their dimensions. The second pass acquires the project writer and an exclusive maintenance gate. It checks the generation and prior registry state again, verifies the complete block layout, then hashes the stored bytes again. A changed candidate, a conflicting writer or cancelled verification leaves the existing links in place.
3. One strict IndexedDB transaction rechecks the writer, gate, project generation and prior addresses before publishing all verified links. The original files keep their existing UUIDs. No revision, recording packet or physical media file is rewritten. A cancellation arriving after transaction completion can stop subsequent opening, while the verified links remain available on reopen.

The inventory caps the registry, OPFS directory and candidate groups at 250,000 entries each. The block-key ceiling covers 2 TiB at 2 MiB per block plus 250,000 partial tails. Total candidates are limited to 250,000 and 2 TiB. File selection remains available when search is unavailable. An unsupported registry schema is preserved. Cleanup ignores unfamiliar document and chunk representations and refuses an unrecognized registry.

### Audio take journal

The packet offset counts native capture frames from take start. Each numbered packet commits its copied planar float channels, checksum and updated take header together. The caller retains ownership of its PCM. A separate worker queue caps in-flight copies at 128 packets or 16 MiB, whichever comes first. The capture UI applies its own smaller queue limit. Overlap, changed channel layout and backpressure produce errors. Gaps contribute missing frames and retain their timeline spacing.

Each take route can retain an explicit source channel or a stereo pair. Both indices are zero-based and must exist in that take’s recorded channel count. A mapped right channel requires a different explicit left channel. The dry WAV keeps all channels in original order for later recovery. A six-channel fixture recovered a 6 + 3 stereo route, a separate mono channel 5 and an 11-frame placement offset after writer closure. An independent RIFF walk checked every native sample and the extensible float header in Chromium, Firefox and Playwright WebKit with both native and fallback storage.

`finalizeTake` walks the packet cursor with 1 MiB of interleave scratch and returns an exact float32 WAV or RF64 Blob plus a gap count. Missing packets contribute silence in place. The older `recoverTake` helper returns a chosen PCM range up to 512 MiB. An abrupt close can lose packets still in flight, including an unknown missing tail. Mark recovered recordings incomplete even if the committed part has zero internal gaps. Only discard the journal after final media and revision publication succeeds, or after explicit user discard. A recording takes additional space while both the dry journal and final original exist.

During a normal stop the live transport can also supply its not-yet-committed suffix. The finalizer merges the two sequences by native frame number, retaining committed overlaps once and preserving any known terminal gap. After a failed write no later packet is acknowledged past the failure. The browser can therefore use the retained ending even when a long recording has already released older PCM. The live journal remembers original channel routes, manual advance, loop and punch. Recovery never overwrites existing clips.

### MIDI take recovery

After an unexpected close, open **Projects → Recovery** on the same browser origin. Check whether the last project save already includes the performance. A crash between a successful project save and removal of its MIDI checkpoint can leave both copies.

- **Recover to track** adds an undoable instrument track to the project currently open. A recovered live overdub goes to its own timeline track, leaving any existing cell untouched. The track uses the default instrument. If the tempo changed, the app maps attacks, releases and controls through both tempo maps to preserve their original times. Recovery leaves project timing, routing and other tracks alone.
- **Download MIDI take** exports an SMF type 1 file at 30,720 PPQ using the recorded tempo, meter and key maps. Normal MIDI file limits and tempo-ramp approximation apply. Downloading leaves the checkpoint available.
- **Discard MIDI take** asks for confirmation and removes only that take. A normal stop waits for the captured revision to be saved before deleting the checkpoint. Empty takes can be removed immediately. A failed placement or save retains the last committed checkpoint.

Close the recording tab before recovery. If another tab is still editing the source project its writer lock can also prevent recovery. Without Web Locks, allow up to 45 seconds after a crash and refresh Projects. A failed checksum or unrecognized header leaves the data in place. Site-data clearing can erase it. Portable archives and library backups exclude these pending recordings.

`src/midi-journal.ts` copies numeric MIDI fields into a bounded queue. The capture path accepts typed keys, device events, signed pitch bend, program, controller and pressure changes, note-off velocity and explicit all-keys-off messages. Arming a take starts the worker without writing a project or an empty checkpoint. The first note or control queues the first group of events at the end of the input turn. A lone note release before the first attack or control cannot create a playable take and does not start the journal. The worker requests an explicit commit on supported browsers as soon as all writes have been queued in the strict transaction. **First recovery checkpoint saved** appears only after the browser signals transaction completion. Later writes run approximately every 250 ms after completion or when a batch fills. While a key is held, the journal advances its saved playhead and loop pass even with no incoming messages. A terminal seal records the exact stop boundary. Switching away from the page requests an early checkpoint.

Recovery ends held notes at the last durable playhead using the same note-pairing, loop folding and one-tick minimum duration as normal input. A crash can lose in-flight events or an entire take before its first checkpoint. Background timer throttling and slow storage can extend that window. A full queue, exceeded limit, writer conflict or failed transaction stops further checkpointing and warns once. The ordinary in-memory take continues. Download a portable project after stopping if local persistence failed.

The database stays at version 1. All three MIDI keys use the existing `takeChunks` store. Audio packets use a numeric second key component and remain disjoint.

| Compound key                     | Stored fields                                                                                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `['midi1.header', takeId]`       | Take, project, track and optional live cell IDs, overdub flag, local writer token, creation time, start and terminal project frames, loop pass, counts, digests and stop status |
| `['midi1.clock', takeId]`        | Immutable tempo, meter and key maps plus loop bounds and enable flag                                                                                                            |
| `['midi1.batch', takeId, index]` | Take ID, sequential index, preceding digest and numeric event tuples containing exact 48 kHz project frames and optional loop passes                                            |

Each record contains bounded JSON and its SHA-256 digest. The first batch links to the clock digest. A strict transaction checks the writer and previous header before committing the next batch and header together. Playhead-only updates replace the header. Recovery verifies key order, counts, chain, digest, time maps and event ranges, then replays through the same `MidiTake` implementation in the worker. Recovery and discard reacquire writer ownership and compare the selected header digest. No device names, port identifiers, user IDs, audio, instrument state or complete project snapshots are journaled.

Each take permits 262,144 events, 8,192 queued events plus one in-flight batch, 512 events per batch and 16,384 combined timing-map points. Encoded records are capped at 16 KiB for a header, 32 KiB per batch and 2 MiB for the clock. The local journal creates no project revisions until the user stops or explicitly recovers.

## Portable binary format

Both layouts store uncompressed immutable media slices so large original files can be addressed directly. There is no path extraction, executable payload loading or media decompression during archive parsing. The bounded metadata is UTF-8 compact ECMAScript JSON. The reader checks its exact reserialization to reject duplicate keys and ambiguous encodings. All integers in the fixed header are little endian.

| Offset | Bytes    | Value                                                                      |
| ------ | -------- | -------------------------------------------------------------------------- |
| 0      | 8        | ASCII `MIXELRY` followed by byte 0x1A, or `MIXBACK` and 0x1A for a library |
| 8      | 2        | Envelope version 1 or 2                                                    |
| 10     | 2        | Reserved, must be zero                                                     |
| 12     | 4        | JSON byte length, at most 64 MiB                                           |
| 16     | 32       | SHA-256 digest of exactly the JSON bytes                                   |
| 48     | variable | JSON followed by the payload                                               |

Layout 1 project JSON has `units`, `history` and `project`. Units are 48,000 arrangement frames per second, 960 ticks per quarter and source-frame offsets. Frame ranges are half-open. History is `full` or `current`. The project follows schema 1 in `src/model.ts`. Its `assets` table keys are sorted lexicographically to determine payload order. Each original occupies exactly its declared byte count. End-of-file must match the computed size. The media budget is 2 TiB subject to stricter available storage, memory and codec limits. Use the native stream path for large backups.

### Layout 2 history

The writer prefers the original layout for up to 8 MiB of logical project JSON and when the compact representation provides no savings. A legal project at the depth boundary can require layout 2 to accommodate the outer wrapper. Layout 2 changes the storage of the revision array only. Project schema, units, media, IDs, active head and actual parents are unchanged. The manifest adds three fields.

| Field      | Meaning                                                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `encoding` | Exactly `previous-snapshot-1`                                                                                                                                    |
| `expanded` | UTF-8 bytes of the compact JSON for the complete reconstructed project, excluding the envelope                                                                   |
| `logical`  | JSON value count of that project, counting each array, object and scalar once per position, including repeated inherited positions. Property names are excluded. |

The first element of `project.revisions` is a full snapshot. Each subsequent element describes how to obtain the next snapshot from the preceding element in **storage order**. Branch parents are independent of this order. A child can precede its parent in the file. The decoder checks the complete ancestry graph and active head after applying the operations.

| Operation              | Meaning                                                                                                                                                                                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[0, value]`           | Replace this position with the exact literal JSON value. This also represents a new field, a new array element or an entirely new snapshot.                                                                                                                                        |
| `[1, keys, changes]`   | Rebuild an existing object. A null `keys` retains existing field order. Otherwise the unique ordered string list gives the full result, including additions and excluding deleted fields. Each member of the `changes` object is a nested operation on the field of the same name. |
| `[2, length, changes]` | Rebuild an existing array at a nonnegative integer length. Change keys are canonical decimal indices inside the new length. Every appended slot must have a value. Shortening removes the tail.                                                                                    |

An omitted change inherits the value at exactly that key or index. The notation has no general object paths, executable expressions, arbitrary references or lookup into a different branch. A literal array that looks like an operation remains data inside its literal wrapper. The writer can replace a dense set of changes with a literal to reduce size. For example, the following fragment changes just the master gain inside an existing song while retaining the other fields.

```json
[1, null, { "master": [1, null, { "gainDb": [0, -3] }] }]
```

The decoder in `src/storage/history.ts` recomputes both declared counts using shared subtrees. Each newly allocated object or array is charged one entry plus its complete field or slot count. Changing one index of a wide array still incurs the cost of the entire new array. Distinct literal positions count separately, even if the writer happened to use one object for both. No expanded project string is needed.

| Independent bound                                            |           Limit |
| ------------------------------------------------------------ | --------------: |
| Serialized manifest and any individual revision              |     64 MiB each |
| JSON values in the wire document and any individual revision | 10,000,000 each |
| Reconstructed project depth                                  |              48 |
| Layout 2 syntax depth, including operation wrappers          |             104 |
| Reconstructed logical project bytes                          |           1 GiB |
| Reconstructed logical values                                 |      64,000,000 |
| Newly allocated container and field entries                  |      10,000,000 |
| Combined metadata in a layout 2 library                      |           8 GiB |

Available browser storage can be lower than these limits. A project whose edits replace large unrelated material may exhaust the serialized limit before the logical limit. Save the active song separately and retain the original browser session or full backup if a limit prevents transfer.

### Library layout

A library index has `projects` entries with original project ID and metadata envelope byte count. Every project envelope appears in order, without its payload. All unique media follow once, sorted by digest. IDs and sizes are checked before the final add-only catalog transaction. Identical names can coexist.

A layout 1 library contains only layout 1 projects. A layout 2 library contains at least one layout 2 project and can also include layout 1 projects. The aggregate library budget counts layout 1 manifest bytes and layout 2 reconstructed project bytes. Projects are checked and staged one at a time with fresh library IDs. Cancellation, a bad nested envelope, failed readback, missing originals or a quota error during the final catalog transaction leave all existing projects available.

Checksums detect corruption. They do not authenticate authorship. The reader checks the schema, timing, numeric bounds, references, duplicate IDs, parent and routing cycles, unsafe object keys, media names and excessive nesting before use. Opaque JSON extension state is retained. The editor stages codec decode and checks actual dimensions before replacing a session. Unsupported envelope or project versions leave the original untouched. A single-song schema 0 development fixture migrates into a new root revision in memory. No earlier commercial project format is implied.

## Offline shell

`node scripts/storage-shell.mjs` runs last after Vite and deployment notices. It fingerprints each file including worklets, workers, fonts and lazy codecs, and generates `dist/mixelry-sw.js`. Optional packs and models stay outside this cache. The existing relative web manifest works from either deployment path.

`src/storage/offline.ts` registers the worker only on an explicit request from a secure production build. [Service worker lifecycle](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers) is browser-managed. The worker checks each response's length and digest before caching and serves only listed local GETs and the exact shell navigation. A failed update leaves the working version intact. An update waits for old controlled pages to close. There is no forced reload or activation. Reopen the studio after enabling to use it offline. Missing entries can be repaired by enabling again online. Removing the shell deletes only the matching scope's mixelry caches and registration. Browser projects and other scopes remain in place.

The source separation worker and ONNX Runtime Web binary form a separate opt-in group. The default shell excludes them. The [source separation guide](SEPARATION.md) explains installation. Downloaded models stay in tab memory. Neither downloaded nor manually selected models enter the offline cache. A new shell version can require enabling this group again.

## Repeatable checks

Run in the project root after installing the pinned dependencies and matching Playwright browsers.

```powershell
npx tsx --test tests/storage.test.ts tests/storage-history.test.ts tests/storage-local.test.ts tests/storage-recovery.test.ts tests/storage-midi.test.ts tests/storage-stretch.test.ts
$env:MX_STORAGE_HISTORY_LIMITS='1'
npx tsx --test tests/storage-history.test.ts
Remove-Item Env:MX_STORAGE_HISTORY_LIMITS
npx tsx scripts/storageBrowser.ts chromium firefox webkit
npx tsx scripts/storageBrowser.ts --search chromium firefox webkit
npx tsx scripts/storageBrowser.ts --midi chromium firefox webkit
npx tsx scripts/storageBrowser.ts --midi --wait-lease chromium
npx tsx scripts/storageBrowser.ts --stretch chromium firefox webkit
npx tsx scripts/storageBrowser.ts --stretch --fallback chromium firefox webkit
npx tsx scripts/storageBrowser.ts --quick-history chromium firefox webkit
npx tsx scripts/storageBrowser.ts --history chromium
npx tsx scripts/storageBrowser.ts --quick-edits chromium
npx tsx scripts/storageBrowser.ts --edits chromium
npx tsx scripts/storageBrowser.ts --many-assets chromium
npx tsx scripts/storageBrowser.ts --quick-scale
npx tsx scripts/storageBrowser.ts --scale
npm run build
node scripts/storageOffline.mjs chromium firefox webkit
npx playwright test tests/e2e/projects.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit
$env:MX_STORAGE_DENSE_UI='1'
npx playwright test tests/e2e/storage-dense.spec.ts --project=chrome
Remove-Item Env:MX_STORAGE_DENSE_UI
$env:MX_STORAGE_LONG_HISTORY='1'
npx playwright test tests/e2e/projects.spec.ts --project=chrome -g 'compact history'
Remove-Item Env:MX_STORAGE_LONG_HISTORY
$env:MX_STORAGE_LONG_CAPTURE='1'
npx playwright test tests/e2e/projects.spec.ts --project=chrome -g 'streamed recording'
Remove-Item Env:MX_STORAGE_LONG_CAPTURE
```

The storage browser harness builds a temporary in-memory module, creates clean browser contexts and injects failures only into generated fixtures and the test server's responses. It exercises a two-tab writer, file and chunk fallback, interrupted take, missing and corrupt media, relink, quota failure at publication, recovery, trash, cleanup, backup rollback and cancellation. Cases with a missing registry entry, an incorrect UUID and a damaged live revision confirm that cleanup preserves recovery candidates. The offline harness serves an in-memory snapshot of the production build plus a control module, then disconnects the server and browser. It tests both scopes, complete static fetches, missing-entry repair, a mismatched deployment, delayed activation, removal and an unrelated worker.

| Windows headless browser | Original storage path | Forced fallback       | Offline checks                                                                         |
| ------------------------ | --------------------- | --------------------- | -------------------------------------------------------------------------------------- |
| Chromium 161.0.8219.4    | OPFS                  | IDB without Web Locks | Passed, worklet module loaded, Chromium CDP reported no manifest installability errors |
| Firefox 162.0.1          | OPFS                  | IDB without Web Locks | Passed, worklet module loaded                                                          |
| Playwright WebKit 27.2   | IDB                   | IDB without Web Locks | Passed for shell and cached bytes, AudioContext unavailable in this Windows build      |

These results do not verify a physical Safari installation, OS-level app installation, hardware capture or long-term browser eviction. The reference inspection covered the local Spectra checkout's `src/project.ts`, related session notes in README and METHODS, and the session test summary. The useful design ideas were staged validation and immutable original slices. No Spectra code, content or external checkout dependency is included.

The production-UI suite additionally exercised missing-file preview and relink, two-tab handoff, library backup, interrupted catalog publication, cleanup and trash, disconnected reload with media, keyboard reachability, a scoped axe scan and blocked IndexedDB. Chrome and Edge also exercised capture-tab termination and a native writable stream with an isolated OPFS handle standing in for the operating system picker. Firefox exposed an unhandled rejected Web Locks callback during the blocked-storage scenario. Forwarding the rejection directly to the calling promise fixed the error, confirmed by the retained regression. The opt-in Chrome 61-second quota fault produced 3,026,944 frames at 48 kHz with zero missing stored frames and a measured 0.44874 peak beyond 62 seconds. The interrupted input was flagged in the UI and saved asset.

The local search suite recovered two generated originals in each native and forced fallback configuration. It covered non-UUID keys, foreign addresses, unknown records, malformed and trailing chunks, conflicting writers, stale generations, altered addresses, cancellation during search and publication preparation, and cancellation while waiting for a Web Lock. The production UI in Chrome, Edge, Firefox and Playwright WebKit also confirmed exact recovery without copying the original or changing history, no-match behavior, partial recovery followed by file relink and rejection of an exact byte match with inconsistent decoded dimensions.

Separate Chrome and Edge tests suspended the running recording context, rejected the attempted resume and failed final catalog publication after staging. Both retained the incomplete status, recoverable project and independent dry recording. Each restored project kept exactly one recording revision and a byte-for-byte match to its dry file after three consecutive tab closures and writer handoffs. Both initial runs retained 90,112 generated input frames. The exact count depends on interruption timing.

### Stretch retention checks

The `--stretch` harness uses channel-coded impulses and nine local snapshots with two independent stretch operations. It checks all eight compact revision links, refusal to drop a referenced root or publish a stale mapping, cleanup, current-only transfer and library restore. Ordinary and mixed layout 1 and 2 libraries store the four unique WAV files once each. On 2026-12-26 these checks passed in Chromium, Firefox and Playwright WebKit under native and fallback storage.

`tests/storage-stretch.test.ts` covers 480 combinations of native file length and sample rate from 8 to 768 kHz. Forty-eight current-only WAV transfers check the original bytes through the last sample, including one-frame files. A separate test reopens four successive duration edits and verifies that returning to the original length restores the exact native slice, warp anchors, channel mapping and reverse state.

Twenty additional current-only transfers cover omitted and explicit zero offsets, quarter-sample and half-sample phases at 44.1, 48 and 96 kHz, a fractional 44.1 kHz tail, and the one-frame minimum at 8 kHz. Both portable layouts reject a modified phase that disagrees with the native file length, even when the manifest checksum is recomputed.

### MIDI interruption checks

The `--midi` harness uses generated events in isolated browser profiles. It forces a tab close with the last note still held after three silent loop passes, then verifies the clip and reads the downloaded SMF. It also exercises concurrent writer refusal, stale-writer replacement, changed checkpoint detection, live-cell targeting, damaged and missing records, audio-packet isolation and cleanup. An injected quota fault after queuing a new event batch but before publishing its header leaves the prior checkpoint and no partial batch. The standard fallback test advances the simulated lease expiration. Add `--wait-lease` to let the 45-second lease expire naturally.

On 2026-12-26, Chromium, Firefox and Playwright WebKit passed with both native locks and IDB-only leases. Chromium also passed the natural-expiration case. A 1,027-control burst produced exactly three durable batches. Queueing the burst took at most 1 ms at browser timer precision. The first checkpoint was observed after 109–168 ms including startup and 25 ms polling. These are local test observations. They do not guarantee a crash-loss window on another machine.

### Local edit measurements

`--quick-edits` runs 36 sequential single-fader publications with 16 tracks, 768 clips, 2,048 automation points and four originals. `--edits` uses 24 tracks, 2,304 clips, 7,680 points, 16 originals and 256 saves by default. `MX_STORAGE_EDITS` can select 8–1,000 edits. The harness then performs eight head-only undos and redos, reloads into a cold worker, checks every fader value and parent, and checks both portable transfer and restored library copies. Add `--fallback` to disable OPFS and Web Locks in the fixture context. `MX_STORAGE_PORT` chooses a loopback port. The default is an automatically assigned port. The production UI test waits for a distinct, completed worker publication after each real keyboard fader change. Set `MX_STORAGE_QUICK=1` for the short version.

The optional `--legacy-reader` comparison and `--compat` rollback check use an isolated, pre-change Vite build of the storage module and its worker captured on 2026-12-26 at 12:07 UTC. This test-only artifact stays outside the app and can be absent in a clean checkout. The harness requires `artifacts/storage-reader-1207/reader.json` with SHA-256 `7633aa27fc6f82c7aa2b44030b45e7033c4590cb5f3baa5557c92e177139038f`. It serves the previous and current readers on different paths of the same test origin. All media and edits are synthetic.

```powershell
npx tsx scripts/storageBrowser.ts --compat chromium firefox webkit
npx tsx scripts/storageBrowser.ts --compat --fallback chromium firefox webkit
npx tsx scripts/storageBrowser.ts --edits --legacy-reader chromium
```

The compatibility test opens legacy records with the current reader. A failed quota publication leaves the old catalog readable. The old reader rejects opening or cleaning the staged compact generation, declines a stale write, and can inspect a retained standalone previous save. The current reader recovers the journal into a copy with a different checkpoint, rejects a damaged copy before retiring the journal and rejects altered edits or checkpoints. Pruning the visible base and cleaning detached data leaves the dependent branch intact. Once no live generation needs that checkpoint, explicit cleanup reclaims it.

The short Chromium comparison on 2026-12-26 reduced the sum of revision and generation text from 9,857,433 to 1,346,466 UTF-8 bytes. The browser’s IndexedDB usage estimate after the edits went from 1,449,984 to 364,544 bytes. This is an estimate that includes database overhead and browser compression. It does not measure physical disk sectors. Median save time was 10.6 ms with standalone records and 11.3 ms with compact records. Median head-only publication took 2.6 and 2.7 ms respectively. Cold reopen took 230 and 195 ms. The short test ran alongside other workstation activity.

Each benchmark opens a separate headless browser profile. `--many-assets` exercises the database and a full portable round trip with 1,024 different short generated PCM impulses, 1,024 branched revisions and a head change. Its legacy size calculation counts the exact JSON delimiters and digest lengths without first constructing an oversized string.

### Dense autosave comparison

On 2026-12-26 at 12:48 UTC, the Windows 10 build 19045 host ran the archived and current workers sequentially under headless Chromium 161.0.8219.4. The host had a Ryzen 9 3900X with 24 logical processors, 32 GiB RAM and the Balanced power plan. Node was 24.15.0. The browsers used fresh profiles, loopback static hosting, OPFS, ordinary IndexedDB and Web Locks, GPU acceleration disabled and no cross-origin isolation. The 48 kHz signals were generated locally. These storage runs opened no physical audio device and measured no audio quantum.

The worker harness stored the initial 824,894-byte revision, then awaited all 256 individual fader saves on 24 tracks with 2,304 clips, 7,680 automation points and 16 different originals. It then changed the head 16 times for eight undos and eight redos. Cold reopen started a new worker. After cleanup the harness checked the current and previous heads, restored a library backup as a new project and compared the complete JSON of every revision with the saved source.

| Operation                                        | Prior standalone records | Compact local records |
| ------------------------------------------------ | -----------------------: | --------------------: |
| Initial publication                              |                 108.5 ms |              106.3 ms |
| Fader save p50 / p95 / p99                       |    32.5 / 39.4 / 42.5 ms | 26.9 / 32.0 / 38.0 ms |
| Slowest fader save                               |                  45.9 ms |               53.8 ms |
| First eight / last eight saves, medians          |           28.2 / 39.0 ms |        29.4 / 27.4 ms |
| Head-only undo and redo, median                  |                  11.4 ms |                4.7 ms |
| Synchronous message copy, p95                    |                   2.6 ms |                2.6 ms |
| Cold reopen                                      |                   4.70 s |                2.99 s |
| Portable encode / verify and decode              |            1.06 / 1.13 s |         1.05 / 1.12 s |
| Library backup / restore                         |            5.64 / 4.76 s |         3.94 / 3.61 s |
| Explicit cleanup preview / removal               |            0.20 / 2.17 s |         0.07 / 1.71 s |
| Browser-reported IndexedDB bytes after the edits |               32,010,240 |             4,022,272 |
| Revision and generation text before cleanup      |        256,170,639 bytes |      14,010,175 bytes |
| Same text after explicit cleanup                 |        212,667,238 bytes |       3,669,776 bytes |

The IndexedDB estimate decreased by 87.4%. The compact run retained three standalone revisions, one full checkpoint and 254 edits, each no larger than 959 bytes. The largest save time increased during the first eight edits, which include initial checkpoint creation. Both implementations produced an 867,784-byte portable manifest for 212,034,303 bytes of expanded project JSON. These are individual runs with within-run percentiles. Workstation activity, database caching and garbage collection can change the results.

Memory has a trade-off. Chromium DevTools sampled V8 every 100 ms, separately for the page and individual workers. The maximum sampled worker JS heap across the workload decreased from 80.1 to 47.8 MB. The maximum backing storage reported by V8 increased from 34.8 to 54.7 MB. During cold reopen alone the worker’s JS heap peaked at 44.2 and 42.2 MB respectively, while backing storage peaked at 12.0 and 44.0 MB. During the edits, page JS heap was approximately 4.9 MB for either reader. These maxima can occur at different times and should not be summed. They exclude filesystem caches, browser-managed Blob data and whole-process overhead. Sampling can miss short peaks. The current implementation still materializes and hashes the complete logical JSON of one revision during verification.

The separate high-count trial committed all 1,024 synthetic originals and 1,024 branched revisions in 6.11 s. The actual generation, including its asset table, occupied 576,307 bytes with 1,023 direct media-list references. The equivalent legacy generation would require 70,664,083 bytes. Reopening the data after changing the head took 3.68 s. Portable layout 2 wrote a 921,828-byte file in 1.44 s and unpacked it in 1.55 s. The test checked each revision’s gain, branch parent, ordered source ID and original pulse through the round trip.

The production UI run in headless Chrome 150.0.7871.187 opened 192 existing branched revisions and made 48 fader changes through the keyboard. Each change waited for its own durable autosave before the next input. This test used the same track, clip and automation counts with one generated source. It verified undo, redo, reload, a full 240-revision download, a current-only download and the restored bulk copy after reopening. Initial portable import and publication took 4.56 s and reload took 3.57 s.

| UI sample                         | Count |     p50 |     p95 |     p99 | Maximum |
| --------------------------------- | ----: | ------: | ------: | ------: | ------: |
| Frame interval                    |   937 | 16.7 ms | 16.8 ms | 16.8 ms | 33.3 ms |
| Key event to next animation frame |    48 | 16.7 ms | 22.0 ms | 24.0 ms | 24.0 ms |
| Synchronous worker message copy   |    48 |  2.8 ms |  3.6 ms |  3.9 ms |  3.9 ms |
| Worker commit round trip          |    48 | 38.1 ms | 45.7 ms | 61.7 ms | 61.7 ms |

The input measurement is a display-response proxy. The worker timing starts at the message call, excluding the autosave debounce. The browser reported zero long tasks during the 48 edits. Raw local observations are in `artifacts/storage-dense-legacy.json`, `artifacts/storage-dense-compact.json`, `artifacts/storage-dense-many.json` and `artifacts/storage-dense-studio.json` in the measurement workspace.

### Initial portable layout 2 measurements

On 2026-12-26 a headless Chromium 161.0.8219.4 worker on Windows restored 192 synthetic branched snapshots with 24 tracks, 2,304 audio clips and 7,680 automation points. The active snapshot appeared before its parent. The project used 11,294,056 logical values and 159,145,894 logical bytes. Its layout 2 manifest occupied 870,315 bytes, a 182.9-fold reduction for these mostly repeated edits. Every reconstructed revision matched its original serialization. The project archive occupied 966,407 bytes. A mixed-layout backup of two sessions sharing that original occupied 967,989 bytes.

| Operation                            | Elapsed |
| ------------------------------------ | ------: |
| Save all 192 local records           |  4.68 s |
| Reopen, validate and share           |  4.40 s |
| Encode portable project              |  0.86 s |
| Validate and decode portable project |  0.86 s |
| Back up both saved projects          |  5.14 s |
| Restore both as new copies           |  4.86 s |

Worker samples every 100 ms peaked at 102.8 MB of used V8 heap and 18.5 MB of backing storage per worker across the scenario. Sampling can miss short peaks and excludes native Blob storage and other processes. This is a metadata workload using generated media. The reduction depends on edit patterns. This measurement predates the compact local records described above.

The 48-revision variant passed Chromium, Firefox and Playwright WebKit. Tests cancelled after a verified staging batch, damaged a staged revision, changed a nested checksum, altered the outer layout and injected a quota error in the final add-only transaction. None published a partial library. Explicit cleanup reclaimed the detached records and a clean retry succeeded. A production UI check imported a compact project, edited, reloaded, undid, redid, verified both download modes and rejected damage while retaining the open session in Chrome, Edge, Firefox and Playwright WebKit. A longer Chrome run used 121 revisions with more than 64 MiB of expanded data.

The resource tests reject a sub-3 MiB wire document that expands beyond 1 GiB. Additional opt-in fixtures smaller than 1 MiB check the independent allocation and logical-node limits. Other checks include reordered branches, snapshot tags, opaque state, string escaping, nested key edits, array resizing, unsupported operations, duplicate keys, cycles, media corruption and forced layout 2 on small projects.

### Initial layout 1 scale run

On 2026-12-26, the Windows Ryzen 9 3900X host with 32 GiB RAM ran headless Chromium 161.0.8219.4 with GPU disabled, OPFS enabled and cross-origin isolation off. The fixture was one hour of generated stereo PCM16 at 48 kHz with channel-coded impulses. It used 691,200,044 bytes, 24 tracks, 2,304 clips, 6,144 automation points and 13 revisions.

| Operation                                                                    | Elapsed |
| ---------------------------------------------------------------------------- | ------: |
| Hash original                                                                |  4.21 s |
| First local save                                                             |  6.83 s |
| Incremental edits, median of 12 saves                                        | 34.3 ms |
| Incremental edits, maximum                                                   | 40.3 ms |
| Reopen from OPFS and validate                                                |  4.71 s |
| Full archive, 701,454,961 bytes                                              |  4.63 s |
| Verify and unpack                                                            |  4.72 s |
| Accelerated 600-second synthetic journal with one deliberate one-second hole |  1.76 s |
| Finalize 230,400,056-byte WAV, including exact gap and endpoint checks       |  1.73 s |

A canceled archive retried successfully. Sampling Chromium V8 worker heap usage every 100 ms observed peaks of 28.4 MB of used JS heap and 102.6 MB backing storage per worker. These are sampled maxima, excluding native Blob storage, browser processes, OS caches and the audio engine. The workload measured storage and metadata transfer. It did not decode or play the hour-long source or measure a physical device. Other workstation activity and power mode were uncontrolled.

Repeating the hour test with layout 2 produced a 790,841-byte manifest and a 691,990,933-byte complete file. The test checked every restored revision against the original JSON and sampled both channels at the beginning, middle and end. Incremental saves took 33.1 ms at the median and 41.6 ms maximum. The first save took 7.97 s, reopen 5.11 s, backup 5.46 s and import 5.24 s. The accelerated take and finalization took 2.45 s and 2.20 s respectively. Cancellation returned after 72 ms. Peak sampled per-worker V8 heap and backing storage were 14.4 MB and 58.3 MB. Other browser tests were active during this repeat.

## Verified media on reopen

In src/storage/index.ts, only the successful results of load and unpack can associate a verified media digest with the exact Blob transferred to the studio. The storage worker has already checked all bytes of every available original in loadBlobs or checkedParts. A private WeakMap binds each result by object identity, and the decoder consumes it once. Neither project fields nor external filenames can create a binding. A new Blob, a slice, a newly chosen file or a second decode performs its own verification. No receipt is saved to the project, copied through the clipboard or written to disk. The media worker still decodes the contents, and the session compares ID, byte length, frame count, channels and native rate. New saves still verify and seal their own media. Browser storage is checked afresh on every reopen.

In the previous pipeline the decoder computed a second digest even immediately after a successful storage verification. In the timed two-minute and ten-minute cases this caused a repeated complete scan. The early same-size corruption pilot reached the worker for the imported copy while the previously saved document was still active. One Chromium run disturbed the local file before publication ended, generating the correct interrupted-save warning. The final test waits for the portable-open notification, completed job and saved status before deliberately changing the data. The release test also rejects a damaged portable file before any decode. Three repeats per browser passed in artifacts/receipt1944.log. Twelve ran the origin-private case and three the indexed-part fallback. tests/storage.test.ts independently checks identity binding, a clone, a slice, a forged property, one-time use, a damaged file and a new verified open. No storage schema changed.

### Recheck from the 19:49 review archive

The independent scripts in artifacts/verified-1949/studio ran under the extracted npm installation. See media2021-timeline.log in the parent directory. These tests overlapped browser verification. They use isolated temporary profiles and generated content only.

- The natural lock expiration MIDI case recovered after the writer disappeared. Native coordination and IndexedDB-only fallback both preserved all 1,027 control packets.
- Both storage backends handled 1,024 different originals. The 70,664,083-byte expanded reference table was represented by 576,307 bytes of generation metadata. Each portable copy verified 921,828 bytes including all originals.
- Chromium restored a shared history of 192 revisions, 24 tracks, 2,304 clips and 7,680 points, including cancellation and a quota failure. The fully expanded revision JSON was 159,145,894 bytes. The compact history was 870,315 bytes, giving a 966,407-byte portable project. Firefox and WebKit passed the smaller 48-revision control.
- The 256-edit autosave case verified current and previous generations, eight undos, eight redos and the recovered revisions in both backing stores. Observed p95 commit times were 45.4 and 45.6 ms. The one-hour 691,200,044-byte original retained all 13 revisions. Its portable archive contained 691,990,933 bytes. Cancellation completed in 83.5 ms. The separate 600-second capture here uses generated chunk ingestion at worker speed. Refer to the endurance runs for real-time scheduling.
- The local, pinned legacy reader was exercised separately in artifacts/verify2024-legacy-native.log and verify2024-legacy-fallback.log. Chromium, Firefox and Windows WebKit all protected new-format documents from incompatible writes and unsafe cleanup and verified subsequent recovery. The legacy executable fixture is a test-only input outside the production archive.
