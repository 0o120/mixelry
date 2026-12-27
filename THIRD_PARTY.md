# mixelry third-party materials

The studio, instruments, patches and generated nonmusical test signals are original work unless listed here. No recordings, presets, fonts or program code from Mixcraft or Spectra are bundled. No machine learning weights are included.

The build emits THIRD_PARTY.txt containing versioned component notices and licenses from the locked packages. Keep it in the deployable directory. The complete static review bundle provides matching studio build files, codec sources, relinking instructions and an integrity inventory at sources/index.html next to the application. Local development builds omit the downloads. See [codec details](docs/MEDIA.md) and [rebuild instructions](docs/RELEASE.md) in the application source archive.

## Interface and storage

- React, React DOM and Scheduler use MIT. [Source](https://github.com/facebook/react).
- Lucide React uses ISC and includes Feather material under MIT. [Source](https://github.com/lucide-icons/lucide).
- Local Latin subsets of Inter Variable and IBM Plex Mono use the SIL Open Font License 1.1. [Inter](https://github.com/rsms/inter) and [Plex](https://github.com/IBM/plex) are distributed through [Fontsource](https://fontsource.org/).
- Bravura by Steinberg Media Technologies is distributed through Fontsource under SIL OFL 1.1 for musical notation. See [Bravura](https://github.com/steinbergmedia/bravura).
- [Immer](https://github.com/immerjs/immer) and [noble-hashes](https://github.com/paulmillr/noble-hashes) use MIT. [zip.js](https://github.com/gildas-lormeau/zip.js) uses BSD-3-Clause. Audio delivery ZIPs use store-only mode. Portable projects use a separate binary format.

## Audio and video

- [Mediabunny and encoder extensions](https://github.com/Vanilagy/mediabunny/tree/v1.66.8) use MPL 2.0. Their unmodified source modules and WebAssembly bridges are available through that release and corresponding npm packages. Include rebuild instructions and the MPL license with distributed executable files.
- The [Xiph libFLAC](https://github.com/xiph/flac/tree/3f1ecff843dd1b8c07fbb5f59425a4ec71fe4f6c) encoder uses a BSD-style license.
- mixelry uses [LAME](https://lame.sourceforge.io/) for MP3 encoding, version 3.100 under the GNU Library General Public License version 2 or later. [Source archive](https://sourceforge.net/projects/lame/files/lame/3.100/lame-3.100.tar.gz). The encoder is included through a local Mediabunny package.
- For MP3 decoding, [mpg123](https://github.com/madebr/mpg123/tree/08247b317163175e62035893af3ff9e71a5dfefd), copyright (c) 1995–2020 Michael Hipp and others, uses LGPL 2.1. The [mpg123-decoder](https://github.com/eshaz/wasm-audio-decoders/tree/8f2428c1cd96b54dab74836c8471ff75fe35cbee) and [common](https://github.com/eshaz/wasm-audio-decoders/tree/e4f7eef8cda48719a884023582d8efc5b8d76f6c) JS packages declare MIT and identify Ethan Halsall as author. Their published packages lack a separate MIT file. The build includes the standard MIT terms with the author's attribution. simple-yenc uses MIT and @eshaz/web-worker uses Apache 2.0.
- [Ogg Vorbis encoding](https://github.com/audiojs/encode/tree/ec691796d760d1f5481d0a7499ff42b75c3e7fc0/packages/encode-ogg) includes libogg, libvorbis, wasm-media-encoders and SWC helpers. All five package notices are retained.
- [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) and [Signalsmith Linear](https://github.com/Signalsmith-Audio/linear) are MIT licensed. The adapter extracts the unmodified compiled kernel from the pinned Signalsmith Stretch package. The two verbatim license files are in docs/licenses. No binary is fetched by the app.

## Replacement and release review

The optional local inference runtime is [ONNX Runtime Web 1.31.1](https://github.com/microsoft/onnxruntime/tree/v1.31.1). The build includes Microsoft's [MIT license](https://github.com/microsoft/onnxruntime/blob/v1.31.1/LICENSE), the release's [third-party notices](https://github.com/microsoft/onnxruntime/blob/v1.31.1/ThirdPartyNotices.txt) and additional package texts. guid-typescript 1.0.9 lists nicolas as author and ISC as the license and omits its own license file. Standard ISC terms are reproduced with attribution. Models have separate terms and are not distributed.

Use npm ci with package-lock.json. To replace a Wasm library, obtain the matching source and submodules referenced above. Follow the Emscripten instructions bundled with the corresponding package, or the decoder wrapper's Makefile. Substitute the rebuilt local package at the same module location and rebuild with npm run build. The glue and adapter calls are in src/media and src/engine. Recheck licenses, package integrity, kernel ABI and independently decoded output when changing any module.

The [source downloads and credits](https://0o120.github.io/mixelry/sources/) include the application source, matching codec kit, notices and checksums. Before redistributing, verify the actual corresponding source and relinking materials are available to recipients under the applicable licenses, including the bundled LGPL components. A browser test or an npm audit does not establish redistribution clearance. Review the [MPL FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/) and the upstream LAME license notes with the planned distribution.
