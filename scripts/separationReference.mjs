/** Optional independent numerical oracle. Requires Python, NumPy and the
 * native CPU ONNX Runtime only for this development measurement. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const oracle = String.raw`
import os,sys
import numpy as np
import onnxruntime as ort
sys.stderr.write("Independent NumPy "+np.__version__+" / ONNX Runtime "+ort.__version__+"\n")
x=np.frombuffer(sys.stdin.buffer.read(),dtype="<f4").reshape(-1,2).astype(np.float64)
frames=x.shape[0]
window=np.hanning(4097)[:-1]
hop=1024
padded=np.pad(x,((3*hop,4096),(0,0)))
blocks=np.lib.stride_tricks.sliding_window_view(padded,4096,axis=0)[::hop].transpose(1,0,2)
spec=np.fft.rfft(blocks*window,axis=2)
n=spec.shape[1]
magnitude=np.zeros((2,1,512,1024),np.float32)
magnitude[:,0,:n,:]=np.abs(spec[:,:,:1024])
def apply(role):
    cfg=ort.SessionOptions()
    cfg.intra_op_num_threads=1
    cfg.inter_op_num_threads=1
    path=os.path.join(os.environ["MX_SPLEETER_DIR"],role+".onnx")
    session=ort.InferenceSession(path,sess_options=cfg,providers=["CPUExecutionProvider"])
    return session.run(["y"],{"x":magnitude})[0][:,0,:n,:].astype(np.float64)**2
voice=apply("vocals")
back=apply("accompaniment")
ratio=(voice+5e-11)/(voice+back+1e-10)
spec[:,:,:1024]*=ratio
spec[:,:,1024:]=0
reconstructed=np.fft.irfft(spec,axis=2)*window
result=np.zeros_like(padded)
norm=np.zeros(len(result))
for j in range(n):
    start=j*hop
    result[start:start+4096]+=reconstructed[:,j,:].T
    norm[start:start+4096]+=window**2
region=slice(3*hop,3*hop+frames)
output=result[region]/norm[region,None]
sys.stdout.buffer.write(output.astype("<f4").tobytes())
`

export async function compareOracle(page, gpu) {
  const frames = 67103
  const raw = Buffer.alloc(frames * 8)
  let seed = 319
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < 2; c++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const noise = (seed / 2147483648 - 1) * 0.012
      const chirp = 0.1 * Math.sin(i * 0.012 + i * i * 0.000007)
      raw.writeFloatLE(chirp + noise + (i === 29417 + c ? 0.55 : 0), i * 8 + c * 4)
    }
  }
  const expected = execFileSync('python', ['-c', oracle], { input: raw, maxBuffer: 4 * 1024 ** 2 })
  const actual = Buffer.from(
    await page.evaluate(
      async ({ data, gpu }) => {
        const raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        const input = new Float32Array(raw.buffer)
        const channels = [0, 1].map((c) =>
          Float32Array.from({ length: input.length / 2 }, (_, i) => input[2 * i + c]),
        )
        const pair = [...document.querySelector('input').files]
        const result = await window.api.separateSource({ rate: 44100, channels }, pair, { gpu })
        const bytes = new Uint8Array(await result.vocals.slice(56).arrayBuffer())
        let str = ''
        for (let i = 0; i < bytes.length; i += 8192)
          str += String.fromCharCode(...bytes.subarray(i, i + 8192))
        return btoa(str)
      },
      { data: raw.toString('base64'), gpu },
    ),
    'base64',
  )
  assert.equal(expected.length, actual.length)
  assert.equal(actual.length, frames * 8)
  let peak = 0,
    energy = 0
  for (let i = 0; i < actual.length; i += 4) {
    const error = actual.readFloatLE(i) - expected.readFloatLE(i)
    peak = Math.max(peak, Math.abs(error))
    energy += error * error
  }
  const rms = Math.sqrt(energy / (frames * 2))
  console.log('Native reference comparison', { frames, peak, rms })
  assert.ok(peak < 2e-5 && rms < 2e-6)
}
