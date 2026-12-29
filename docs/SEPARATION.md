# Source separation

**Separate source** estimates parts from a single mixed file. **Export stems** renders tracks already in the arrangement. Separation uses the complete original file behind the selected clip so its trims and edits remain available.

## Keep only a vocal

1. Right-click one mono or stereo audio clip and choose **Separate source**. The command is also in **Editor → Clip**, **Analysis**, and **Ctrl+K** under “stem separation”.
2. Leave **Two parts** selected and choose **Preview & choose**. With no models ready, this downloads about 75 MiB from Hugging Face and starts processing. You do not need to find files first.
3. Press **Vocals** to hear the estimate, then **Original** or **Accompaniment** to switch at the same timeline position. The waveform cursor follows the selected clip. Pause to hold a position, drag the slider to set a new starting point or press Stop to reset to the clip start.
4. Leave only **Vocals** checked in the Insert column and name the group. By default the new tracks start muted and your original stays audible. To use the vocal in its place, select **Mute original clip and play selected parts**. This option affects only that clip. Locked tracks, frozen tracks, takes, linked pictures and existing mute or solo states use the muted-insertion path.
5. Choose **Insert selected parts**. The new tracks appear in a folder and can be edited individually. Undo restores the prior state in one step. Only the inserted estimates become project audio. Portable projects play them without any model files.

**Discard preview**, Escape or Close stops the comparison and releases the staged audio. A changed selection or project invalidates the preview. **Cancel download** stops a transfer. **Cancel separation** stops preparation. A failed or cancelled job creates no partial tracks.

### Keep both without review

**Download & separate** keeps the original two-part shortcut. It verifies the pair and adds two aligned, muted tracks in one operation. Choose **Estimate sources** to reuse the pair. During this operation use the studio's **Cancel** button to stop processing.

### Experimental four-part separation

Choose **Four parts · experimental** and then **Download & preview**. This downloads about 150 MiB. You can listen to vocals, drums, bass, other instruments and the original before choosing any subset to insert. Switching to four parts alone does not contact the model host. Start with two parts for voice isolation. The four-part trial revealed substantial leakage on a synthetic voice-like signal. There is no independent listening study on real music.

The review uses the same clip timing, source offset, channel selection, speed, reverse, warp points, fade phase and clip automation on dry signals. The monitor applies a common attenuation based on measured peaks and clip gain, with 6 dB reserved for headroom. It bypasses track and master processing. Two-part accompaniment uses the original minus the estimated vocal. The original transport clock continues while changing the comparison signal. Inserted tracks follow the source track's output with independent identities. Original sends, track processing, fader, pan, linked picture and take membership stay with the source.

## Downloads, local files and storage

The model files are requested directly from the releases below only when a user starts a download. One verified set stays in tab memory for reuse. A successfully loaded replacement supersedes the previous set. **Forget models**, a reload or closing the tab releases that selection. For a disconnected session, cache the optional runtime first. Use **Choose model files**, select all FP32 files of the desired set together and start the preview. **Forget model files** releases the local selection. The two-part quick action also works with local files.

The production connection policy adds exactly six revision-specific file URLs and the two matching Hugging Face delivery prefixes. Only local code runs. Model requests are GETs with no credentials, body, referrer or HTTP caching. Hugging Face and its delivery service receive ordinary request information, including the model path and IP address. No source audio, filenames or project data are sent. Each response is bounded and checked against its size and SHA-256. The worker verifies every graph independently before creating a session. Drums and other have the same byte count, so their digests establish their roles. A 45-second stall, incomplete file, wrong delivery path or bad digest stops the download. Retry or supply the matching local files.

Models are excluded from project saves, backups, browser databases, the service worker cache and the application distribution. Browser and OS memory management remain outside mixelry's control. FP16, INT8, five-source variants and arbitrary ONNX files are unsupported.

### Two parts · 78,636,679 bytes

The [two-part release](https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems/tree/7001ba316a615cacddb3f9ef3ec416661a277e26) is pinned to `7001ba316a615cacddb3f9ef3ec416661a277e26`.

| Filename           |      Bytes | SHA-256                                                            |
| ------------------ | ---------: | ------------------------------------------------------------------ |
| vocals.onnx        | 39,318,336 | `bdc16ab6bf6117ddd4842c19e80e40e2be188fc555295064d424616b0224ac97` |
| accompaniment.onnx | 39,318,343 | `671ace17acd3720674a2bc14de32ac6292453dec20d9eb0ba4255d4ad8e3d8c0` |

The [sherpa-onnx conversion](https://github.com/k2-fsa/sherpa-onnx/tree/master/scripts/spleeter) traces these graphs to Deezer's Spleeter 2stems checkpoint. The [Spleeter paper](https://github.com/deezer/spleeter/blob/master/paper.md) describes code and models as MIT-licensed. The [current README](https://github.com/deezer/spleeter#license) explicitly discusses code licensing. Review rights for the intended material and use. No independent redistribution right for the conversion is asserted.

### Four parts · 157,444,012 bytes

The [Best-Practice release](https://huggingface.co/Best-Practice/spleeter-4stems-onnx/tree/486643021f18a4d057d282fff1d11b89a30e9887) is pinned to `486643021f18a4d057d282fff1d11b89a30e9887`.

| Filename | Bytes | SHA-256 |
| --- | ---: | --- |
| vocals.onnx | 39,361,004 | `341bd47da8a0ea590178e9d342cbd6ac168cf05f0bf8ce6a62d1ef18f8358701` |
| drums.onnx | 39,361,003 | `fe832ff1b9ea54b7d3fd8256fa464e21dbccb3cafa83d4f72d3ee2d5dc21f997` |
| bass.onnx | 39,361,002 | `be84af108ec6a5b538d35fd5643799393c4c0bbfa21f2ea1308ca1364a076d81` |
| other.onnx | 39,361,003 | `9fa7fc4ecbe8d75f0b3c9fea65a0c8b7a32518a7c0ed55339036ad342fb8bedd` |

The [pinned conversion record](https://huggingface.co/Best-Practice/spleeter-4stems-onnx/blob/486643021f18a4d057d282fff1d11b89a30e9887/README.md) attributes the weights to Deezer and the network port to sherpa-onnx. The conversion parameterizes the U-Net activations for the four-source checkpoint. The authors describe MIT terms for the original weights and Apache 2.0 for the converted graphs. See [Hennequin et al.](https://doi.org/10.21105/joss.02154), [the paper source](https://github.com/deezer/spleeter/blob/master/paper.md), [the converter](https://github.com/madewith-bestpractice/spleeter-4stems-onnx) and [third-party notices](../THIRD_PARTY.md). mixelry does not mirror or redistribute either set. A distributor of the graphs would need to review the original license, attribution, change notices and any applicable NOTICE files. The rights in a user's recordings are separate.

## Implementation and limits

- [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html) and onnxruntime-common 1.31.1 run in a dedicated worker with one Wasm thread and isolation off. [WebGPU](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html) can use CPU kernels. Missing adapters, setup errors, device loss and failed GPU predictions cause CPU retry at the current model window. A process crash or out-of-memory failure still requires a fresh job.
- The default offline shell excludes the separation worker and `ort-wasm-simd-threaded.asyncify` binary. Together they occupied 28,899,631 bytes in the 27 December test build. To work disconnected, choose **Offline runtime → Cache separation runtime**, reopen the studio and supply the model files again. Removing the optional runtime leaves the studio installed. Check its status after updating.
- Input rates span 8–192 kHz. Absolute-position resampling uses the engine's bandlimited kernel bank. The two-source graphs carry a historical `41000` metadata string. This adapter follows [Deezer's 44,100 Hz settings](https://github.com/deezer/spleeter/blob/master/spleeter/resources/2stems.json) and the [converter's inference reference](https://github.com/k2-fsa/sherpa-onnx/blob/master/scripts/spleeter/separate_onnx.py).
- Both sets consume stereo magnitudes with tensor shape `[2,1,512,1024]`. Mono input feeds both channels. A periodic Hann window spans 4,096 samples with a 1,024-sample hop. Regularized ratios of squared predictions mask the original complex bins. Inverse FFT and weighted overlap-add reconstruct voice. Neighboring windows share 128 hops. Three provide transform context and a complementary raised-cosine blend joins the remaining 125. Native frame positions fix every write boundary.
- In two-part mode, frequencies at and above 11,025 Hz remain in accompaniment. Subtracting the float32 vocal estimate from the native original retains bandwidth and timing. Bleed, artifacts and model bias remain possible. Real vocals, commercial music, language coverage and perceptual isolation quality were not evaluated.
- Streamed sources use bounded reads. Each analysis input holds up to 527,360 model frames per channel plus a resampler margin. Each output uses 32-bit float WAV or RF64 in blocks of up to 65,536 frames. Native Blob backing and saved originals grow with duration. Allow eight bytes per native frame per channel for the pair or sixteen for the quartet, plus the original, the runtime and browser overhead. The preview targets 64 MiB of decoded estimates and reads larger estimates in pages. This excludes source Blobs, waveform previews, model arrays and inference memory.

- In four-part mode all four magnitude graphs contribute to each mask. The share above bin 1023 uses that channel and frame's mean mask. Three stems are reconstructed independently. Subtracting those three from the native input yields the remaining instruments, preserving the input's rate and high-frequency content. This residual policy makes a close sum possible even if isolation is poor.

## Four-part trial · 27 December 2026

A separate developer experiment used the pinned FP32 graphs with 12 generated nonmusical stereo calibration probes of 485,237 frames at 44.1 kHz. Each contained isolated and overlapping sections of a harmonic resonator, aperiodic noise bursts, a low sweep and a higher chirp with filtered noise. The experiment reconstructed all four spectra independently. A separate numerical test compared the production path against that independent reconstruction with controlled prediction tensors.

| Proxy | Median change in signal-to-error ratio over the mixture | Median solo leakage |
| --- | ---: | ---: |
| Harmonic resonator / vocals | +8.82 dB | −0.56 dB |
| Broadband transients / drums | +18.35 dB | −88.69 dB |
| Low sweep / bass | +31.75 dB | −88.57 dB |
| Higher sweep and noise / other | +9.32 dB | −8.98 dB |

The first column compares squared error against the known clean proxy in the mixed interval. The second measures energy in all three unwanted outputs relative to the clean proxy's solo interval. Values near zero in the leakage column mean much of the source escaped into other outputs. The largest absolute shift of a pulse peak was 22 samples. CPU reconstruction peak error remained below 7.14 × 10⁻⁸. These signals cannot establish perceptual quality, vocal intelligibility, real-instrument bleed or suitability for a musical remix. Controlled human listening and comparative workstation trials remain outstanding.

Headless Chrome 150 on Windows made four Hub requests and followed four scoped delivery redirects in 4.385 seconds including checks. The single-threaded CPU median was 3.275 seconds per 11.003 seconds of audio (0.298× duration) with 307,888,128 bytes of observed Wasm memory. One WebGPU-preferred run used 288 queue submissions, 1.761 seconds and 148,439,040 Wasm bytes. CPU fallback with the adapter hidden matched all four CPU output hashes on the same probe. Cancellation stopped the inference worker and a retry reused the tab's models. The page's observed backing storage was 314,909,992 bytes after verification and 7,242 bytes after release and an explicit collection. These figures exclude full GPU allocations and browser overhead. The 600 MiB working-memory suggestion is approximate. Longer recordings and playback may need considerably more.

The integrated 13.3-second test ran in Chrome and Edge, covering two model windows, unbroken preview switching, selection of only drums and bass, grouped insertion, undo, redo, a portable save and cancellation. Edge additionally verified all four archived estimates against the input at every sample, with peak reconstruction error below 1.69 × 10⁻⁸. Both browsers issued only four requests to the pinned files and four redirects to the expected repository delivery path. No picker or file download occurred before requesting a portable copy.

The separate 60-case production suite passed on Chrome, Edge, Chromium, Firefox and Windows Playwright WebKit. It covered the original two-source actions, preview, privacy, offline runtime caching, restricted connection policy, bad inputs and cancellation. The two-source tests used local verified weights, including intercepted responses. Four-source network tests were explicitly opt-in and ran separately in Chrome and Edge. The Windows WebKit preview test covered insertion and discard without live playback.

## Checks and measurements

The default tests simulate interruptions without downloading models. Set `MX_SPLEETER_DIR` to a directory containing the verified pair outside the repository to exercise the real models through the manual picker and intercepted download requests. The optional reference uses Python with NumPy and native ONNX Runtime. Device-loss testing requires working WebGPU.

```powershell
node --import tsx --test tests/separation*.test.ts tests/model-download.test.ts
npm run build
npx playwright test tests/e2e/separation*.spec.ts tests/e2e/model-download.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit
node scripts/separationProbe.mjs chromium firefox webkit
$env:MX_BROWSER_CHANNEL = 'chrome'
node scripts/separationProbe.mjs --gpu --lose
node scripts/separationProbe.mjs --root --mime-fallback
node scripts/separationBrowser.mjs --gpu --no-adapter
node scripts/separationBrowser.mjs --long --stream --profile
node scripts/separationBrowser.mjs --long --stream --profile --gpu
node scripts/separationBrowser.mjs --root --reference
node scripts/separationBrowser.mjs --reference --gpu
```

Numerical and domain tests cover transform phase, conversion, four-hour window indexing, overlap, residuals, bad outputs, streaming, cancellation and independent edits. Controlled masks isolate DSP behavior in unit tests. Positive browser tests use the exact pair above with generated nonmusical signals.

On 2026-12-26, three production UI cases passed in Chrome, Edge, Firefox and Windows Playwright WebKit. They covered invalid model selection, cancellation and retry, muted output, one-step undo and redo, reload, a full portable save and actual offline inference. An edited 44.1 kHz probe retained a 171-frame start and 66,150 native frames per channel. Summed decoded files differed from the original by at most 2.25e-8 full scale. This WebKit environment lacked live Web Audio playback.

| Independent numerical check                                   | Observed result                                                                                            |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Six tensor probes against ONNX Runtime 1.26.0                 | Peak error at most 2.08e-6 on single-threaded Wasm in Chromium 161, Firefox 162 and Playwright WebKit 27.2 |
| 67,103 stereo vocal frames against NumPy 2.4.4 and native ORT | Chrome Wasm peak error 3.99e-7, RMS 4.59e-8. Chrome WebGPU peak 1.17e-6, RMS 1.02e-7                       |
| Explicitly destroyed GPU device                               | CPU retry matched the probe reference within 2.08e-6                                                       |
| Incorrect Wasm MIME test                                      | ORT logged a streaming compile error, retried from an ArrayBuffer and matched the reference                |

The one-minute streamed benchmark used 2,880,037 stereo frames at 48 kHz with synthetic resonator pulses, independent seeded noise and coded impulses. Headless Chrome 150.0.7871.187 ran on Windows with Ryzen 9 3900X, 32 GiB RAM and isolation off. The adapter reported nonfallback NVIDIA Ampere. Timing starts in the worker and includes graph verification through final Blob assembly. It excludes subsequent editor decode, insertion and save.

| Execution                | Elapsed | Windows | Peak observed Wasm memory |
| ------------------------ | ------: | ------: | ------------------------: |
| Single-threaded CPU      | 15.19 s |       7 |         213,450,752 bytes |
| WebGPU with CPU fallback |  9.96 s |       7 |         148,176,896 bytes |

The GPU run submitted 204 observed command batches. A 14-second CPU run reached the same Wasm allocation as the one-minute run. These figures exclude GPU buffers, JavaScript objects, native Blobs and OS caches. The outputs recombined within 1.50e-8. Estimated voice squared error against the known synthetic resonator signal improved by 3.30 dB compared with the noisy input. That measurement applies only to this artificial fixture. Other workstation activity and power mode were uncontrolled.
## Opt-in four-part checks

The standalone worker preflight makes no model requests.

```powershell
node --import tsx tests/separation-four-browser.ts --offline
```

The following developer commands each request the four pinned models in memory. Run only when those downloads are wanted. Traces and video are disabled for the live browser test.

```powershell
node --import tsx tests/separation-four-browser.ts --online --gpu --suite
$env:MX_LIVE_FOUR='1'
npx playwright test tests/e2e/separation-four.spec.ts --project=chrome -g "verified live"
Remove-Item Env:MX_LIVE_FOUR
```
