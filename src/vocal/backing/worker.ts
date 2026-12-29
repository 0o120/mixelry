import kernel from 'signalsmith-stretch?raw'
import { matchSyllables } from './align'
import { analyzePhrase, portion, type Analyzed } from './analysis'
import type { Reply, Request } from './processor'
import { renderVoice, type Result } from './resynthesis'
import { maxParts } from './state'

let lead: Analyzed | undefined, take: Analyzed | undefined
function post(data: Reply, transfer: Transferable[] = []) {
  self.postMessage(data, { transfer })
}
self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data
  let last = 0
  const job = {
    progress: (progress: number) => {
      const now = performance.now()
      if (now - last > 40 || progress >= 1) {
        last = now
        post({ progress })
      }
    },
  }
  try {
    if (request.op === 'scan') {
      lead = await analyzePhrase(request.lead, portion(job, 0, request.take ? 0.47 : 1))
      take = request.take ? await analyzePhrase(request.take, portion(job, 0.47, 0.94)) : undefined
      const report = take ? matchSyllables(lead.data.syllables, take.data.syllables) : undefined
      post({ analysis: { lead: lead.data, take: take?.data, report } })
      return
    }
    if (!lead) throw Error('Analyze a source phrase first.')
    const count = request.recipes.length
    if (!count || count > maxParts) throw Error('Render one to four voices at a time.')
    const result: Result[] = []
    let bytes = 0
    for (const [i, recipe] of request.recipes.entries()) {
      const part = await renderVoice(
        kernel,
        recipe,
        lead,
        recipe.take ? take : undefined,
        portion(job, i / count, (i + 1) / count),
      )
      bytes += part.pcm.channels.reduce((n, c) => n + c.byteLength, 0)
      if (bytes > 128 * 1024 ** 2)
        throw Error('Use fewer voices or a shorter selection to keep the render under 128 MiB.')
      result.push(part)
    }
    post(
      { result },
      result.flatMap((item) => item.pcm.channels.map((c) => c.buffer)),
    )
  } catch (e) {
    post({ error: e instanceof Error ? e.message : String(e) })
  }
}
