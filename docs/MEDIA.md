# Audio import and delivery

## Using the studio

Drop audio on the arrangement or choose **Import to timeline**. mixelry detects signatures, hashes the original file and retains the source rate. Multichannel files keep all planes. The first stereo pair plays by default. In **Clip editor → Source details**, select a mono channel, a nonadjacent stereo pair or extract muted mono tracks. Extensible WAV reads use the declared number of valid bits, including 24-bit samples left-aligned in a 32-bit container. Newly captured sources with more than two channels use WAVEFORMATEXTENSIBLE with an unspecified mask unless speaker positions are supplied.

**Export** defaults to a full 48 kHz, 24-bit WAV. Choose **Selection** for exact start and exclusive end frames or **Loop** for the existing loop. **Include effect tails** starts on for a whole song and off for a selection or loop. A selection with active processing or instruments gets full pre-roll to establish processor histories, active notes and sidechains. A stateless audio graph can seek to the preceding output block, retaining the absolute output sample index and resampler phase. The late-selection check in `scripts/scale-ui.ts` verifies this path. The render cuts sources at the requested end and optionally lets the remaining sound decay. The metronome and input monitoring stay out of exports.

The duration estimate and print use the same graph with the selected bypass options. Each processor's tail is calculated at the destination rate. Existing post-roll or a longer picture can already contain part or all of an audio tail. A one-second 48 kHz fixture at 44.1 kHz with a 2× oversampled saturation insert printed 44,196 samples. Bypassing the insert or disabling tails produced 44,100. A 3.21 ms delay at zero feedback added 142 samples at 44.1 kHz and 154 at 48 kHz.

- **Analyze** measures the proposed signal without writing a file. The true-peak ceiling defaults to reducing the gain of the whole program if necessary. Alternatively choose **Lookahead limiter** for a stereo-linked gain envelope with 5 ms lookahead, an adjustable release and an additional residual-overshoot check. Both can leave loudness below the requested target. Reports measure float audio before encoding. Dither and lossy codecs can alter peaks.
- **32-bit float WAV** preserves headroom. Integer WAV, AIFF and FLAC use the same round-to-nearest saturating quantizer. Optional TPDF dither uses a fixed seed and is applied once before integer quantization.
- **Render mix** requests a browser download. **Save as** on compatible browsers streams to the chosen file and reports success after close. Cancellation aborts the staged replacement. Downloadable JSON reports use null for nonfinite signal levels.
- **Processing, metadata and presets** controls inserts, automation, pan, faders, sends and master processing. Custom settings are local to the browser. Presets omit file names, artist data, cover art and project media. Cover art is embedded unchanged with its image metadata.
- A **BWF time reference** records the output sample index corresponding to the selected project start. Set the project offset from midnight in 48 kHz frames under the advanced settings. **Broadcast Wave metadata** accepts a description, originator, reference, date and time. **Copy source timing and credits** is available for a selected, forward, unwarped BWF clip at its original speed when its timestamp and placement imply a nonnegative project origin. The calculation retains fractional project samples until the final output conversion. The source's unique material identifier and coding history stay with the original. **Embed markers and regions** includes range-relative WAV cue points, names and intersecting region lengths. A **CUE** bundle adds track indexes on a 75 fps grid without moving the recorded samples.

| Delivery | Printed signal |
| --- | --- |
| Full mix | Current master signal, honoring mutes and solos. Master processing can be excluded. |
| Selected tracks | Chosen sources and buses through the graph. This selection replaces current solos. Mutes apply. |
| Track stems | One post-fader file per source plus each shared return once. Group processing can change the reassembled mix. |
| Master inputs | Each strip's audible contribution to the master summing point, including explicit direct sends. Sum all files at unity and apply the master once. For closest reconstruction choose stereo float WAV. |
| Dry stems | Sources with clip timing and edits. Fader, trim, polarity, pan, automation, inserts, sends and master processing are removed. Clip gain and fades are separately switchable. |
| Split at markers | Consecutive prints starting at range start and each interior marker. Only the last can include tails. Keep gain adjustment off and use a lossless format for continuous reassembly. |

Stems share start and padded end. Taps preserve the graph driving sidechains. Stem gain adjustment and master processing are excluded. Use **Master inputs** for group processing and returns exactly once. Reapplying an individual track's nonlinear processing or summing tracks around a nonlinear group cannot reproduce that group's combined response. Selected-track exports exclude unrelated solo-safe sources. Unity and dry options also bypass their associated VCA gain and gain macro targets.

Stem and marker deliveries include a JSON report inside a store-only ZIP. WAV, AIFF and Vorbis members stream through a bounded pipe. For direct saves, encoders that revise headers use one temporary seekable member at a time under `mixelry/cache/delivery-v1`. A lock and matching file marker protect in-use data during explicit cache cleanup. Scratch files are removed after copying or cancellation. If temporary origin storage is unavailable, a small compressed member can use browser-owned Blob pages. Each download is subject to a conservative 1.5 GiB budget. Native file handles permit larger direct writes. A file handle is committed after the last acknowledged write.

Marker-split PCM WAV and AIFF at original levels share a continuous renderer and quantizer. Per-section meters and timestamps are independent. Other formats and independently leveled sections retain separate passes. The unprocessed section boundaries preserve lookahead to the end of the selected range and advance dither through earlier material. A 44.1 kHz oversampled saturation fixture reassembled sample-exactly in 32-bit float WAV, dithered 16-bit WAV and dithered 24-bit AIFF. Separately encoded 16-bit FLAC sections also matched their contiguous print. The same test previously found 147 float sample mismatches and 17,777 dithered integer mismatches in 64,409 output frames.

## Verified rate matrix

Each format passed at these rates in mono and stereo on Windows Chrome 150.0.7871.187 and Edge 159.0.4402.78. Tests had no GPU adapter and no cross-origin isolation. Optional formats appear only after a local packet encode, reopen, sample count and correlation check. Selecting a compressed delivery also checks the actual sample rate, channel count, depth and bitrate or quality as applicable. The lossless check compares every quantized sample. Retry encoder tests after a transient failure.

| Format | kHz | Implementation |
| --- | --- | --- |
| WAV / BWF | 44.1, 48, 88.2, 96 | 16/24-bit PCM or float32, automatic RF64 promotion before RIFF overflow. Reads common 8/16/24/32-bit PCM and float32/64 WAV, including ordinary extensible layouts. |
| AIFF | 44.1, 48, 88.2, 96 | 16/24-bit big-endian PCM. Also reads common uncompressed AIFC variants. |
| FLAC | 44.1, 48, 88.2, 96 | libFLAC 16/24-bit encoder. Local [RFC 9639](https://www.rfc-editor.org/rfc/rfc9639.html) decoder with header and frame CRC validation. The importer accepts trailing zero bytes after all declared samples have decoded and keeps the original file intact. |
| MP3 | 44.1, 48 | LAME CBR output at 128, 160, 192, 224, 256 or 320 kbps. CBR and VBR input, Xing/Info delay and final padding. The bundled mpg123 decoder is preferred for consistent samples across browsers. WebCodecs handles MP3 when Wasm is absent. |
| Ogg Vorbis | 44.1, 48, 88.2, 96 | libvorbis VBR output and browser-dependent input |
| Ogg Opus | 48 | WebCodecs with [final granule correction](https://www.rfc-editor.org/rfc/rfc7845.html) |
| WebM Opus | 48 | WebCodecs with final DiscardPadding and updated seek pointer |
| M4A AAC | 44.1, 48 | WebCodecs at 128, 160 or 192 kbps with packet alignment and an edit list |

WMA and DRM-protected files have no supported decoder. Convert permitted sources to PCM WAV or FLAC before importing. Legacy compressed WAVE, chained Ogg, discontinuous media and arbitrary MP4 edit lists are outside the proven set. Internal precision is Float32.

The RF64 checks cover a simulated boundary and a real sparse 4,295,232,724-byte fixture on Windows. Run `npx tsx scripts/media-rf64.ts` on a volume supporting sparse writes. It creates a temporary 96 kHz stereo 24-bit WAV, verifies reads across 4 GiB and at the end, and removes that fixture. FFprobe independently confirmed 715,872,000 frames and Broadcast Wave time reference 17,179,869,685. FFmpeg recovered both final stereo frames. A separate browser test exercised full sequential reads and writes. It used a real origin-private writable stream as the save destination. The physical OS file picker remains untested.

The 19:33 UTC Windows run used a 4,295,099,112-byte 48 kHz Float32 stereo RF64 source. Chrome imported it at /mixelry/, split it at frame 536,870,851 just beyond the 32-bit byte boundary and wrote a 4,295,102,664-byte, three-revision portable project. A second temporary Chrome profile imported that download on a separate origin at /. After closing the first profile, reloading and undoing the split, all three independently decoded 20,573-frame selections matched the expected Float32 samples byte for byte. The body of the generated source is sparse except for its coded tail. The browser serialized every original byte to storage and to the project. Use `npm run bench:transfer -- --browser=chrome --rf64` to repeat the test. It checks disk headroom before creation. The exact header length varies with the title. The benchmark also removes the original source before its final reopen.

## Architecture and measurement

`src/media/index.ts` limits concurrency to two jobs. Cancellation terminates the job's worker. Input buffers in live use remain attached. Captured originals use interleaved Float32 WAV at the supplied render rate. Content IDs come from `src/storage/hash.ts`. Native PCM and FLAC over 64 MiB decoded use original Blob-backed pages. WAV and AIFF seeks use byte offsets. FLAC seeks use a sparse index of frame numbers and byte offsets. A 16 MiB preview budget initially stores min/max pairs per 256 native samples. Exact zoom requests source windows. A worker print copies only source data referenced by the current arrangement. Resident sources can still be duplicated between execution contexts.

Other compressed formats use 1 MiB interleaved float pages above 64 MiB decoded. With OPFS and Web Locks, `mixelry/cache/decoded-v1` stores disposable pages keyed by original hash. A versioned footer records layout, decoder and PCM checksum. Reuse verifies the source and PCM independently. The cache budget is the smaller of 4 GiB and a third of the reported quota, subject to available headroom for originals. Open tabs hold shared leases on active spools. **Clear idle cache** requires an exclusive lock on each candidate and ignores unrecognized entries. Corrupt cache contents never replace the original. Blocked storage or quota pressure uses temporary Blob pages up to 1.5 GiB per source. The browser decides how to back those Blobs. Simultaneous large imports can hit a lower browser-wide limit. Close unused projects or use native WAV or FLAC if that happens. Portable projects need only the original file.

`src/media/render.ts` drives the shared engine at the desired output rate in blocks of up to 16,384 frames. It announces cuts before latency pre-roll, renders in sequence and rounds each absolute output boundary only once. Each block reserves all required native pages, including latency and filter margins. The block shrinks to fit under pressure. Up to four streamed source pages are read concurrently. Missing frames fail the print. Gain changes requiring measurement use a fresh deterministic second pass. The byte writer supports 1 MiB Blob pages or acknowledged range writes to disk.

The shared meter follows [ITU-R BS.1770-5](https://www.itu.int/rec/R-REC-BS.1770-5-202311-I/en) for mono and stereo. It uses K weighting, 400 ms windows at 100 ms gating hops, −70 LUFS absolute gating and −10 LU relative gating. Momentary and short-term maxima update every 10 ms at standard rates. The 4× true-peak interpolator uses the Annex 2 example and flushes its history at file end. Loudness range uses three-second windows, 100 ms hops, a −20 LU relative gate and 10th/95th percentiles. File LRA includes 1.5 seconds of analysis-only trailing silence. Energy buckets have 0.01 LU resolution. Loudness targeting requires at least 400 ms above the gate. The broadcast preset uses [EBU R 128](https://tech.ebu.ch/publications/r128). These engineering measurements have no broadcast certification.

For uninterrupted observations pass actual PCM blocks into `new ProgramMeter(rate, channels)` using `add(left, right, count)`. The read-only `snapshot()` reports unpadded live results. Use `reset()` for a new observation and `finish()` for final file results. A missed input block invalidates an uninterrupted observation. A display analyser sampled intermittently cannot replace a continuous PCM tap.

To add a codec, extend ExportOptions, the MIME map, validated rate choices and display labels. Implement add, finish and cancel in a lazy encoder, then add the import path, metadata checks, corruption cases and independent packet tests.

### Keeping undo history playable

Repeated stretch edits can leave many individual WAV files just below the 64 MiB streaming threshold. The residency planner in `src/media/residency.ts` targets 192 MiB of decoded editor buffers across the project, including waveform previews. It counts each backing buffer once. When the budget is exceeded, it first switches older history to reading pages from the original files. It gives priority to current takes, their original stretch sources, references and live clips.

The worker prepares uncompressed WAV and AIFF sources between 256 KiB and 64 MiB of decoded samples, including both endpoints. Each channel gets a minimum and maximum for every 256 native samples, including the final partial interval. This costs approximately 0.78% of the decoded audio size. Switching to pages needs no sample copy or file read. Precise edits, detailed waveform views and playback use original samples. Source IDs, channel order, sample rates, valid bit widths, metadata and clip positions stay unchanged. These runtime descriptors never enter the project manifest. A replacement storage snapshot supplies the current verified Blob.

Tiny samples, temporary catalog scans, video, compressed media and existing streams stay on their current paths. Samplers, layered instruments and impulse responses can require resident PCM even when frozen, bypassed or referenced only by another revision. The planner reports any amount above target that it cannot free safely. The target covers retained decoded planes. Browser Blob storage, worker copies, active playback pages, current edits and temporary allocations can use additional memory.

## Evidence and reproduction

```powershell
node --import tsx --test tests/media*.test.ts
node --import tsx tests/media-residency-browser.ts
node --import tsx tests/media-residency-browser.ts --edge
npx tsx scripts/media-meter.ts
npx tsx scripts/media-browser.ts chrome msedge --extended --file
npx tsx scripts/media-browser.ts chrome msedge --matrix --subpath
npx tsx scripts/media-browser.ts chrome msedge --codec-settings --subpath
npx tsx scripts/media-cache-browser.ts chrome msedge firefox webkit
npx tsx scripts/media-browser.ts chromium firefox webkit
npm run build
npx playwright test tests/e2e/delivery.spec.ts
npx tsx scripts/media-bench.ts 3600
$env:MX_STREAM_SECONDS = '3600'
npx tsx scripts/media-cache-browser.ts chrome
Remove-Item Env:MX_STREAM_SECONDS
```

The residency probe generates six independent 48 kHz stereo Float32 recordings. Each contains 8,388,571 frames, 37 frames below the individual limit. It keeps the first and newest takes resident. In both browsers the other four switched to pages, reducing 402,651,408 bytes of decoded samples to 137,362,864 bytes including all previews. Reading the first, an interior and the last page of each older take preserved the test impulses. A separate export of the final 257 frames of a historical take reported zero missing frames. Neither run had cross-origin isolation or shared memory. Run the checks sequentially or select another loopback port with `MX_RESIDENCY_PORT`.

| Browser | Mean worker recording | Median preview pass | Longest planner update | Median page read | Full take restoration | Sampled peak / retained |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome 150 | 724.6 ms | 29.3 ms | 0.2 ms | 0.8 ms | 114.9 ms | 578.5 / 131.0 MiB |
| Edge 159 | 712.8 ms | 25.6 ms | 0.4 ms | 0.4 ms | 114.3 ms | 450.0 / 131.0 MiB |

The recording times include encoding, hashing, preview generation and worker messages. Five additional passes on the same resident signal measured the min/max algorithm separately. Chromium's `Runtime.getHeapUsage` sampled renderer backing storage every 100 ms, including temporary test buffers. The retained reading followed an explicit collection. The counts exclude worker heaps, Blob storage and native playback caches. These are headless measurements of the media path with synthetic inputs. The separate 25-edit unit test restores each earlier take in reverse order and compares every sample.

Independent checks require FFmpeg and ffprobe on PATH. Production never calls them. The separate worker harness uses an in-memory static Vite build on loopback. The `--file` option checks direct browser-private writes, cancellation and preservation of the previous file.

- The Chrome and Edge rate matrix produced 76 independently decoded downloads per browser, 152 total at `/mixelry/`. Output frame counts, rates, channel layouts and correlations above 0.99 passed. Representative settings also ran at `/`.
- The additional settings suite passed 34 cases per Chrome and Edge, including all displayed bitrates, every integer Vorbis quality from −1 to 10 and embedded PNG/track/album metadata on MP3, FLAC and M4A. A short Vorbis file can have only one audio page. Giving its overlap priming packet a separate granule-zero page resolved 128- or 256-sample trimming differences in independent decoders.
- The meter harness passed 130 comparisons using generated 48 kHz stereo [EBU Tech 3341](https://tech.ebu.ch/docs/tech/tech3341.pdf) cases 1–5 and 9–23 and [EBU Tech 3342](https://tech.ebu.ch/docs/tech/tech3342.pdf) cases 1–4. Worst loudness error was 0.03956 LU. Range values were 10, 5, 20 and 15 LU. True-peak deviations lay between −0.3133 and +0.0441 dB, within −0.4/+0.2 dB tolerance. Case 19 registered +3.029 dBTP with a sample peak of −0.026 dBFS. Separate FFmpeg ebur128 comparisons of generated sweeps at 44.1, 48, 88.2 and 96 kHz met 0.1 LU and 0.2 dB error limits. Multichannel case 6 and program recordings 7–8 were not used. The synthesized transients use an independent 257-tap low-pass at four times the sample rate.
- WAV, AIFF, FLAC and MP3 worker round trips passed both deployment paths in Playwright Chromium 161.0.8219.4, Firefox 162 and Windows WebKit 27.2. WebKit used the mpg123 fallback. This does not verify physical Safari or Apple Silicon.
- The five original UI delivery journeys passed on all five browsers at `/mixelry/`. They verify a 61,235-frame BWF selection starting at frame 9,999, matching FLAC samples, gapless MP3, post-fader stems recombining within 2×10⁻⁷ with a shared return, dry stems, marker splits, CUE, presets, cancellation, retry, −23 LUFS analysis and embedded cover art. Additional Chrome journeys verified opt-in credits with an odd 96 kHz BWF timestamp and a picker adapter backed by an isolated origin file. A stalled single-file write, mid-archive cancellation and a simulated destination failure all retained the previous bytes. Retry printed WAV and FLAC ZIPs with a single outstanding write and no lingering temporary members. Physical save dialogs and platform disk faults remain outside this fixture.
- The independent stem regression includes a 44.1 kHz master-input reconstruction with a nonlinear group, VCA, automated delay and shared return. Maximum residual was below 3×10⁻⁸. Separate fixtures prove a soloed sidechain detector stays out of the master contribution and an explicit direct master send is included once. Under a two-page cache, an 8× four-channel streamed source with a selected pair, oversampling and feedback delay reproduced the resident PCM byte for byte.
- Node v24.15.0, Windows 10.0.19045, Ryzen 9 3900X, 32 GiB. An hour of 48 kHz stereo 16-bit WAV in a synthetic composite Blob produced 172,800,000 frames into a 1,382,400,056-byte float-WAV verification sink. All 7,200 channel-coded impulses landed at the expected samples. Decode, hash and peaks took 7.904 s, rendering 34.647 s or 103.9× program speed. A 1 MiB PCM cache recorded 10,539 evictions and zero missing frames. Preview storage was 10.8 MB. Peak sampled process RSS was 174,333,952 bytes. This offline JavaScript run excluded physical writes and real-time playback. Power mode was unknown.
- Chrome 150 also decoded a one-hour generated stereo MP3 to 172,800,000 frames. Cold OPFS decode took 24.025 s and a verified offline cache reopen took 12.285 s. Offline reuse, corrupt-cache recovery, unavailable OPFS and low-quota fallback returned identical decoded PCM and final-second WAV hashes. The selection used a complete pre-roll and a 1 MiB renderer page budget, took 9.367–10.632 s and recorded 10,539 evictions with zero missing frames. Cache storage itself scales with duration. The 1,382,400,000-byte decoded source is separate from the renderer budget. Holding multiple hour-sized temporary Blobs simultaneously exceeded the test profile's storage in an earlier run. The repeatable benchmark closes each inactive tab before starting a fresh fallback. Simultaneous hour-size Blob delivery remains a limitation.

## Picture editing and movie delivery

Import a local MP4, WebM, PNG, JPEG or WebP file, or choose **Video** and add a title. Supported soundtracks use ordinary audio clips, whose move, split, rate, warp and reverse state also drive the linked picture. Silent pictures and titles have their own arrangement items. A positive picture delay moves only the visual to a later project position. **Detach** makes a normally timed picture independent of the sound. **Remove** in the picture inspector leaves linked audio intact.

Use **Previous frame** and **Next frame** to step on the chosen project grid. Drag a picture's time bar to move it. Alt allows sample positioning, Escape cancels the drag and Shift with a horizontal arrow nudges one picture frame. A horizontal arrow alone steps the playhead. The preview displays non-drop timecode and follows the audio transport. The frame rate estimate examines the first 121 packet timestamps. Decoding uses actual presentation timestamps throughout, including variable-rate sources. Change layer, fit, transition and fade durations in the inspector. Add a key at the initial time, then move the playhead and edit opacity, zoom, position, brightness or saturation to add a second key. Adjacent values interpolate linearly. Overlap pictures on different layers and fade the upper layer for a dissolve, wipe or slide.

**Export video** tests the selected dimensions, frame rate, bitrate and audio requirement with local encode/decode and color-change checks. Available outputs include MP4 with H.264/AAC and WebM with VP9/Opus, 640×360 to 1920×1080. The worker composites into an OffscreenCanvas at the selected constant frame rate. It renders the stereo master at 48 kHz through the same engine as audio-only delivery. Sessions without audio tracks export picture only and can pass video checks independently of AAC or Opus. **Save video as** streams positioned chunks directly when a native picker is available. **Audio only** transfers the matching exact range to Broadcast Wave export.

Linked sound and picture retain independent end times. A split or trim within a transition retains its phase and the visual interpolation at both cuts. To split a visual overhang beyond its linked sound, detach the picture first. Output picture samples use rounded presentation positions inside the requested half-open interval. This avoids an extra sliver frame at fractional-rate endpoints.

The preview and output are 16:9. Rendering requires browser support for the source and destination codecs. A browser with HTML video decoding alone can sometimes preview a source but cannot encode it through this path. Audio and visual sources remain original Blobs in the portable file. Title rendering uses system sans-serif fonts, so metrics can vary across platforms. The visual editor does not provide drop-frame timecode, external subtitle import, color management, complex transition plug-ins or a native video-only file picker. Movie downloads use the browser Blob budget. HDR, protected media, multi-stream camera workflows, Safari and physical GPU behavior are unverified.

```powershell
npx playwright test tests/e2e/video.spec.ts
$env:MX_VIDEO_AUDIT = '1'
npx playwright test --project=chrome tests/e2e/video.spec.ts --grep 'native file output'
Remove-Item Env:MX_VIDEO_AUDIT
$env:MX_LONG_VIDEO = '1'
npx playwright test --project=chrome tests/e2e/video.spec.ts --grep 'sustained video'
Remove-Item Env:MX_LONG_VIDEO
```

The first six static UI journeys passed 27 checks. Chromium, Chrome, Edge and Firefox each passed linked import, frame stepping, trim, split, detach, reload, silent pictures and titles, muxing and aligned WAV fallback. A variable-rate source moved through full portable history to a fresh origin, sought to known color changes and exported without an artificial soundtrack. Windows Playwright WebKit passed still/title and WAV fallback checks. All five targets passed picture-strip movement, cancellation and keyboard nudges. Three AVC and linked-AAC cases were excluded on Windows WebKit because the required codec APIs are unavailable. Browser test engines do not substitute for physical hardware results.

Additional Chrome, Firefox and Windows WebKit checks verified dissolve phase and wipe/slide coverage across cuts and reloads. An isolated Chrome picker fixture saved a 30000/1001 fps MP4 with a shorter, delayed soundtrack. FFmpeg recovered all 75 expected color-coded frames and 120,120 audio samples. The audio start remained at sample 13,344 and the independent signal comparison gave 0.999998 correlation after this offset. Picture continued past the end of the sound and kept its length when detached.

A generated source at 30000/1001 fps has a 96.125 s soundtrack (4,614,000 samples at 48 kHz) and 2,881 complete picture frames. FFprobe reports 2,883,881 ticks at 1/30000 for the picture. That rounds to 4,614,210 project samples. The former long test expected the shorter soundtrack to determine the whole output. It failed in Chrome and Edge once the editor retained the picture’s independent endpoint. The revised test checks both source durations, every color-coded output frame and the aligned lossless soundtrack, including exactly 210 silent frames at the end.

The December 26, 2026 retest passed for Chrome and Edge on both URL paths. The 640×360 MP4 and WebM deliveries decoded to 2,881 frames and 4,614,210 samples. Zero-lag correlation exceeded 0.99998 at the start, middle and end. Lossy peak magnitudes over the final 96 samples were below 0.004 for AAC and 0.0008 for Opus. This flat-color signal check includes cancellation and retry. Actual video throughput depends on the footage and available codec acceleration.

## Bundled code and release checks

No codec is fetched at runtime. Keep notices and matching source and rebuild material available alongside any distribution. Browser-observed Wasm bytes matched the packaged modules. The later native verification below distinguishes exact binary reproduction from matching decoded audio.

| Dependency | License and source |
| --- | --- |
| [Mediabunny 1.66.8](https://github.com/Vanilagy/mediabunny/tree/v1.66.8) and its [MP3](https://mediabunny.dev/guide/extensions/mp3-encoder) and [FLAC](https://mediabunny.dev/guide/extensions/flac-encoder) extensions | MPL 2.0. Retain each LICENSE and identify corresponding source. Packaged READMEs give Emscripten 4.0.21 rebuild commands and upstream Wasm hashes. |
| [libFLAC](https://github.com/xiph/flac/tree/3f1ecff843dd1b8c07fbb5f59425a4ec71fe4f6c) | Xiph BSD-style. Include `@mediabunny/flac-encoder/licenses/libflac/COPYING.Xiph`. |
| [LAME](https://lame.sourceforge.io/) [3.100 source](https://sourceforge.net/projects/lame/files/lame/3.100/lame-3.100.tar.gz) | Encoding only. LGPL v2 or later. Keep `@mediabunny/mp3-encoder/licenses/lame/COPYING` and `LICENSE`. The extension disables LAME decoding and includes bridge source. |
| [mpg123-decoder 1.0.3](https://github.com/eshaz/wasm-audio-decoders/tree/8f2428c1cd96b54dab74836c8471ff75fe35cbee) and [common 9.0.7](https://github.com/eshaz/wasm-audio-decoders/tree/e4f7eef8cda48719a884023582d8efc5b8d76f6c) | MIT wrappers by Ethan Halsall. Retain `simple-yenc/LICENSE` and `@eshaz/web-worker/LICENSE` for the MIT and Apache-2.0 helpers. |
| [mpg123](https://github.com/madebr/mpg123/tree/08247b317163175e62035893af3ff9e71a5dfefd) | Copyright (c) 1995-2020 by Michael Hipp and others. LGPL v2.1. `src/media/mpg123-COPYING.txt` contains the unmodified upstream COPYING for the pinned wrapper's submodule. The upstream wrapper Makefile carries the Wasm recipe. |
| [puff 2.3](https://github.com/eshaz/wasm-audio-decoders/blob/e4f7eef8cda48719a884023582d8efc5b8d76f6c/src/common/src/puff/puff.h) | Mark Adler's zlib-style license. The 2,665-byte Wasm helper expands mpg123's packaged binary. Retain the original header and credit. |
| [@audio/encode-ogg 1.3.2](https://github.com/audiojs/encode/tree/ec691796d760d1f5481d0a7499ff42b75c3e7fc0/packages/encode-ogg) | Keep LICENSE, LICENSE.libogg, LICENSE.libvorbis, LICENSE.swc-helpers and LICENSE.wasm-media-encoders. MIT, BSD-3-Clause and Apache 2.0. Includes wasm-media-encoders 0.7.0. |
| [zip.js](https://github.com/gildas-lormeau/zip.js/) | BSD-3-Clause. Store-only ZIP delivery. |

To replace a library, rebuild its matching glue package, replace the dependency in a local build and rerun signal, timing and static-path tests. Source availability, notices and replacement or relinking provisions require review before release. See the [LAME licensing page](https://lame.sourceforge.io/license.txt) and [MPL FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/).

### Codec source supplement and replacement check

The optional developer helper collects a dependency source supplement into ignored artifacts. The first retrieval accesses fixed public code repositories. It excludes external audio, test recordings and project data. The studio never performs these requests. After retrieval the index, source and wrapper checks can run offline. Run from a **matching** application checkout with its locked dependencies.

```powershell
npm ci
npm run build
node scripts/media-provenance.ts
node scripts/media-codec-kit.ts --fetch
node scripts/media-codec-kit.ts --archive
node scripts/media-relink.ts --studio
npx tsx scripts/media-browser.ts chrome msedge --relinked --wasm-audit --extended
```

The archive is `artifacts/media-codec-kit.zip`. Extract it into `artifacts` to restore `media-codec-kit`. Keep the full matching application source, lockfile, build utilities, third-party notices and any modifications alongside the supplement. The helper packages selected native library sources, configure inputs, headers, source wrappers and their supplied Wasm glue. The supplement alone is insufficient to rebuild the whole studio. It does not change rights to mixelry or its dependencies and is not a deployment or release sign-off.

The offline verifier checks 521 files against local SHA-256 values and, where available, pinned Git object IDs. It verifies references to C inputs, automake includes and configure templates. Source snapshot identifiers and per-file locations are stored in `source-index.json`. Three Mediabunny packages share [commit 4a470008](https://github.com/Vanilagy/mediabunny/tree/4a470008c6ec73c0ae614d7446e84374f78770ac). All 68 core source files and all 9 MP3 and FLAC wrapper source files from the installed packages matched that snapshot. The header omitted from the npm MP3 wrapper matched the [upstream 3.100 source snapshot](https://salsa.debian.org/multimedia-team/lame/-/tree/3520ba77d8f1f0d8cbe258b63ee15f153fc4ad7f) byte for byte. The installed mpg123 and common JS sources matched their listed revisions.

The developer-only relinker builds browser worker modules from the source wrappers. It resolves the three local replacement modules into a separate Vite build and checks the actual module paths in the worker graph. `--studio` writes a fresh subdirectory of `artifacts/media-relinked` and regenerates the offline inventory. It leaves normal `dist` and package installations unchanged. To check that build, set `$env:MX_DIST` to the printed relative directory and run `npx playwright test --project=chrome tests/e2e/delivery.spec.ts`, then remove the variable. Seven Chrome delivery journeys passed against the later isolated build.

To substitute edited native code, make a working copy of the kit and set `$env:MX_CODEC_KIT` to that copy. Use only trusted build sources. Never execute files supplied by a user project. Follow the matching package README recipes in the kit. For LAME, use Emscripten 4.0.21 and the encoder-only flags, keep its decoder disabled, build the libmp3lame target, then link the supplied bridge to produce `mediabunny/packages/mp3-encoder/build/lame.js`. For mpg123, the upstream wrapper uses Autotools and Emscripten. Prepare the wrapper's dependencies and its `tmp` and `demo` directories, run the `mpg123-configure` and `mpg123-decoder` Makefile targets in the wrapper directory, and retain `src/mpg123-decoder/src/EmscriptenWasm.js`. Rebuild with `node scripts/media-relink.ts --studio` and rerun the `--relinked` signal tests. A deliberately modified native library will change the baseline binary hashes. Inspect and document those changes before comparing against a new baseline.

The stock and relinked browser worker harnesses observed the same five Wasm digests. The `--wasm-audit` instrumentation exists only in the test server and observes the byte sequences entering the actual browser compiler, including nested encoder workers. LAME (226,754 bytes) and libFLAC (165,986 bytes) match their upstream README hashes. Vorbis (450,589 bytes) exactly matches wasm-media-encoders 0.7.0. Its [build repository](https://github.com/arseneyr/wasm-media-encoders/tree/4a45333baadbab312d1cc0911151dfad23157c51/src/wasm/vorbis) pins libogg and libvorbis, and the license texts match those trees. The upstream build environment for the distributed Vorbis and mpg123 modules has not been independently established. Chromium and Edge tested the relinked wrappers and original native code at both deployment paths. A separate native build used a verified local subset of Emscripten as described below.

Before any public distribution, review the source-access and replacement routes in [LGPL 2.0 sections 4–6](https://spdx.org/licenses/LGPL-2.0-only.html) and [LGPL 2.1 sections 4–6](https://spdx.org/licenses/LGPL-2.1-only.html) for the specific release. Keep equivalent access to the exact sources and required relinking inputs next to the delivered executable. Keep the library notices visible and avoid terms preventing personal modifications or debugging those changes. A link to a package homepage alone does not verify complete corresponding source. This is an engineering checklist, not legal advice.

## Native rebuild and playback verification

On 2026-12-26, a separate Windows build used the selected Emscripten 4.0.21 inputs and 511 source records. Repeating the work in a fresh folder reproduced all five local module digests. The LAME 3.100 and libFLAC native modules were byte-identical to the shipped modules. The two generated wrappers matched after normalizing two Windows line endings each.

| Component | Rebuilt Wasm bytes | Match with shipped bytes | SHA-256 of the rebuilt binary |
|---|---:|---|---|
| LAME | 226,754 | Yes | 8cdb32adfc0fbf02bf530e1510c26d8f461d00ab763b76aa04e9df8db8563f6f |
| libFLAC | 165,986 | Yes | 0f1275da2fa046d33d4e3cabeea7054b418c4f7faa699404e8a3658158f87357 |
| mpg123 | 99,393 | No | c01aa7d9931c78ce3d77a420893835b4cca84075aab7d096128d7a033407be62 |
| Puff | 2,764 | No | f0481b584c0c78f3f82694695a3e158d16709234a15314c277f69761d6b4a1eb |
| Ogg Vorbis | 448,448 | No | 1849197b8349186b470ab000517e7de404a5030131576550a8b71cb2d38d1702 |

The experimental MPEG decoder, Puff and Vorbis builds used adjusted configuration or bindings. Their equivalence applies to these tests only. Vorbis needed a 5 MiB stack for the bridge, and an initial 64 KiB configuration failed on nonzero input. The native LAME build emitted upstream warnings including negative shifts. Stock binaries remain in the distributed app. These trials do not establish the vendor's entire original build environment.

Chrome and Edge produced 52 studio renders in 26 paired stock and rebuilt comparisons. FFmpeg decoded byte-identical Float32 PCM for each pair. The six Vorbis pairs differed only in Ogg stream serial numbers and dependent checksums. The other 20 pairs had byte-identical encoded files. Local instrumentation verified the worker's compiled modules, including the nested encoders. No compiler, modified encoder, media fixtures or test probe is included in the static studio.

The separate developer companion `mixelry-native-audit.zip` contains 28 text files, including first-party reproduction scripts, pinned input manifests, upstream license links and normalized evidence. Its SHA-256 is `977c4c30f4c70663d72e248a72ea3b0570db9ab87a5b6913db5f79cd9a9c9d41`. Run `python -B check.py` inside its extracted directory. Consult its README before any rebuild. Compiler input verification covered the selected SDK members, checked publisher generation, matching ranges and source trees. Unrelated SDK test media was excluded. No whole-SDK ZIP checksum is claimed. The separate review bundle contains the matching application source, codec kit and terms for the shipped modules. This verification does not confer distribution clearance.
