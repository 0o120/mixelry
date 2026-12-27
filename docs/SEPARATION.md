# Source separation

**Separate source** estimates vocals and accompaniment from one mixed file. It processes the entire original behind a selected audio clip. **Export stems** renders tracks already in the arrangement.

## Using the estimator

1. Right-click a mono or stereo clip and choose **Separate source**. The same command is in **Analysis** next to the clip picker, in **Editor → Clip**, and in **Ctrl+K** under “stem separation”.
2. Choose **Download & separate**. The browser retrieves the two FP32 files directly from the [supported model release](https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems/tree/7001ba316a615cacddb3f9ef3ec416661a277e26), checks both files and starts processing. No file picker or manual loading is needed. Processing uses the CPU unless you select the WebGPU option first.
3. To stop the download, choose **Cancel download**, press Escape or close the dialog. Once processing begins, choose **Cancel** to discard the unfinished estimates. A failed or interrupted transfer cannot add tracks.
4. Mute the original and unmute the new vocals or accompaniment track to listen. Both start muted. Undo removes the insertion in one step. The printed audio travels with a portable project and needs no models for playback.
5. For additional clips in this tab, choose **Estimate sources**. **Forget models** releases the downloaded pair. Reloading or closing the tab also releases it. A new session needs another download or your own files.

To use files you already have permission to use, choose **Choose local files** and select both ONNX files together, then click **Estimate sources**. This path works without contacting Hugging Face. **Forget files** releases a successful manual selection.

Clips inherit native offsets, position, length, fades, clip gain, automation, speed, reverse and warp anchors. They have independent edit identities. The original track's inserts, fader, pan, sends, picture and take membership are omitted. Summing sources before channel processing can differ from a processed mix.

### Supported model

| Filename           |      Bytes | SHA-256                                                            |
| ------------------ | ---------: | ------------------------------------------------------------------ |
| vocals.onnx        | 39,318,336 | `bdc16ab6bf6117ddd4842c19e80e40e2be188fc555295064d424616b0224ac97` |
| accompaniment.onnx | 39,318,343 | `671ace17acd3720674a2bc14de32ac6292453dec20d9eb0ba4255d4ad8e3d8c0` |

The [sherpa-onnx conversion](https://github.com/k2-fsa/sherpa-onnx/tree/master/scripts/spleeter) traces these graphs to Deezer's Spleeter 2stems checkpoint. The [Spleeter paper](https://github.com/deezer/spleeter/blob/master/paper.md) describes code and models as MIT-licensed. The [current README](https://github.com/deezer/spleeter#license) explicitly discusses code licensing. Review rights for the intended material and use. No independent redistribution right for the conversion is asserted.

## Network and storage

The optional request transfers 78,636,679 bytes (about 75 MiB). It starts only on **Download & separate**. Hugging Face and its delivery service receive ordinary request information such as the IP address and model path. The requests contain no audio, user filenames, project details, account tokens or referrer. All inference runs locally. The app does not bundle, mirror or upload weights.

The production connection policy permits the pinned model URLs and their repository-specific delivery path. The downloader requests no HTTP caching and omits credentials. It reads each response into a bounded in-memory buffer, checks the length and SHA-256 digest and releases incomplete results. The worker verifies both inputs again before creating a session. mixelry keeps downloaded weights out of the project, backups, browser databases and offline cache. Browser and OS memory management are outside the application's control.

Downloads that stall for 45 seconds stop. If the network blocks a source, the host changes its delivery location, or a checksum differs, retry or use the local file picker. FP16, INT8, arbitrary ONNX graphs and four- or five-source variants are unsupported.

## Implementation and limits

- [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html) and onnxruntime-common 1.31.1 run in a dedicated worker with one Wasm thread and isolation off. [WebGPU](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html) can use CPU kernels. Missing adapters, setup errors, device loss and failed GPU predictions cause CPU retry at the current model window. A process crash or out-of-memory failure still requires a fresh job.
- The default offline shell excludes the separation worker and `ort-wasm-simd-threaded.asyncify` binary. Together they occupied 28,888,783 bytes in the measured build. To work disconnected, choose **Offline runtime → Cache for offline use**, reopen the studio and supply the model files again. Removing the optional runtime leaves the studio installed. Check its status after updating.
- Input rates span 8–192 kHz. Absolute-position resampling uses the engine's bandlimited kernel bank. The graphs carry a historical `41000` metadata string. This adapter follows [Deezer's 44,100 Hz settings](https://github.com/deezer/spleeter/blob/master/spleeter/resources/2stems.json) and the [converter's inference reference](https://github.com/k2-fsa/sherpa-onnx/blob/master/scripts/spleeter/separate_onnx.py).
- The model consumes stereo magnitudes with tensor shape `[2,1,512,1024]`. Mono input feeds both channels. A periodic Hann window spans 4,096 samples with a 1,024-sample hop. A regularized ratio of the two squared predictions masks original complex bins. Inverse FFT and weighted overlap-add reconstruct voice. Neighboring windows share 128 hops. Three provide transform context and a complementary raised-cosine blend joins the remaining 125. Native frame positions fix every write boundary.
- Frequencies at and above 11,025 Hz remain in accompaniment. Subtracting the float32 vocal estimate from the native original retains bandwidth and timing. Bleed, artifacts and model bias remain possible. Real vocals, commercial music, language coverage and perceptual isolation quality were not evaluated.
- Streamed sources use bounded reads. Each analysis input holds up to 527,360 model frames per channel plus a resampler margin. Each output uses 32-bit float WAV or RF64 in blocks of up to 65,536 frames. Native Blob backing and saved originals grow with duration. Allow about eight bytes per input frame per channel for the two files, plus runtime and browser overhead.

## Checks and measurements

The default tests simulate interruptions without downloading models. Set `MX_SPLEETER_DIR` to a directory containing the verified pair outside the repository to exercise the real models through the manual picker and intercepted download requests. The optional reference uses Python with NumPy and native ONNX Runtime. Device-loss testing requires working WebGPU.

```powershell
npx tsx --test tests/separation.test.ts tests/model-download.test.ts
npm run build
npx playwright test tests/e2e/separation.spec.ts tests/e2e/model-download.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit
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

Eight numerical and domain tests cover transform phase, conversion, four-hour window indexing, overlap, residuals, bad outputs, streaming, cancellation and independent edits. Controlled masks isolate DSP behavior in unit tests. Positive browser tests use the exact pair above with generated nonmusical signals.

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
