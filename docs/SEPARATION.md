# Source separation

**Separate source** estimates vocals and accompaniment from one mixed file. It processes the entire original behind a selected audio clip. **Export stems** renders tracks already in the arrangement.

## Using the estimator

1. Obtain both FP32 files from the [supported model release](https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems/tree/7001ba316a615cacddb3f9ef3ec416661a277e26) if you have permission to use them. No weights ship with mixelry.
2. Select one mono or stereo clip. In the clip editor, context menu or command palette, choose **Separate source**. Select both ONNX files at once. The app verifies the precise byte sizes and SHA-256 checksums before creating either inference session.
3. Use the CPU default or request WebGPU. Choose **Estimate sources**. Canceling stops the worker and discards partial results. Both outputs must decode with the original dimensions before insertion.
4. Two new tracks begin muted. Mute the original and unmute the estimates to audition. Undo removes the insertion in one step. The printed files travel with a portable project. Playing them back requires no weights.

Clips inherit native offsets, position, length, fades, clip gain, automation, speed, reverse and warp anchors. They have independent edit identities. The original track's inserts, fader, pan, sends, picture and take membership are omitted. Summing sources before channel processing can differ from a processed mix.

### Supported model

| Filename           |      Bytes | SHA-256                                                            |
| ------------------ | ---------: | ------------------------------------------------------------------ |
| vocals.onnx        | 39,318,336 | `bdc16ab6bf6117ddd4842c19e80e40e2be188fc555295064d424616b0224ac97` |
| accompaniment.onnx | 39,318,343 | `671ace17acd3720674a2bc14de32ac6292453dec20d9eb0ba4255d4ad8e3d8c0` |

The [sherpa-onnx conversion](https://github.com/k2-fsa/sherpa-onnx/tree/master/scripts/spleeter) traces these graphs to Deezer's Spleeter 2stems checkpoint. The [Spleeter paper](https://github.com/deezer/spleeter/blob/master/paper.md) describes code and models as MIT-licensed. The [current README](https://github.com/deezer/spleeter#license) explicitly discusses code licensing. Review rights for the intended material and use. No independent redistribution right for the conversion is asserted.

The 78,636,679-byte pair comes from user-selected Files. After success a tab can reuse those references. **Forget files** releases the selection. Each job verifies the bytes again. FP16, INT8, arbitrary ONNX graphs and four- or five-source variants are unsupported. The app never downloads weights or sends model files, audio, filenames or metadata to a service.

## Implementation and limits

- [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html) and onnxruntime-common 1.31.1 run in a dedicated worker with one Wasm thread and isolation off. [WebGPU](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html) can use CPU kernels. Missing adapters, setup errors, device loss and failed GPU predictions cause CPU retry at the current model window. A process crash or out-of-memory failure still requires a fresh job.
- The default offline shell excludes the separation worker and `ort-wasm-simd-threaded.asyncify` binary. Together they occupied 28,888,783 bytes in the measured build. To work disconnected, choose **Offline runtime → Cache for offline use**, reopen the studio and supply the model files again. Removing the optional runtime leaves the studio installed. Check its status after updating.
- Input rates span 8–192 kHz. Absolute-position resampling uses the engine's bandlimited kernel bank. The graphs carry a historical `41000` metadata string. This adapter follows [Deezer's 44,100 Hz settings](https://github.com/deezer/spleeter/blob/master/spleeter/resources/2stems.json) and the [converter's inference reference](https://github.com/k2-fsa/sherpa-onnx/blob/master/scripts/spleeter/separate_onnx.py).
- The model consumes stereo magnitudes with tensor shape `[2,1,512,1024]`. Mono input feeds both channels. A periodic Hann window spans 4,096 samples with a 1,024-sample hop. A regularized ratio of the two squared predictions masks original complex bins. Inverse FFT and weighted overlap-add reconstruct voice. Neighboring windows share 128 hops. Three provide transform context and a complementary raised-cosine blend joins the remaining 125. Native frame positions fix every write boundary.
- Frequencies at and above 11,025 Hz remain in accompaniment. Subtracting the float32 vocal estimate from the native original retains bandwidth and timing. Bleed, artifacts and model bias remain possible. Real vocals, commercial music, language coverage and perceptual isolation quality were not evaluated.
- Streamed sources use bounded reads. Each analysis input holds up to 527,360 model frames per channel plus a resampler margin. Each output uses 32-bit float WAV or RF64 in blocks of up to 65,536 frames. Native Blob backing and saved originals grow with duration. Allow about eight bytes per input frame per channel for the two files, plus runtime and browser overhead.

## Checks and measurements

Standard tests and the incorrect-weight browser case need no model files. For real inference, set the process environment variable `MX_SPLEETER_DIR` to the directory containing the verified pair outside the repository. The optional reference uses Python with NumPy and native ONNX Runtime. Device-loss testing requires working WebGPU.

```powershell
npx tsx --test tests/separation.test.ts
npm run build
npx playwright test tests/e2e/separation.spec.ts --project=chrome --project=msedge --project=firefox --project=webkit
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
