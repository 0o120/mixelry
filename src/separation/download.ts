import { bytesToHex } from '@noble/hashes/utils.js'
import { MODEL_DELIVERY, MODEL_URLS, PAIR, type Role } from './model'

export type DownloadProgress = { role: Role; received: number; checking: boolean }
type Progress = (value: DownloadProgress) => void
const STALL_MS = 45000

/** No input media, project data, configurable hosts, filenames or secrets.
 * Keep the two arrays in memory only. A retry always starts a new pair. */
export async function downloadModels(signal: AbortSignal, progress: Progress): Promise<ArrayBuffer[]> {
  signal.throwIfAborted()
  if (!globalThis.crypto?.subtle)
    throw Error('Model verification needs HTTPS or localhost. You can still choose local files.')
  const vocals = await downloadOne('vocals', 0, signal, progress)
  const accompaniment = await downloadOne('accompaniment', PAIR.vocals.size, signal, progress)
  signal.throwIfAborted()
  return [vocals, accompaniment]
}

async function downloadOne(role: Role, prior: number, signal: AbortSignal, progress: Progress) {
  signal.throwIfAborted()
  const url = MODEL_URLS[role]
  const expected = PAIR[role]
  const request = new AbortController()
  const cancel = () => request.abort()
  let timer: ReturnType<typeof setTimeout> | undefined
  function resetTimeout() {
    clearTimeout(timer)
    timer = setTimeout(cancel, STALL_MS)
  }
  const update = (count: number, checking = false) => progress({ role, received: prior + count, checking })
  const sizeError = 'Unexpected size for the ' + role + ' model. Please retry or choose both files.'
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
      throw Error('Could not reach Hugging Face. Check your connection or choose both files.')
    }
    if (response.status !== 200 || !response.body)
      throw Error(
        'Hugging Face could not provide the ' +
          role +
          ' model (HTTP ' +
          response.status +
          '). Try again later or choose both files.',
      )
    if (response.url !== url && !response.url.startsWith(MODEL_DELIVERY))
      throw Error('The model download moved to an unexpected address. Choose both files instead.')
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
          throw Error('The model download was interrupted. Please retry or choose both files.')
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
        'The ' +
          role +
          ' model failed its checksum. Nothing was installed. Please retry or choose both files.',
      )
    return buffer
  } catch (error) {
    signal.throwIfAborted()
    if (request.signal.aborted)
      throw Error('The model download timed out. Please retry or choose both files.', { cause: error })
    cancel()
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}
