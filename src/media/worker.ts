import { decodeFile, encodeRecording } from './decode'
import { hashBlob } from '../storage/hash'
import type { OutputWriter } from './encode'
import type { Request, Result, WorkerMessage } from './types'

function send(data: WorkerMessage, transfer: Transferable[] = []) {
  self.postMessage(data, { transfer })
}

function directWriter(port: MessagePort): OutputWriter {
  return (data, position) =>
    new Promise<void>((resolve, reject) => {
      // The codec can retain its own header buffers, so transfer a private copy.
      const bytes = data.slice()
      port.onmessage = (event: MessageEvent<string | null>) => {
        if (event.data === null) resolve()
        else reject(new Error(event.data))
      }
      port.onmessageerror = () => reject(new Error('Audio output writer disconnected.'))
      port.postMessage({ position, bytes }, [bytes.buffer])
    })
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data
  let last = -Infinity
  const job = {
    progress(fraction: number) {
      const now = performance.now()
      if (fraction < 1 && now - last < 60) return
      last = now
      send({ type: 'progress', fraction })
    },
  }
  try {
    let value: Result
    if (request.op === 'portablePrint') {
      return send({
        type: 'result',
        value: await (await import('../portable-print/render')).renderPrints(request, job),
      })
    }
    if (request.op === 'batchInputs') {
      return send({
        type: 'result',
        value: (await import('./batch/inputs')).batchInputs(request.song, request.files),
      })
    }
    if (request.op === 'batchVerify') {
      return send({
        type: 'result',
        value: await (await import('./batch/verify')).verifyBatch(request.files, job),
      })
    }
    if (request.op === 'batchHash') {
      return send({
        type: 'result',
        value: await hashBlob(request.file, job),
      })
    }
    if (request.op === 'markers') {
      const { renderMarkers } = await import('./markers')
      value = await renderMarkers(request, job, request.port ? directWriter(request.port) : undefined)
    } else if (request.op === 'fontList') {
      value = await (await import('./packs/sf2')).listFont(request.file)
    } else if (request.op === 'fontPreset') {
      value = await (await import('./packs/sf2')).importFont(request.file, request.index, job)
    } else if (request.op === 'sfz') {
      value = await (await import('./packs/sfz')).importSfz(request.file, request.samples, job)
    } else if (request.op === 'pack') {
      value = await (await import('./packs/archive')).importPack(request.file, job)
    } else if (request.op === 'packExport') {
      value = await (await import('./packs/archive')).exportPack(request.pack, job)
    } else if (request.op === 'videoCapabilities') {
      const { probeVideo } = await import('./video/encode')
      value = await probeVideo(request.config)
    } else if (request.op === 'movie') {
      const { exportVideo } = await import('./video/encode')
      value = await exportVideo(request, job, request.port ? directWriter(request.port) : undefined)
    } else if (request.op === 'capabilities') {
      const { probe } = await import('./probe')
      value = await probe(request.config)
    } else if (request.op === 'decode') {
      value = await decodeFile(request.file, request.name, job, request.temporary, request.verifiedId)
    } else if (request.op === 'recording') {
      value = await encodeRecording(request.pcm, request.name, job)
    } else if (request.op === 'write') {
      const { renderTo } = await import('./render')
      value = await renderTo(request.song, request.sources, request.options, directWriter(request.port), job)
    } else if (request.op === 'measure') {
      const { renderTo } = await import('./render')
      value = await renderTo(request.song, request.sources, request.options, undefined, job)
    } else {
      const { renderFile } = await import('./render')
      value = await renderFile(request.song, request.sources, request.options, job)
    }
    const outputs = 'pcm' in value ? [value] : 'files' in value ? value.files : []
    const buffers = outputs.flatMap((file) =>
      [...file.pcm.channels, ...(file.paging?.peaks ?? [])].map((channel) => channel.buffer as ArrayBuffer),
    )
    send({ type: 'result', value }, [...new Set(buffers)])
  } catch (error) {
    const { name, message } = error instanceof Error ? error : new Error(String(error))
    send({ type: 'error', name, message })
  }
}
