# Portable prints

**Portable prints** makes a self-contained `.mixelry` with a ready-to-play stereo mix, individual channel prints and a separate editable source revision. Use it when a collaborator may lack a device or when you need an exact listening reference. The original project stays open.

## Send a project

1. Open **Studio tools → Portable prints**, use the command palette, or choose **Portable prints** from **Save portable project** or **Processor manager**. There is also a shortcut on the [DAWproject export](DAWPROJECT.md) page.
2. Check the name, routing, master processing and devices. Expand a row to see its details. The full mix is always included. **All** prints every channel, **With devices** selects tracks with inserts or instruments, and **Mix only** keeps the stereo print and complete source setup. You can also choose individual channels.
3. Review unavailable effects and voices before rendering. An unknown active effect passes its input. An unsupported instrument voice is silent. Independently supported child voices may still sound. Existing disabled inserts, frozen material and safe-mode bypasses are identified. The sender must acknowledge active unsupported devices or safe mode. A previously frozen track can preserve the original sound if it was frozen while the device worked.
4. Choose **Render portable prints**. The current source, mutes, solos, automated settings, sidechain signals, shared returns and master processing determine the full mix. An individual channel file is a stereo post-fader tap in that same graph. It includes the selected strip’s inserts and any signal already mixed into the strip. It does not add subsequent buses or the master chain again. A detector still running during a solo can have audio in its own print.
5. Inspect the waveforms and switch **A · Mix** and **B · Print** in sync. Choose another channel to stop and load that pair. Click a waveform or use the position slider to seek. **First signal** starts up to 150 ms before activity above −120 dBFS on the selected file. **Playhead** starts at the current project cursor. **Selection** uses the highlighted project range intersected with the print. Stopping or leaving review restores the previous project position.
6. The preview applies the same monitor trim to both files, starting at −6 dB and reducing further for over-range sample peaks. Both waveforms share a separately labeled visual scale. Neither adjustment changes the files. When live Web Audio is unavailable, waveform inspection, reports and individual WAV downloads still work.
7. Check the full mix true peak, integrated loudness and duration. The archive preserves floating-point samples above unity. An over-range or effectively silent master needs a separate acknowledgement. **Report** lists track and device IDs, routes, states, timing, peaks, audio hashes, and omitted channel prints. Download a selected WAV if needed. **Download portable prints** verifies and collects the package.

**Check the contents before sharing.** The editable revision includes original recordings beyond visible trims, muted and hidden material, alternate takes, notes, collection entries, device state and metadata referenced by the current revision. Earlier branches and their unreferenced media are excluded. Deselecting a channel skips its separate WAV only. Nothing is uploaded.

## Receive and edit

Open the `.mixelry` normally. The **Ready to play** revision has the full mix active through a neutral master. Every other channel print starts muted. Some prints contain the same source at different points in the mix. Playing a bus alongside its inputs, or a channel alongside the finished master, can double the audio. Use **Portable prints** to compare the original files independently of the recipient’s current mix or added processing.

The **Editable source** revision contains the sender’s song. Its original identifiers, supported numeric state, unknown passive state, untrimmed media, instrument layers, routes, automation, playlists and frozen sources survive. The compatibility notice describes devices in the current build. The sender’s report describes the original render. A device that became unavailable after printing cannot change the committed audio.

Choose **Review editable source** for either recovery path.

- **Open source copy** saves the recipient’s working project and opens a new project ID with the source song, including the original master and freeze states. The previous mix and all subsequent recipient edits remain in **Projects**. Use **Processor manager** in the copy to upgrade supported older states or deliberately substitute a bundled processor. Replacements can change the sound and incompatible control links. The original package remains available.
- **Add muted copies** brings selected editable channels into the current project. The list shows additional route, send, detector, controller or bus dependencies. New channels have independent track and clip IDs. All are muted, visible and unsoloed. Previously frozen tracks are unfrozen in the copies. **Bypass inserts on the added copies** is on by default. It retains device data, instruments, clip processing, faders and automation, so these are editable sources with inserts off. Clear the option to retain original insert enable states. The receiving master, tempo, meter and existing tracks stay in place. Placement uses elapsed time. Tempo-dependent devices and harmony can respond differently. Mute the finished mix before unmuting copies and their destination buses. One **Undo** removes the import.

Choose **Save full history** when returning changes to the sender. This retains the original source, the committed print and later edits. **Download current revision only** intentionally discards other revisions and any media they alone reference. A selective import of printed tracks into a different project likewise does not copy this two-revision relationship.

## Rendering and compatibility

- The existing media worker captures all requested taps from a single latency-compensated renderer. Every WAV is stereo 48 kHz Float32 from project sample zero with identical duration and the calculated engine tail. The render excludes cue and reference monitoring, ignores looping and uses no output normalization, extra limiting or dithering. Live input and external hardware are outside this offline path.
- The archive uses the ordinary project format and per-asset SHA-256. Matching file contents are stored once. Each channel’s processing summary travels in its track notes. Optional versioned print facts are checked against the original revision, identities, asset dimensions, sample bounds and neutral playback graph before enabling recovery. Hashes check file integrity and do not authenticate a sender.
- Limits are 128 additional channel prints, 1.5 GiB of new uncompressed WAV data and 64 MiB for added tap delay lines. Each output reuses a 16,384-frame interleaving block. Source paging, file blobs, browser storage and the mixer use additional resources. Select fewer outputs when needed. For larger transfers use the ordinary portable save plus separate stem deliveries.
- A missing media file, invalid sample, failed stream read or stale project stops the operation. Cancellation discards the in-progress output. No user-provided module or device URI is executed. The source revision can carry unknown JSON fields as passive data.
- The tested extension path is the bundled local **Stereo tremolo** effect and **Vector phase** instrument with numeric state versions. Tests cover older version migration, unsupported future states, original-state retention and replacement. The separate [WAM 2 development evaluation](ENGINE.md#wam-2-development-evaluation) used a local test processor. The distributed app has no arbitrary WAM, VST, AU or native plug-in loader. These results make no compatibility claim for other extensions or desktop hosts.

## Verification and benchmark

Generated tests use 44.1 and 48 kHz impulses, seeded low-level noise and a gated oscillator probe. The project includes fades, automation, a hidden detector, a saved muted playlist, a shared pre/post send return, a bus with 7 ms lookahead and an oversampled processor on the master. The six-output case compensates 392 project samples. Tests compare the exact SHA-256 of each WAV against independent render calls with the same settings, page a source, reopen and re-render the archive, simulate unsupported devices, verify muted dependencies and frozen source recovery, reject malformed print facts and cancel a long job.

Chrome, Edge, Chromium and Firefox exercised live A/B and the offline archive workflow on Windows. The Playwright WebKit build exposes neither AudioContext nor AudioWorkletNode here. Its tests check the explicit offline fallback, waveform display, WAV downloads and archive recovery. The recovery journey opens the recipient’s project again after substitution in the source copy and verifies its ID and arrangement. Automated axe checks of setup, review, received prints and source-copy controls ran at 1366×768 and 390×740 in all five browsers. These checks do not establish compatibility with physical devices or a particular screen reader.

On this Windows host with Node 24.15.0, three alternating warm trials per case gave the following in-memory medians. Each case uses the same material and settings for both render paths. The independent export path measures loudness for every file. The combined path measures master loudness and sample peaks per output. The comparison includes WAV generation and SHA-256, excluding packaging and disk writes. These are short synthetic workflow measurements.

| Stereo outputs | Frames per file | Combined | Independent exports | Ratio | Matching WAV hashes |
| --- | ---: | ---: | ---: | ---: | ---: |
| 6 | 201,304 | 290.2 ms | 1,282.3 ms | 4.4× | 6 of 6 |
| 12 | 153,304 | 335.7 ms | 2,879.1 ms | 8.6× | 12 of 12 |

Run the targeted tests from the workspace. Browser tests require a current production test build.

```powershell
node --import tsx --test tests/portable-print.test.ts tests/engine-plugins.test.ts
node --import tsx tests/portable-print-bench.ts
npx --no-install playwright test tests/e2e/portable-print.spec.ts tests/e2e/portable-print-access.spec.ts
```
