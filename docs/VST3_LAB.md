# Windows VST3 lab

**Experimental desktop feature for one reviewed effect.** mixelry can render [Open Utility 0.5.0 for Windows x64](https://github.com/hamelatoire-plugins/open-utility/releases/tag/v0.5.0) on an audio clip. It exposes all 13 controls. The lab requires a separate local development kit.

Use [WebCLAP](WEBCLAP.md) for other compatible browser plug-ins. Use [Vocal studio](VOCAL_STUDIO.md) for live pitch correction. The Windows lab has no scanner, native plug-in windows, instrument support, commercial licensing support or live monitoring. It rejects other plug-ins, versions and architectures.

## Try it

1. Open a recent desktop Chrome or Edge tab. Save your current work. Allow at least 1 GiB of free memory plus browser and project overhead. Select an audio clip up to 60 seconds long.
2. Open **Tools → Music and MIDI → Windows VST3 lab**. Choose **mixelry-x64.mxvm** from the private development build. Choose **open-utility-plugins-windows.zip** from the release above or its inner **OpenUtility.vst3/Contents/x86_64-win/OpenUtility.vst3** file. The installer is unnecessary.
3. Choose **Start local lab**. The initial file checks, temporary system, virtual display and effect startup took about 90–120 seconds on the development computer. You can cancel startup. Time and memory use vary by machine.
4. Adjust gain, pan, width, bass mono or the channel controls. Wheel over a slider to adjust it and double-click to reset. **Ramp** interpolates a continuous control across the clip in 256-frame steps.
5. Choose **Render preview**. Compare **A · Source**, **B · Print** and **Difference**. With only **Invert Left** active, Difference should contain the doubled left signal and no right signal after the control settles. Use a low listening level. The preview is attenuated for headroom.
6. **Save WAV** downloads a 48 kHz float file. **Add print track** adds a separate track and can mute the source in the same undoable change. **Keep lab open after printing** avoids another startup. **Stop lab** and closing the dialog both release the guest.
7. To revisit a print, select the printed clip, start the lab with the same files and choose **Use VST3 print settings**. This recalls numeric controls, ramps and the source clip if available. Ordinary playback, export and handoff need only the audio. Transferring the original and print together preserves the dry link.

## What runs

The site and source archive contain neither the operating system image nor the Open Utility binary. The worker checks the runtime and effect against fixed identities before starting. Projects cannot supply executable bytes, paths, startup instructions or URLs.

A dedicated worker runs [v86_64](https://github.com/portlandhodl/v86_64) with a RAM-only Linux guest, a virtual display and [Wine 8.21](https://pkgs.alpinelinux.org/package/v3.19/community/x86_64/wine). It has a private, initially empty exchange filesystem. No computer disks, clipboard, microphone or network relay are configured. The exchange carries the verified device, numeric parameters, stereo samples and completion markers. Clip and project names stay in the studio.

Each pass gets a fresh effect instance. The guest CPU pauses between passes. The host expects stereo Float32 audio and zero reported plug-in latency. Before offering a print, mixelry checks the returned pass number, length, channel layout and audio samples. Cancelled and incomplete jobs cannot add tracks. Restart after 128 renders. Initialization has a five-minute timeout, and a render has a two-minute timeout, plus a short allowance for worker shutdown.

## Private developer build

Use Python 3 and MinGW-w64 targeting x86_64. The tested compiler is GCC 15.2.0. Set MX_MINGW_CC to its executable path if needed. The ordinary web build and default tests require no guest dependencies.

- `npm run lab:build` uses existing inputs in artifacts/vocal/lab/sources. The kit is written to artifacts/vocal/lab/mixelry-x64.mxvm.
- `npm run lab:build -- --fetch` explicitly retrieves missing developer inputs listed in scripts/vst3/inputs.json. Every file is checked before use. A rolling upstream release may change. Use the matching archived build in that case. This operation does not fetch the plug-in or install guest packages on the computer.
- The reviewed kit is 98,802,699 bytes. Its SHA-256 is `6cc5c73505a5582979c0c31fd23e1659b554009d58bd23d1d231f16f3ed3a276`. The accepted Windows module is 7,137,280 bytes with SHA-256 `a127c8b16d195b1df552decb7a9a2faf89583f8f57ce00525addaa1cc7385031`. Its original release ZIP has SHA-256 `3db3ef447657acb6739a6e4a067475dfb56697c42d40cbe3e1e0a2b8b0add314`.
- Compiler or compression changes can produce different bytes. The studio accepts only the reviewed kit. Changes need a fresh source and license review, independent verification, revised identity pins and complete lab testing.
- Set MX_VST3_KIT and MX_VST3_OPEN_UTILITY to the local kit and official ZIP for the full browser tests. After building, run `npx playwright test tests/e2e/vst3-lab.spec.ts --project=chrome --project=msedge` on the normal non-isolated test server.

Keep the developer kit private. The guest, [Steinberg C API](https://github.com/steinbergmedia/vst3_c_api), firmware, packages, external release and raw test outputs stay outside distributed builds. Any proposal to redistribute a guest needs separate review of the applicable terms, source requirements and notices for every component.
