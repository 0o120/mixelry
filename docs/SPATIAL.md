# Spatial audio

Open **Export → Spatial audio**, or search for **Spatial audio** with Ctrl+K. The project keeps up to 16 independently named profiles, including all sends, mutes, polarity, pan and object paths. These are offline mixes. Normal playback, recording, cue outputs and stereo export use the existing stereo graph.

## Building a speaker mix

1. Choose the layout. **Map media in order** sends the first N file channels of the selected audio track to the numbered speakers. Check the source file's channel convention first. **Route stereo master** starts with only the front pair. **Start empty** gives you a blank matrix.
2. Select a speaker on the diagram or in the level list. Choose a track, bus, return or master under **New send source**. Add a discrete send, or choose a pair and set equal-power pan from −100% to +100%. Each send has independent level, polarity, mute and destination. All sends to one speaker sum. Avoid feeding a signal both directly and through a bus or the master unless you intend to double it.
3. Choose **Full song**, **Loop** or **Selection**. **Include tails** releases sources at the boundary and continues insert and voice tails. Use **Measure channels** to check levels. **Print speaker bed** renders one interleaved WAV, including panned objects. Direct save is optional on browsers with a file picker.
4. **Prepare fold-down** creates temporary stereo PCM. Check the levels before selecting **Play fold-down**. A fold with an estimated peak above 0 dBTP cannot be auditioned until you lower **Fold dB** and prepare it again. Play, stop, close and edits use the existing transport and restore its original position. The temporary playback clip fades over at most 5 ms per edge. The **Save stereo fold-down** download button prints the full chosen interval, without these audition fades, even on a browser without AudioWorklet.

The local monitor uses the same isolated graph on both comparison legs. It omits metronome, input monitoring and cue audio. Starting an audition disconnects separate cue streams through the normal comparison guard. Preview PCM is capped at two minutes. For longer source intervals the panel prepares up to 30 seconds from the playhead, or the beginning of the interval when the playhead is outside it. Shorter bodies with very long tails may require disabling **Include tails** for preview. Playback here checks the stereo fold only. Physical multichannel devices, listener position, monitor calibration, crossover, bass management and the actual speaker wiring still require independent checks.

### Signal paths

- **Left**, **Right**, **Mid** and **Side** are compensated post-fader taps, including stereo inserts, gain, image, automation and upstream buses. Mid is (L + R) / 2 and Side is (L − R) / 2. Sidechain-only detector feeds excluded by solo cannot enter the matrix. A tap includes downstream master processing only when the master itself is selected.
- **Media 1…32** selects a discrete source plane across the track's active audio clips. It preserves clip timing, sample-rate conversion, reverse, warp, gain automation, fades, clip mutes, track mute and solo eligibility. It bypasses the track's trim, polarity, stereo inserts, pan and fader. Every active clip on that source track must contain the chosen plane. To process a pair through stereo effects, assign the pair on its track and use the corresponding post-fader sends.
- Native planes are paired into private unity strips with a muted destination. This prevents them entering the master sum. The worker uses one render graph and a compensated tap per selected strip. Delay history and earlier automation are processed before a selection where needed. No tap chain is allocated for ordinary stereo playback.
- LFE is an explicit user send. The matrix applies no automatic crossover. The stereo fold omits LFE, uses unity for the front pair, 1/√2 for center on both sides and corresponding-side surrounds, and 0.5 for corresponding-side heights. Fold trim defaults to −12 dB and affects only stereo monitoring and the stereo fold file. The five-main-channel coefficients follow [ITU-R BS.775-4, Annex 4, Table 2](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.775-4-202212-I%21%21PDF-E.pdf#page=10). The height and extra surround sends are mixelry's monitoring choices.

### File order and levels

The order below follows ascending [WAVEFORMATEXTENSIBLE speaker bits](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ksmedia/ns-ksmedia-waveformatextensible). B means back, S means side, and T means top. The first two layouts with six channels use different surround labels. These masks distinguish them.

| Profile  | Mask    | Physical PCM order                       | ADM system tested |
| -------- | ------- | ---------------------------------------- | ----------------- |
| Quad     | 0x33    | FL FR BL BR                              | —                 |
| 5.1 Back | 0x3F    | FL FR FC LFE BL BR                       | 0+5+0             |
| 5.1 Side | 0x60F   | FL FR FC LFE SL SR                       | —                 |
| 7.1      | 0x63F   | FL FR FC LFE BL BR SL SR                 | 0+7+0             |
| 5.1.4    | 0x2D03F | FL FR FC LFE BL BR TFL TFR TBL TBR       | 4+5+0             |
| 7.1.4    | 0x2D63F | FL FR FC LFE BL BR SL SR TFL TFR TBL TBR | 4+7+0             |

Meters describe the full rendered speaker mix and stereo fold before file quantization. They include sample peak, whole-interval RMS and a 4× true-peak estimate using the shared [BS.1770-5 Annex 2](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1770-5-202311-I%21%21PDF-E.pdf#page=20) interpolator. Hover a channel to see sample-peak time and count over full scale. The object readout measures the selected mono feed before panning.

Choose 44.1, 48, 88.2 or 96 kHz for WAV. Float32 retains headroom. PCM24 rejects sample overload in a physical file channel. **Dither 24-bit** applies deterministic TPDF to every integer destination including idle channels. Disable it for exact silence and identity tests. There is no automatic normalization. Separate ADM streams can remain within limits while their rendered sum exceeds full scale. Review the speaker meters before delivery.

## Motion and ADM

The four profiles with an ADM system above have an **Objects** view. Choose a source, add an object, and select its mono feed. Up to 16 simultaneous objects can each have 512 points. Place the insertion cursor, click **Add point**, then drag the angle on the dial or enter exact **Frame** and **Azimuth** values. Shift allows finer pointer movement. Arrow keys move by one degree or ten with Shift. Angles are positive to the left. Time is absolute at 48,000 project frames per second. The outer points hold and paths take the shorter azimuth arc. Add intermediate points to direct a longer turn.

The four-height profiles allow **Elevation** from 0° to 90°. Horizontal panning uses adjacent normalized speaker gains. The upper hemisphere uses the nominal triangular and quadrilateral regions, with a virtual zenith distributed to the four height speakers. All point sources use unit distance, zero spread and zero divergence. The geometry and panning basis are described in [ITU-R BS.2127-0, section 6.1](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.2127-0-201906-S%21%21PDF-E.pdf#page=24).

**Export ADM BW64** writes one programme and content, one direct-speaker bed and one isolated mono PCM track per unmuted object at 48 kHz, 24-bit. The WAV sample-rate and depth selectors control the flattened file. Object gain and polarity are in the PCM. Bed tracks appear first in the order above, followed by objects in list order. Each UID maps to the correct track and pack in the channel allocation table. The tested bed packs are AP_00010003, AP_0001000F, AP_00010005 and AP_00010017 under the [BS.2094 common definitions](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.2094-2-202502-I%21%21PDF-E.pdf#page=5).

The container follows the [BS.2088-2 BW64 convention](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.2088-2-202511-I%21%21PDF-E.pdf) with ds64, PCM fmt, chna, UTF-8 axml and data. The [EBU BW64 guide](https://adm.ebu.io/guidelines/reference/excursions/bw64_and_adm.html) explains these links. Metadata uses the [BS.2076-1 ADM](https://www.itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.2076-1-201706-S%21%21PDF-E.pdf) element set. Selection paths start at the current interpolated position. A moving first segment has an initial instantaneous position. Block endpoints share rounded absolute boundaries, with default gain interpolation as described in the [EBU jumpPosition guide](https://adm.ebu.io/guidelines/reference/adm_elements/parameters/jump_position.html). Arcs are subdivided with a nominal 4° maximum step subject to sample rounding, up to 16,384 generated blocks per file. The object holds its final position over tails. ADM durations must be under 100 hours.

This is a limited, independently checked exchange profile. Reimport as audio exposes the discrete PCM channels. Editable motion is preserved in the mixelry project. There is no ADM scene import, manufacturer certification, custom reproduction layout, lower hemisphere, binaural rendering, HOA, alternative programme or interactivity metadata.

## Reproducible checks

The app has no new package dependency. Independent validation used FFmpeg and FFprobe N-112549-g2532e832d2-20231030 and [EBU EAR 2.1.0](https://pypi.org/project/ear/2.1.0/). EAR is [BSD-3-Clause-Clear](https://github.com/ebu/ebu_adm_renderer). Validators and their packages stay outside the app and workers. The verification install used Python 3.12.0, with its target directory isolated from application and system packages. The pinned attrs library warns about Python 3.12 code-object introspection. The tested renderer commands completed normally.

```powershell
python -m pip --isolated --disable-pip-version-check --no-cache-dir install --ignore-installed --target artifacts/comp-tools/ear --only-binary :all: --no-binary ear ear==2.1.0 numpy==1.26.4 scipy==1.13.1 attrs==21.4.0 ruamel.yaml==0.17.40 ruamel.yaml.clib==0.2.12 lxml==4.9.4 six==1.17.0 multipledispatch==0.6.0 setuptools==78.1.1
$env:MX_SPATIAL_FFMPEG='1'
$env:MX_SPATIAL_EAR='1'
npx tsx --test tests/spatial*.test.ts
npx tsx tests/spatial-bench.ts
npx vite build --outDir artifacts/comp-build
$env:MX_DIST='artifacts/comp-build'
$env:MX_PORT='4791'
$env:MX_PATH='/mixelry/'
npx playwright test --project=chrome --project=msedge --project=firefox --project=webkit --output artifacts/comp-tests/spatial tests/e2e/spatial.spec.ts
```

All 27 Node checks passed with independent validators enabled. Omitting the environment flags skips the external checks. FFprobe recognized the [six channel layouts](https://ffmpeg.org/ffmpeg-utils.html#Channel-Layout) at 48 kHz in both float32 and PCM24. FFmpeg decoded every signed impulse and silence sample exactly across all 12 files. The streamed reverse test at 96 → 44.1 kHz with clip automation, fades and a two-page cache matched the resident output byte for byte. The saved stereo fold matched the preview buffers at all four rates.

EAR ran with strict parsing and overload failure enabled, on four independently rendered 48,001-frame fixtures. Each contains channel-identification impulses and two simultaneous moving synthetic signals. The height cases include a trajectory passing through the zenith. Comparisons used every output sample after mapping EAR's side-before-back order on seven-main-channel systems. The local renderer also checked every integer azimuth and elevation on both upper hemispheres, 65,702 positions in all.

| EAR target | Maximum absolute difference | RMS difference |
| ---------- | --------------------------: | -------------: |
| 0+5+0      |                    1.193e−7 |       4.792e−8 |
| 0+7+0      |                    1.194e−7 |       4.343e−8 |
| 4+5+0      |                    1.194e−7 |       5.235e−8 |
| 4+7+0      |                    1.193e−7 |       4.652e−8 |

Browser tests exercise the actual module worker, portable projects, undo, reload, narrow layout, direct-writer cancellation, simulated capacity failure and retry. The direct path waits for acknowledgement before sending another block. A regression test detaches each buffer on transfer and compares the resulting bytes and offsets against a Blob print, including odd 24-bit payload padding. Blob downloads use the normal 1,536 MiB ceiling. Direct saves use sequential writes and close only after completion.

The production subpath build passed 23 applicable checks across Chrome, Edge, Firefox and Windows WebKit. The root deployment passed all six Chrome checks. Chrome, Edge and Firefox measured the expected center-only stereo fold at −12 and −16 dB through zero-gain local returns with a stronger LFE signal excluded. WebKit here lacks a live worklet. Its five offline checks included the saved fold and ADM export. No hardware output or input was exercised.

The local Node 24.15.0 pressure run used 12 seconds of deterministic noise, 32 stereo strips, 76 sends and 16 moving objects. A counting sink measured a 12-channel float print at 8.02× real time and a 28-channel ADM print at 7.00×. Both used 37 writes. In two alternating stereo runs the p99 cost per 128 frames was 0.1214 and 0.1212 ms without a profile and 0.1248 and 0.1195 ms with the saved profile. Checksums matched. These measurements exclude physical output, storage speed, browser contention and worker startup.
