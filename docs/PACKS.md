# Local instrument packs

**Library → Instruments → Instrument packs** opens the pack panel. A file drop also works. All parsing and sample extraction run in a local worker. No source path is opened automatically. No commercial banks or third-party instrument samples are included.

1. For a SoundFont, choose one uncompressed SF2 file. Search by preset name or bank/program, choose **Map preset**, then review its source credit, sample count and conversion warnings. Other presets in the same bank can be mapped until you clear the pending import or close the tab.
2. For SFZ, choose one UTF-8 definition and all referenced files together. The **SFZ folder** picker is useful when sample paths include directories. If a normal file chooser flattened the paths, a unique selected basename is accepted. Ambiguous names fail.
3. For a mixelry sampler, open one `.mxpack` file. Review the staged contents before choosing **Add instrument to project**. This inserts a new instrument track and an empty MIDI part at the current position as one undoable edit.
4. Add a note in the piano roll. Note-on velocity chooses the applicable layers. The same built-in sampler renders the live and offline signal. The project retains the mapped sources independently of the original folder or SoundFont.

The [Drum kits](LIBRARY.md#drum-kits) tab can also export a complete original percussion bank directly. Each kit opens in the drum grid with 16 single-key assignments. Velocity ranges, one-shot playback, hat choke groups and source credits travel in the pack. Importing a kit creates an empty MIDI part.

To export, reopen **Instrument packs** and select a sampler track. If a bank is pending, use **Export current sampler**. Add the pack name, author and the actual terms governing the samples. **Export instrument pack** collects the sampler and its referenced audio. A common rights note is filled automatically. Review separate source credits if the samples have different terms. Track effects, routing, MIDI and version history stay in the project. A pack file does not grant rights to redistribute any sound. Keep the original bank or definition separately if you need to remap another preset.

## Supported mapping

The [SoundFont 2 technical specification](https://www.polyphone.io/doc/files/sf_specifications_v2.04.pdf) informed the RIFF reader in `src/media/packs/sf2.ts`. Mapping reads the selected program's preset and instrument bags, applies local and global generators, intersects note and velocity ranges and honors native sample rates. Offsets, tuning, original pitch correction, root overrides, gain, stereo balance, exclusive class, scale tuning, basic amplitude envelopes and loop points are mapped. An optional sm24 low-byte plane is combined with the main sample words. Selected sample spans become lossless WAV assets. The source bank digest is recorded for provenance.

This is an import subset. SoundFont modulators and unhandled generator IDs are reported. Modulation filters, the full envelope model, vendor-specific behavior, linked-sample synthesis rules, ROM-only banks and compressed SF3 banks are outside the verified set. Samples with distinct overlapping key and velocity regions are assigned to simultaneous layers. Stereo pairs use the selected zones' pan values. A sustain loop repeats during the release fade.

The [SFZ opcode reference](https://sfzformat.com/opcodes/) defines the source semantics. The importer recognizes control, global, master, group and region headers, with these core fields.

| Group | Imported fields |
| --- | --- |
| Files | sample, default_path, offset, end |
| Pitch | key, lokey, hikey, pitch_keycenter, pitch_keytrack, tune, transpose |
| Dynamics | lovel, hivel, volume, pan, ampeg_attack, ampeg_decay, ampeg_sustain, ampeg_release |
| Playback | loop_mode, loop_start, loop_end, seq_length, seq_position, matching group/off_by choke groups |

C4 is MIDI 60. [SFZ end](https://sfzformat.com/opcodes/end/) and [loop_end](https://sfzformat.com/opcodes/loop_end/) are inclusive. They are converted to exclusive native frame endpoints in mixelry. Sequences must contain each position with matching note/velocity ranges and envelopes. SFZ `loop_mode=one_shot` regions retain their full nonlooped samples after normal key release. Gated regions retain their own envelopes. Sustain loops continue through release. Release-only regions are skipped. Unsupported conditional triggers fail instead of playing unconditionally. Other unsupported opcodes are reported. No includes, scripts, macros, URLs, device paths or parent path traversal are executed.

## File format and bounds

Version 1 uses a store-only ZIP with no archive comment. `manifest.json` contains compact UTF-8 JSON with a type of `mixelry.instrument`, version, credit, instrument and samples. Credit includes name, author, license, origin and an optional original source SHA-256. Each sample lists a 64-character lowercase SHA-256 ID, name and byte length. A matching `samples/<ID>` entry carries its original encoded bytes. The instrument contains numeric sampler parameters, optional sample ID, zones and any nested sampler layers. No executable plug-in, routing or external file dependency is loaded. Sample bytes are verified against both entry CRC and content ID before a track is added.

The import budget is 512 assets, 64 MiB decoded per asset, 192 MiB combined sample storage, 4,096 regions, 32 sampler layers and eight nested layer levels. SF2 and SFZ accept mono or stereo samples. A mixelry instrument pack also preserves source channel selections from multichannel files of up to 32 channels. Each explicit left and right channel must exist and a stereo pair must use distinct channels. SFZ definitions are limited to 4 MiB. Mapping an SF2 program reads only the selected spans for sample extraction, with a separate streaming hash of the bank. Invalid metadata, unsupported compression, duplicate paths, checksum mismatches, missing sources and out-of-range regions fail in staging. The currently open project is preserved.

## Reproduction

```powershell
node --import tsx --test tests/media-packs.test.ts
npm run build
npx playwright test tests/e2e/packs.spec.ts
```

The test fixtures in `scripts/media-pack-fixtures.ts` synthesize channel-coded calibration tones, 16- and 24-bit banks and an SFZ text fixture. No private or external samples are used. Nine unit checks cover generator mapping, velocity and stereo routing, four-channel source selection, loop continuation, gated and one-shot regions, sample accuracy, round robin, malformed tables and unsafe archives. Both UI journeys passed in Chromium, Chrome, Edge, Firefox and Windows Playwright WebKit. The first exports a WAV, moves a credited sampler via an actual .mxpack download to a fresh origin, draws the same note and compares independently decoded float samples bit for bit. Additional checks cover a damaged pack, omitted and unsafe SFZ paths, undo/redo and rendering the recovered mapping. External commercial soundbanks and broad cross-sampler playback parity remain unverified.
