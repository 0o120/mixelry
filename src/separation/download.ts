import { bytesToHex } from '@noble/hashes/utils.js'
import {
  FOUR,
  FOUR_DELIVERY,
  FOUR_URLS,
  fourRoles,
  MODEL_DELIVERY,
  MODEL_URLS,
  PAIR,
  pairRoles,
  type Role,
  type SetName,
} from './model'
export type DownloadProgress = { role: Role; received: number; checking: boolean }
type Progress = (value: DownloadProgress) => void
const STALL_MS = 45000

/** No media, project data, configurable hosts, filenames or secrets.
 * Keep one verified set in tab memory. Never publish a partial set. */
export async function downloadModels(
  signal: AbortSignal,
  progress: Progress,
  set: SetName = 'pair',
): Promise<ArrayBuffer[]> {
  signal.throwIfAborted()
  if (!globalThis.crypto?.subtle)
    throw Error('Model verification needs HTTPS or localhost. You can still choose local files.')
  if (set !== 'pair' && set !== 'four') throw Error('Unknown model selection.')
  const files: ArrayBuffer[] = []
  let prior = 0
  const models =
    set === 'four'
      ? fourRoles.map((role) => ({ role, url: FOUR_URLS[role], expected: FOUR[role] }))
      : pairRoles.map((role) => ({ role, url: MODEL_URLS[role], expected: PAIR[role] }))
  for (const model of models) {
    const data = await downloadOne({ ...model, set }, prior, signal, progress)
    files.push(data)
    prior += data.byteLength
  }
  signal.throwIfAborted()
  return files
}
type Download = { role: Role; set: SetName; url: string; expected: { size: number; digest: string } }
async function downloadOne(
  { role, set, url, expected }: Download,
  prior: number,
  signal: AbortSignal,
  progress: Progress,
) {
  signal.throwIfAborted()
  const delivery = set === 'four' ? FOUR_DELIVERY : MODEL_DELIVERY
  const local = set === 'four' ? 'choose all four files' : 'choose both files'
  const request = new AbortController()
  const cancel = () => request.abort()
  let timer: ReturnType<typeof setTimeout> | undefined
  function resetTimeout() {
    clearTimeout(timer)
    timer = setTimeout(cancel, STALL_MS)
  }
  const update = (count: number, checking = false) => progress({ role, received: prior + count, checking })
  const sizeError = 'Unexpected size for the ' + role + ' model. Please retry or ' + local + '.'
  signal.addEventListener('abort', cancel, { once: true })
  try {
    update(0)
    resetTimeout()
    let response: Response
    try {
      response = await fetch(url, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: request.signal,
      })
    } catch {
      throw Error('Could not reach Hugging Face. Check your connection or ' + local + '.')
    }
    if (response.status !== 200 || !response.body)
      throw Error(
        'Hugging Face could not provide the ' +
          role +
          ' model (HTTP ' +
          response.status +
          '). Try again later or ' +
          local +
          '.',
      )
    if (response.url !== url && !response.url.startsWith(delivery))
      throw Error('The model download moved to an unexpected address. Please ' + local + ' instead.')
    const length = response.headers.get('content-length')
    if (length !== null && Number(length) !== expected.size) throw Error(sizeError)

    const buffer = new ArrayBuffer(expected.size)
    const bytes = new Uint8Array(buffer)
    const reader = response.body.getReader()
    let used = 0
    let last = 0
    try {
      for (;;) {
        signal.throwIfAborted()
        const { done, value } = await reader.read().catch(() => {
          throw Error('The model download was interrupted. Please retry or ' + local + '.')
        })
        if (done) break
        if (!value.length) continue
        if (used + value.length > bytes.length) throw Error(sizeError)
        bytes.set(value, used)
        used += value.length
        const now = performance.now()
        if (now - last > 80) {
          update(used)
          last = now
        }
        resetTimeout()
      }
    } finally {
      clearTimeout(timer)
      reader.releaseLock()
    }
    signal.throwIfAborted()
    if (used !== expected.size) throw Error(sizeError)
    update(used, true)
    const hash = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)))
    signal.throwIfAborted()
    if (hash !== expected.digest)
      throw Error(
        'The ' + role + ' model failed its checksum. Nothing was installed. Please retry or ' + local + '.',
      )
    return buffer
  } catch (error) {
    signal.throwIfAborted()
    if (request.signal.aborted)
      throw Error('The model download timed out. Please retry or ' + local + '.', { cause: error })
    cancel()
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}
