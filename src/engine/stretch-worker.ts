import source from 'signalsmith-stretch?raw'
import type { PCM } from '../model'
import { compileStretch, processStretch, type StretchOptions } from './stretch-core'
import {
  printTogether,
  type FileCommand,
  type FileInput,
  type FileReport,
  type PageReader,
  type PageWriter,
} from './stretch-file'

let resumeRead: ((channels: Float32Array[]) => void) | undefined
let resumeWrite: ((page: ArrayBuffer) => void) | undefined
function report(message: FileReport, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer })
}
async function runFile(inputs: FileInput[]) {
  const readWindow = inputs.some((item) => item.stream)
    ? (await import('../media/stream')).readWindow
    : undefined
  const readers = inputs.map(({ stream }, take): PageReader => (start, end, reuse) => {
    if (stream && readWindow) return readWindow(stream, start, end, reuse)
    return new Promise((resolve) => {
      resumeRead = resolve
      report(
        { op: 'read', take, start, end, reuse },
        reuse?.map((plane) => plane.buffer),
      )
    })
  })
  const writers = inputs.map(
    (_, take): PageWriter =>
      (bytes) =>
        new Promise((resolve) => {
          resumeWrite = resolve
          report({ op: 'page', take, bytes }, [bytes.buffer])
        }),
  )
  let last = -1
  const sizes = await printTogether(source, inputs, readers, writers, {
    progress: (fraction) => {
      if (fraction - last >= 0.001 || fraction === 1) {
        report({ op: 'progress', fraction })
        last = fraction
      }
    },
  })
  report({ op: 'complete', sizes })
}

self.onmessage = (
  event: MessageEvent<{ pcm: PCM; options: StretchOptions } | FileCommand | { op: 'warm' }>,
) => {
  const data = event.data
  if ('op' in data) {
    if (data.op === 'warm') {
      compileStretch(source)
    } else if (data.op === 'samples') {
      resumeRead?.(data.channels)
      resumeRead = undefined
    } else if (data.op === 'reuse') {
      resumeWrite?.(data.buffer)
      resumeWrite = undefined
    } else
      void runFile(data.sources).catch((error) =>
        report({
          op: 'failed',
          message: error instanceof Error ? error.message : 'Could not print the stretch file.',
        }),
      )
    return
  }
  try {
    const result = processStretch(source, data.pcm, data.options, {
      progress: (fraction) => self.postMessage({ fraction }),
    })
    self.postMessage({ result }, { transfer: result.channels.map((c) => c.buffer) })
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : 'Could not process the stretch.' })
  }
}
