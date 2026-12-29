# mixelry

[Open the studio](https://0o120.github.io/mixelry/) · [User guide](docs/GUIDE.md) · [Source downloads and credits](https://0o120.github.io/mixelry/sources/)

A local-first multitrack studio served as static files. Record dry PCM, arrange imported audio and MIDI, shape instruments and mixes, compare versions and deliver audio or picture. Projects and media stay on the device. The build has no application server, account system, telemetry, remote fonts, remote plug-ins or runtime CDN.

**Separate a recording** · In the development build, right-click an audio clip and choose **Separate source**. Two parts estimates vocals and accompaniment. Four parts also isolates drums and bass. Choose **Preview & choose** to hear the estimates before inserting them. The optional downloads are approximately 75 MiB and 150 MiB respectively. Verified models stay in tab memory. See [model sources, costs and limitations](docs/SEPARATION.md).

**Professional workflows** · Choose **Tools** beside Project, or **Ctrl+K → Tools** on a compact screen. Search for a task such as “stems”, “harmony” or “batch”. [The workflow guide](docs/WORKFLOWS.md) covers linked takes, MIDI recall, mixer snapshots, alternate arrangements, album mastering, dialogue, live sets and delivery. Check the dated [test report](docs/TEST_REPORT.md) for the build tested locally. The public beta and the development tree can differ.

**Public beta** · Start with desktop Chrome or Edge. Drop an audio file onto the timeline or add an instrument. Press Space to play or pause. See the [test report](docs/TEST_REPORT.md) for measured coverage and the [feature matrix](docs/FEATURE_MATRIX.md) for known gaps and platform limits.

**Moving a local project to Pages** · In the original studio, choose **Save portable project → Download full history**. Drop the saved `.mixelry` file onto the hosted studio. The two addresses have separate browser libraries. Keep a portable backup before changing browsers or clearing site data.

## Vocal production and browser plug-ins

Open **Tools → Vocal studio** for the live [tuning insert and dry recording workflow](docs/VOCAL_STUDIO.md). The [graphical note editor](docs/VOCAL_EDITING.md) supports pitch and timing edits you can reopen from the original. [Backing vocals](docs/VOCAL_BACKING.md) generates harmonies and doubles and aligns another performance. [WebCLAP plug-ins](docs/WEBCLAP.md) renders browser-format audio effects and instruments on selected clips and provides the standalone Vocal tune plug-in. The opt-in [Windows VST3 lab](docs/VST3_LAB.md) verifies one third-party effect against an exact developer kit. Other VST binaries and live VST racks remain unsupported.

## Run on Windows

Use Node.js 24 with npm and PowerShell in the project directory. The original development machine used Node 24.15.0 and npm 11.12.1. FFmpeg and ffprobe on PATH are test tools. Users opening the static studio do not need Node.js, npm or FFmpeg.

```powershell
git clone https://github.com/0o120/mixelry.git
Set-Location mixelry
npm ci
npm run build
npm run studio
```

Open [mixelry for local sessions](http://127.0.0.1:4178/). After a restart, run `npm run studio` from this folder. Keep using the same browser profile, host and port for projects stored here. Save a portable project before switching machines, ports or browsers. If a preview is already running on 4178, use the link directly.

Use `npm run serve` for development on separate ports. Open [the static app under /mixelry/](http://127.0.0.1:4187/mixelry/) or [the same app at /](http://127.0.0.1:4187/). The ordinary HTTP server provides two ports, 4187 and 4188, for origin-migration tests. Set `$env:MX_PORT` to a free first port to change both. Use Ctrl+C to stop the server. The Playwright suite starts its own copy. Stop any manual server on those ports before running tests.

```powershell
npm run dev
npm run preview
```

The development server defaults to [port 5173](http://127.0.0.1:5173/), and Vite preview uses [port 4173](http://127.0.0.1:4173/). Each port is a separate origin with its own project library. Do not open index.html directly as a file. Use HTTPS for deployed recording, workers and storage. The installable offline shell is available from a production build.

## Verify

The browser build uses checked-in first-party Wasm modules. **npm run test:vocal** tests the tuning engine, edit plans, backing parts, state, plug-in ABI and render alignment. Use **npm run dsp:check** with Clang and LLD 21.1.1 to verify the compiled bytes. **npm run dsp:build** regenerates them and creates the downloadable plug-in in artifacts/vocal/plugins. See [the DSP report](docs/VOCAL_DSP.md) and [WebCLAP verification](docs/WEBCLAP.md#reproduce-the-checks) for target details.

```powershell
ffmpeg -version
ffprobe -version
npx playwright install chromium firefox webkit
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:elastic
npm run build
npm run test:browser -- --project=chromium
npm run test:probe -- --project=chromium
npm run test:enhanced -- --project=chromium
npm run test:session
npm run bench
npm run bench:first -- --browser=chrome --runs=6
```

On machines with Chrome and Edge installed, use `--project=chrome` and `--project=msedge`. Running `npm run test:browser` with no filter requests all configured desktop targets. A required external browser must be installed before its project runs. For the root URL, set `$env:MX_PATH = '/'` before the suite, then `Remove-Item Env:MX_PATH` when done. Specific experimental and long-running checks are opt-in. [Test evidence](docs/TEST_REPORT.md) distinguishes runnable automated cases from manual or hardware-unverified work. [Benchmark notes](docs/BENCHMARKS.md) include sustained runs and measurement caveats.

For the long production runs, see [performance evidence](docs/BENCHMARKS.md). The optional `npm run bench:scale-ui -- --seconds=3600 --cycles=3` writes a roughly 693 MB generated project and needs additional disk space for the test browser. `npm run bench:endurance -- --run=src32 --seconds=300 --trace chrome` runs the mixed-rate callback trace. Use an idle machine for timings.

Use `npm run bench:transfer -- --browser=chrome` to create, split, save and reopen a generated stereo source in two temporary profiles. `--seconds=600` exercises a ten-minute WAV. The separate `--rf64` option tests above 4 GiB. Allow 40 GiB free for that opt-in run, including both browser profiles and the temporary download. It uses real browser storage with an automated file destination. See [the media notes](docs/MEDIA.md) for what this measures.

The test builds use generated nonmusical inputs and clean temporary browser contexts. Ordinary application output does not contain the test-only worklet probe. Local test signals, captures, traces and screenshots belong in ignored .test-data, test-results and artifacts directories. Keep personal files out of the repository.

### Editing and playback checks

```powershell
npm run bench:first -- --mode=studio --browser=chrome --runs=3
npm run bench:stretch -- --browser=chrome
npx playwright test --project=chrome tests/e2e/zoom-snap.spec.ts tests/e2e/edge-stretch.spec.ts tests/e2e/trim-after-stretch.spec.ts tests/e2e/midi-trim.spec.ts
npm run test:probe -- --project=chrome --project=msedge --project=firefox
```

The studio-mode check uses the same local server on a fresh port. The stretch benchmark times an initial edit, another duration and recall of the first render using generated calibration audio. The observation build records a test-only output bus during playback, including a live Ctrl edge edit. It never connects to the microphone.

## Recording and recovery

Use **Record** or arm an audio track. **Input and count-in** opens device, channel, monitoring, placement and punch settings. Request up to eight channels from one device. The engine measures the delivered layout before showing mono and pair assignments. The optional separate cue route requires speaker selection support. Physical interfaces, latency, synchronization and monitor levels need verification on your hardware. Grant access only to the intended input. The browser may apply processing or resample before the worklet sees the stream. Monitoring is initially off. Use headphones for monitoring. For a wired test, follow the [calibration instructions](docs/GUIDE.md#tracking-and-comping) and disconnect the cable before monitoring. Physical MIDI behavior remains unverified.

The status bar distinguishes active saves, completed browser saves and failures. A local save can be evicted by the browser. Keep regular portable copies using **Save portable project → Download full history**. Save-as handles can confirm a completed write. A download link can confirm only that the browser accepted a download request.

If interrupted, reopen the same origin and use **Project → Recovery**. Restore a previous generation or a partial take, or relink missing audio by content. A second tab opens an active session read-only. Save a copy to edit independently. Clearing site data, switching browsers, private mode and moving between ports or hostnames can make a local library inaccessible. See [storage and archive format](docs/STORAGE.md).

## Browsers and interchange

Desktop Chrome and Edge on Windows are the primary targets. Firefox is exercised with its Playwright build. Windows Playwright WebKit can edit and render offline but has no AudioContext in this environment. It is not a test of Safari or Apple Silicon. Optional devices and codecs have additional checks in the studio. See the [capability table](docs/TEST_REPORT.md).

Supported interchange includes PCM WAV/BWF and AIFF, FLAC, MP3, Ogg, WebM audio, AAC/M4A where available, MIDI type 0/1, and selected SF2/SFZ mappings. AIFF compression, arbitrary containers, encrypted content, proprietary session formats, desktop plug-ins and ASIO drivers have no general compatibility guarantee. See [audio and picture](docs/MEDIA.md), [instrument packs](docs/PACKS.md), [score](docs/SCORE.md) and [optional source separation](docs/SEPARATION.md). The optional download and manual file picker both verify the supported models locally.

For editable cross-studio transfers, check [DAWproject](docs/DAWPROJECT.md) or [the AAF audio import profile](docs/AAF.md) before choosing a format. [Portable prints](docs/PORTABLE_PRINT.md) include approved audio for a recipient missing a device. [Spatial export](docs/SPATIAL.md) documents the verified speaker layouts and ADM profile. [Game asset delivery](docs/GAME_ASSETS.md) describes stable identifiers, loop metadata and verifying an update.

## Development map

| Area | Entry point | Invariant |
|---|---|---|
| Model and edits | src/model.ts, src/domain.ts, src/arrange.ts, src/studio.ts | Immutable revisions, native source offsets, half-open 48 kHz arrangement intervals, musical 960 PPQ |
| Timeline and panels | src/ui, src/main.tsx | Web Audio owns time. Animation callbacks only draw or observe. Live device state is separate from project data. |
| DSP and devices | src/engine, src/capture.ts, src/midi.ts, src/live.ts | One activated context, shared block renderer, bounded streaming and recovery, offline parity |
| Media | src/media | Local worker pool, typed requests, streaming encoders and independent validation |
| Versions and storage | src/storage, src/session.ts, src/history.ts | Immutable assets, checksums, publish-last generations, retained recovery copies |
| Analysis | src/analysis, src/separation | Local inference, opt-in model download, checksum verification and cancellation |
| Release checks | scripts, tests, .github/workflows | Static subpath tests, license generation, separate test-only builds |

[Architecture](docs/ARCHITECTURE.md) and [engine details](docs/ENGINE.md) cover timing, render paths and tradeoffs. For a new trusted processor, declare stable IDs, defaults, automation rates, units, version, layout, latency and tails in src/engine. Implement prepare, process, reset and state migration. Register it in the local catalog and add response, stability, latency, bypass and worker/live tests. Never interpret project data as program code. For a new codec, implement the worker, validate actual configuration and packets, include its licensing and source materials and extend independent decoder tests before exposing it. See [delivery implementation](docs/MEDIA.md).

## Review a distribution

`npm run build` creates the runnable local dist directory. The [release instructions](docs/RELEASE.md) describe the separate, larger distribution bundle, its source inventory and a verified rebuild. A fresh checkout includes a [verified codec source snapshot](vendor/README.md). After building, create the `artifacts` directory if needed and extract `vendor/codec-sources.zip` into it. The manual Pages job does this automatically. Once the kit is present, run `npm run package:review` to create artifacts/review/<build-id>/mixelry-site.zip, SHA256SUMS.txt and the adjacent site folder. It includes source archives, locked dependency information and relinking materials at **sources/index.html**. npm run test:review checks packaging separately from the DSP tests. Keep portable projects and personal files out of all build inputs.

## Static hosting and migration

The app uses relative asset URLs for both a project path and a domain root. The [CI workflow](.github/workflows/checks.yml) runs on pushes and pull requests. Deployment is manual. In **Settings → Pages**, use GitHub Actions. In **Actions → Publish a reviewed static build**, choose the reviewed branch and run the workflow. It builds and tests the application, verifies the codec inputs, includes the source companions and notices, and deploys only the staged static site. See the [deployment guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages), [hosting limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) and [third-party materials](THIRD_PARTY.md).

Before moving to a custom domain, recover unfinished takes at the old origin, restore any projects needed from trash and download the full library backup. Restore it at the new origin and compare opened versions and audio before removing any original data. Browser storage is origin-wide. A path prefix is not a security boundary. Prefer a dedicated domain for production use.
