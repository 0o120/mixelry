# Game audio packages

Use **Tools → Mix and deliver → Batch export**. Mark each asset with an explicit start and end in the arrangement. Choose **Game asset package** on a matrix and select the required intersections. The export stays on the local machine.

## Identity and variants

The saved job owns an asset family. Its family ID, the stable range ID and the output path ID determine each 128-bit asset identifier. The family identity survives edits to a job. A marker name, track label or filename is display information. If you delete a marker and create another, it has a new identity. Duplicate the job in the queue to retain its family with the next variant number. Independent new matrices start new families.

| Target | WAV defaults | Channels |
|---|---|---|
| Desktop | 48 kHz, 24-bit | Stereo |
| Mobile | 44.1 kHz, 16-bit | Mono |
| Console | 48 kHz, 16-bit | Stereo |

These are editable starting points. Match the destination project’s requirements. Changing targets loads the preset. **Apply platform defaults** restores it for the current target. A numeric suffix and the first 12 identifier digits keep same-named deliveries distinct. Duplicate identity, target and variant combinations are blocked before rendering.

## Loop points and handles

**Loop the selected range** keeps any lead-in and post-roll outside the loop. Source starts and exclusive ends are converted separately from absolute project frames to output samples to avoid drift. Game assets.json expresses loops in decoded sample frames with an exclusive end. WAV includes a forward infinite loop in its [RIFF sampler chunk](https://www.recordingblogs.com/wiki/sample-chunk-of-a-wave-file). The WAV loop end is the last sample played, one less than the JSON end. Other lossless formats use the JSON loop. Choose lossless output for looped assets.

## Check an update

Keep the full ZIP, then use **Check previous batch** after an edit. Each audio record contains the SHA-256 of the encoded bytes, and Render report.json also records the SHA-256 of Game assets.json. For normal PCM with no history-dependent processing, changes outside the sample interval of a game asset can be excluded. On a stateful PCM path, earlier clips remain dependencies even if they end before the range. The source cut prevents later clips from affecting the result. At fractional sample rates a clip at the boundary may still trigger a check. A generator, clip modulation or uncertain dependency can require a wider refresh. Inspect warnings, retired items and proposed filenames before selecting **Render updates only**. An update is an additional package. Keep files unchanged from the original.

The manifest contains the source revision, asset ID, variant, platform, region and output references, sample rate, channels, intended audio frames, exact filename and bytes. Index by the tuple (asset ID, platform, variant). A renamed output replaces that same tuple. Moving a unique region in Alternate arrangements or Picture changes keeps its assignment. If a region is copied while its original remains, the original keeps the ID. Replacing the original with several copies requires you to choose a new region in the matrix. Treat the report as local provenance. A checksum alone cannot authenticate an unknown sender.

A read-only example in [scripts/game-assets.mjs](../scripts/game-assets.mjs) validates a full delivery, applies a matching update in memory and reports counts. It consumes uncompressed ZIP entries without writing archive paths. From the source checkout or extracted application sources run the following command with your actual files.

```powershell
node scripts/game-assets.mjs original.zip updates.zip
```

Tests cover two same-name regions, two platforms, individual SHA-256 checks, independent FFmpeg decoding, WAV loop boundaries and changing only one of the two regions. The package does not modify or contact Wwise, a game engine or a project directory. A partner import remains a separate interoperability test.
