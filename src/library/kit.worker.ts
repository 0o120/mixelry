import { assembleKit } from './build-kit'
import { synthesizeFile } from './kit-pcm'
import type { Hit, Recipe } from './banks'

self.onmessage = async (event: MessageEvent<Recipe>) => {
  try {
    let last = -Infinity
    const waiting: Hit[] = []
    function send() {
      if (!waiting.length) return
      const hits = waiting.splice(0)
      const transfer = hits.flatMap((hit) => hit.file.pcm.channels.map((data) => data.buffer))
      self.postMessage({ hits }, { transfer })
    }
    const bank = await assembleKit(
      event.data,
      synthesizeFile,
      {
        progress: (value) => {
          const now = performance.now()
          if (value < 1 && now - last < 33) return
          last = now
          self.postMessage({ progress: value })
        },
      },
      (hit) => {
        waiting.push(hit)
        if (hit.strike !== 'Soft' && (waiting.length >= 4 || hit.pitch === 36)) send()
      },
    )
    send()
    self.postMessage({ bytes: bank.bytes, pcmBytes: bank.pcmBytes })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not prepare percussion samples.' })
  }
}
