# AAF audio import

Use **Project → Import AAF audio**, search for **Import AAF** in the command palette, or open one `.aaf` alongside its WAV or AIFF originals. mixelry reads the edit locally. The original AAF stays unchanged.

## Check the cut

1. Review the track names, number of regions, timecode, and notices. **Report** lists every imported cut, source offset, available handles, gain, fades and mapped channels. Positions use samples at the project rate of 48 kHz. The source offset and remaining handles use native recording frames.
2. If the AAF references other files, choose **Add local audio**. Select the full untrimmed originals. Only explicitly selected files can be used. mixelry suggests a unique matching filename with compatible metadata. For conflicting names choose a file using its duration, format and SHA-256 prefix. The hash identifies the selected bytes. A name and duration alone cannot prove which take the editor intended.
3. By default, sequence zero is marked near the start of the project. Negative pre-roll is kept before that marker. **Place sequence at source timecode** uses the actual frame count and rate for absolute placement and can leave a long silent lead-in. This option is unavailable when pre-roll would precede timecode zero.
4. Choose **Verify AAF audio** to check each original and its edit bounds. Download the verified placement report or aligned WAVs. Open as a fresh project or choose **Import selected tracks** to review the transfer into the current session. A selective import is one undoable edit. Cancelling inspection or resolving files leaves the current session untouched.
5. Compare against the editor’s reference mix before committing. If a requested effect or transition is missing, ask for a printed track from the originating application. For a missing or truncated recording request the full file including edit handles.

Each fallback ZIP contains one stereo Float32 WAV per imported track at 48 kHz, with a common start and end, plus the report. Supported gain, fades and channel assignments are rendered. The files begin at the first project sample of the relative edit including pre-roll. Absolute placement adds no hours of silence to these WAVs. When timecode is available, the BWF time reference is the project-rate sample corresponding to that common start, clamped at zero. These are renders of the interpreted edit. They cannot reconstruct unsupported source effects.

## Supported interchange

| Source feature | Import behavior |
| --- | --- |
| Compound file | Little-endian 512 or 4096 byte sectors with FAT, DIFAT, directory and mini streams. Standard AAF property records and strong references. |
| Composition | One primary or unambiguous top-level composition. Sound timeline slots become named audio tracks. Non-audio, event and static slots are reported and omitted. |
| Edits | Sequences, filler, source clips through master and source mobs, and the selected alternative of a selector. Existing full originals remain editable beyond the imported cuts. |
| Timing | The owning slot supplies the edit rate for source start and length. Referenced slot origins use their own rates. Each project edge rounds independently to the nearest sample. Native offsets may remain fractional for rate conversion. The first supported timecode is retained, including 29.97 and 59.94 drop frame. |
| Embedded audio | Interleaved signed little-endian 16, 24 or 32-bit integer PCM in a compatible PCM descriptor, or a complete recognized WAV or AIFF-family stream. Raw PCM is wrapped losslessly in a WAV. Unsupported encodings need a matching full-length original. |
| Linked audio | User-selected WAV, WAVE, BWF, AIF, AIFF or AIFC supported by the studio PCM reader. Declared rate, channel count, duration and bit depth are checked when available. Repeated references to one verified original share its bytes. |
| Split stereo | A single source shared by multiple physical sound slots requires an explicit channel identity. Consistent sample-rate slots can describe the shape behind an ImportDescriptor. Adjacent L and R tracks with matching names, edits, stereo source and channel identities are panned left and right with a notice. Other discrete channel assignments need a mix review. Explicit channel arrays and surround routing are outside this profile. |
| Levels | Standard mono and stereo gain operations with constant rational amplitude. One normalized linear or held rational amplitude curve can become a clip gain lane. Amplitude-to-dB interpolation is approximate. The converter subdivides at midpoint error above 0.0001 amplitude, subject to point, depth and sample spacing limits. |
| Fades | Explicit linear amplitude fades, approximate linear power fades and simple linear dissolves. An unsupported transition uses a linear overlap of its stated duration with a notice naming the track and time. A transition takes priority over an overlapping clip fade. Composition-wide default fades are omitted. |
| Other operations | A single unsupported input chain retains dry audio. Multiple inputs require an available operation render or the item is omitted at its position. Check the report for gaps. No third-party code, linked reference or plug-in is opened. |

There is no AAF writer, OMF parser, proprietary project reader, picture import through AAF, or general MXF decoder in this feature. Ambiguous compositions and channel layouts, missing references, invalid lengths and unsupported property structures can stop inspection. Export a single PCM composition or request aligned WAVs in that case.

## Bounds and privacy

Inspection and local file scanning use a dedicated cancellable worker. A locator contributes only a sanitized basename. There is no network or filesystem lookup of hostnames, directories, URIs or credentials from the document. Verification checks the bytes against the selected digest before publication. Project validation still runs after placement. The original recording may itself contain embedded metadata, which travels with the bytes when sharing a project.

- The AAF and the combined staged audio must each be below 2 GiB. Each aligned ZIP member is limited to 1 GiB and the archive to 2 GiB.
- Directory storage is limited to 16 MiB, small-stream storage to 64 MiB, property data to 32 MiB total and 4 MiB per record. Large streams are sliced from the input Blob.
- The reader allows up to 512 composition slots, 512 source entries, 30,000 playable regions, 40,000 loaded objects, 240,000 graph steps and 48 levels of nesting. The decoded audio staging check caps resident PCM and its tracked previews at 384 MiB after paging. Browser and parser overhead are additional.
- Duplicate or cyclic references, out-of-range sections, conflicting identifiers and overlapping sector allocations encountered while reading are rejected. The reader validates the supported subset.

## Verification

The implementation follows the [AAF Object Specification](https://aafassociation.org/specs/object_spec.html), particularly [SourceClip edit units](https://aafassociation.org/html/specs/aafspec-v1.0.1.pdf#page=46), and the [Microsoft Compound File Binary specification](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-cfb/53989ce4-7b05-4f8d-829b-d08d6148375b). Two authoring paths produced synthetic interchange files. No reference writer, media, external template or developer tool is bundled.

- [pyaaf2 1.7.1](https://github.com/markreidvfx/pyaaf2/tree/08dcc3dfe823ea5781db1cb657d9c2606557fcdc) wrote 512 and 4096 byte sector files and a changed transition with drop-frame timecode and pre-roll. The inputs were three-second calibration impulses at 48 kHz mono and 44.1 kHz stereo. Checks covered a 2,400-sample overlap, editable level changes, restored handles, explicit local relinking, a deliberate nonstandard transition at 00:00.450, offsets of 12,000 and 17,640 native frames, and 57,600-frame BWF files stamped at sample 172,800,000.
- The [OpenReel TypeScript AAF writer](https://github.com/Augani/openreel-video/blob/78e80ff8863c83ddff0902bc29f6d064e164d626/packages/core/src/interchange/aaf/aaf-writer.ts) generated its own graph and compound storage for a cut and two recuts. Its [dictionary bootstrap](https://github.com/Augani/openreel-video/blob/78e80ff8863c83ddff0902bc29f6d064e164d626/packages/core/scripts/gen-aaf-template.py) used a fresh empty pyaaf2 file. The paths therefore share dictionary initialization. At 25, 30000/1001 drop-frame and 24000/1001 fps, the separated stereo lanes summed sample-for-sample to the same edits on the original stereo file. The drop-frame recut starts the first two stereo regions at samples 4,805 and 25,626 with native offsets of 11,771.76 and 35,315.28. Its three 57,658-frame fallback files include an explicitly silent opposite side on each split track.

The six browser journeys passed in Chrome, Edge, Chromium, Firefox and Playwright WebKit on Windows. These are reference-writer checks. Commercial desktop workflows and partner files have not been independently verified. OMF requires separate representative files and compatibility testing.

The ordinary Node suite exercises bounds, cancellation, relinking, PCM width, channel count, automation and drop-frame arithmetic. To add the generated pyaaf2 cases, use an existing trusted pyaaf2 environment and an empty destination.

```powershell
python -B tests/aaf-fixture.py artifacts/fresh-aaf
$env:MX_AAF_FIXTURES = (Resolve-Path -LiteralPath artifacts/fresh-aaf).Path
node --import tsx --test tests/aaf.test.ts
npx --no-install playwright test tests/e2e/aaf.spec.ts --project=chrome
```

The optional `MX_AAF_INDEPENDENT` directory holds only the second writer’s generated `independent-initial.aaf`, `independent-recut.aaf`, `independent-fractional.aaf` and the same `field.wav` and `stem.wav`. The tests compute expectations from edit units and compare rendered samples independently. Both sets use synthetic impulses and silent spans only.
