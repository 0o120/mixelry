import { execute, type Reply, type Request, type Cancel } from './operations'
import type { PCM } from '../model'

const scope = self as unknown as DedicatedWorkerGlobalScope

async function run(request: Request, signal: AbortSignal) {
  const { id } = request
  function send(reply: Reply, transfer: Transferable[] = []) {
    scope.postMessage(reply, transfer)
  }
  try {
    const result = await execute(request, {
      signal,
      progress: (progress) => send({ version: 1, id, progress }),
    })
    const transfer =
      request.op === 'recover'
        ? (result as { pcm: PCM }).pcm.channels.map((ch) => ch.buffer as ArrayBuffer)
        : []
    send({ version: 1, id, result }, transfer)
  } catch (error) {
    send({
      version: 1,
      id,
      name: error instanceof Error ? error.name : 'Error',
      error: error instanceof Error ? error.message : 'Storage operation failed.',
    })
  }
}

// Preserve packet order and keep at most one unsealed save per worker.
let tail = Promise.resolve()
const jobs = new Map<number, AbortController>()
scope.onmessage = (message: MessageEvent<Request | Cancel>) => {
  const request = message.data
  if ('cancel' in request) {
    jobs.get(request.id)?.abort()
    return
  }
  const controller = new AbortController()
  jobs.set(request.id, controller)
  tail = tail.then(() => run(request, controller.signal)).finally(() => jobs.delete(request.id))
}
