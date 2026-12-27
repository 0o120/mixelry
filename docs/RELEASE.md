# Building and reviewing mixelry

The studio is a static application. Use Node.js 24 and the included npm lockfile. Build on a trusted machine. The application does not depend on a server API, installation, an account, a model, a microphone or a MIDI device. Microphone and MIDI permission are separate opt-in actions.

## Rebuild an application archive

Extract mixelry-application.zip into its own directory. The archive contains the TypeScript and CSS sources, local UI assets, the integration code, tests, scripts, notices, dependency lock and a BUILD-INPUTS.json file with SHA-256 digests. Run these commands in that directory.

```powershell
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run serve
```

To verify the rebuilt runtime, point the following command at a trusted extraction of the full site. The path below assumes the application directory and site directory are siblings.

```powershell
npm run verify:rebuild -- ..\site
```

The check compares the output file set, bytes and digests against the local site manifest. It checks the npm dependency lock. If BUILD-INPUTS.json is present in the application directory it also verifies each listed input against the application ZIP. It reads files locally and does not run code from the ZIP. Use the independently supplied outer checksum to identify the intended package.

Use http://127.0.0.1:4187/ or http://127.0.0.1:4187/mixelry/. Run from HTTP on localhost or use HTTPS when hosting. Opening index.html as a local file does not provide the module, security or worker environment the editor uses. Keep the second testing origin on port 4188 free. Stop the local server with Ctrl+C before using Playwright. Dependencies are installed at build time. Once built, all studio assets and codecs are local.

Browser verification needs FFmpeg and ffprobe on PATH for independent audio checks, plus the browser project being tested.

```powershell
npx playwright install chromium firefox webkit
npm run test:session
npm run test:probe -- --project=chromium
npm run test:enhanced -- --project=chromium
```

The probe creates a separate, observation-only test build. Its worklet is never included in the ordinary application bundle. Chrome and Edge can be selected by their installed Playwright channels. Some operating systems lack an audio backend for Playwright WebKit. Verify on real hardware before relying on specific devices or codecs.

### Verify a transfer between local origins

After a production build, `npm run bench:transfer -- --browser=chrome` exercises the subpath and root through fresh temporary profiles on adjacent loopback ports. Use `--browser=msedge` for Edge. The default 32-second signal runs a quick check. Use `--seconds=600` to measure a larger transfer, or `--rf64` for a source above 4 GiB. Allow 40 GiB of free disk space for the RF64 case. The script needs FFmpeg and FFprobe. It generates its own recording and substitutes only the operating system file chooser with an origin-private destination. The browser writes the portable file, transfers it, reloads the project, undoes a cut, and renders three comparisons. Inspect the JSON report under artifacts. Run on an idle host to compare timings.

## Replace local codecs

The codec companion is mixelry-codecs.zip. Extract its media-codec-kit folder under artifacts/ in the application source directory. It includes the pinned native sources, source index, package glue and third-party terms. See [media and codec instructions](MEDIA.md) for the source revisions, required toolchain versions, compilation steps and replacement paths.

```powershell
node scripts/media-provenance.ts
node scripts/media-codec-kit.ts
node scripts/media-relink.ts --studio
```

The checks compare the standard source kit with the lockfile. Make modifications in a working copy. Use the documented MX_CODEC_KIT setting when linking a different local build. Test replacement encoders and decoders on actual streams. [Native verification](MEDIA.md#native-rebuild-and-playback-verification) reports the exact binaries, the adapted comparisons and the limits of the compiler audit. Redistribution terms require a separate review.

## Make a review bundle

The following command works with the verified codec folder already in place. Without that folder, the optional preparation command `node scripts/media-codec-kit.ts --fetch` obtains the specified upstream source trees over the network. Fetching sources is a developer step. No such request is made by the studio.

```powershell
npm run package:review
```

The output lives in a content-addressed folder under artifacts/review. Inside, mixelry-site.zip contains index.html at the archive root, the entire verified static build and a sources/ directory with downloadable application code, matching codec sources, release notes and a file manifest. SHA256SUMS.txt covers the outer ZIP. The adjacent site/ folder contains those same site files for direct static hosting or inspection. The offline registration caches the studio shell and codecs only. The source downloads and optional inference runtime are outside the essential offline cache.

To check the downloaded site on Windows, compare the output of `Get-FileHash .\mixelry-site.zip -Algorithm SHA256` with SHA256SUMS.txt. Inspect the archive before extracting it to an empty folder. For an extracted release, serve the folder containing index.html. The file sources/manifest.json lists bytes and SHA-256 hashes of the site and its companion archives, excluding the manifest itself. The review script checks every ZIP payload against its input, checks each checksum and refuses unexpected files or links in its staging directory.

Only release sources belong in src, tests, scripts and the listed build inputs. Review the source inventory before any distribution. No user's projects, hardware identifiers, imported music, local archives, calibration captures, optional model weights, Git history or dependency installation directory belongs in the site. Keep the source companions and notices available with any authorized distribution. Consult THIRD_PARTY.md for individual terms and review obligations. Producing a review bundle does not publish or license the application.
