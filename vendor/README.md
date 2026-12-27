# Codec source snapshot

The Pages workflow uses a pinned source archive so it can build the matching source download without relying on live access to third-party code hosts. The archive contains 521 dependency files, their source index and the generated notices. The source index records versions, repository URLs, Git object IDs where available and SHA-256 values. The studio does not load this archive during normal use.

## Build from a checkout

After `npm ci` and `npm run build`, use a fresh working directory and run the following in PowerShell.

```powershell
$expected = (Get-Content vendor/SHA256SUMS -Raw).Split(' ')[0]
if ((Get-FileHash vendor/codec-sources.zip).Hash -ne $expected) { throw 'Source snapshot mismatch' }
New-Item -ItemType Directory -Path artifacts -Force | Out-Null
Expand-Archive -LiteralPath vendor/codec-sources.zip -DestinationPath artifacts
node scripts/media-codec-kit.ts
npm run package:review
```

On Linux, use `sha256sum --check vendor/SHA256SUMS` and `unzip -q vendor/codec-sources.zip -d artifacts`. The verification script checks the files against their index and the installed codec modules before publication.

## Refresh the snapshot

In a clean checkout, run the normal build. Use `node scripts/media-codec-kit.ts --fetch` to retrieve the pinned dependency sources and verify Git object identities. Review any changes to upstream versions, file lists and terms. Run `node vendor/pack-codecs.mjs` to rebuild the snapshot and checksum. Run `npm run package:review` and check the extracted bundle before dispatching Pages.

See the [third-party notices](../THIRD_PARTY.md), [source and relinking instructions](../docs/MEDIA.md) and [release guide](../docs/RELEASE.md).
