import { strict as assert } from 'node:assert'
import test from 'node:test'
import { downloadModels } from '../src/separation/download'
import { MODEL_DELIVERY, MODEL_URLS, PAIR, selectModels } from '../src/separation/model'

const ignore = () => {}
const run = () => downloadModels(new AbortController().signal, ignore)
const fake = (body: BodyInit, options: ResponseInit = {}, url: string = MODEL_URLS.vocals) =>
  Object.defineProperty(new Response(body, options), 'url', { value: url })

test('download uses the fixed revision without credentials, referrer or HTTP cache', async (t) => {
  const get = t.mock.method(globalThis, 'fetch', () => fake('no', { status: 429 }))
  await assert.rejects(run, /HTTP 429/)
  assert.equal(get.mock.callCount(), 1)
  const [url, options] = get.mock.calls[0].arguments as [string, RequestInit]
  assert.equal(
    url,
    'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems/resolve/7001ba316a615cacddb3f9ef3ec416661a277e26/vocals.onnx',
  )
  assert.equal(options.method ?? 'GET', 'GET')
  assert.equal(options.body, undefined)
  assert.equal(options.credentials, 'omit')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.mode, 'cors')
  assert.equal(options.referrerPolicy, 'no-referrer')
  assert.equal(options.headers, undefined)
})

test('unexpected URLs, incomplete responses and false lengths are refused before inference', async (t) => {
  const responses = [
    fake('x', {}, 'https://other.example/weights'),
    fake('x', { status: 206 }),
    fake('x', { headers: { 'content-length': String(PAIR.vocals.size + 1) } }),
    fake('short', {}, MODEL_DELIVERY + 'blob'),
    fake(
      new ReadableStream({
        start(c) {
          c.error(Error('broken stream'))
        },
      }),
    ),
  ]
  const f = t.mock.method(globalThis, 'fetch', () => responses.shift())
  for (const match of [/unexpected address/, /HTTP 206/, /Unexpected size/, /Unexpected size/, /interrupted/])
    await assert.rejects(run, match)
  assert.equal(f.mock.callCount(), 5)
})

test('the byte limit is enforced while streaming and a corrupt first file stops the pair', async (t) => {
  const zeros = new Uint8Array(256 * 1024)
  let oversize = 1
  const f = t.mock.method(globalThis, 'fetch', () => {
    let remaining = PAIR.vocals.size + oversize
    return fake(
      new ReadableStream({
        pull(controller) {
          if (remaining === 0) return controller.close()
          const block = zeros.subarray(0, remaining)
          remaining -= block.length
          controller.enqueue(block)
        },
      }),
    )
  })
  await assert.rejects(run, /Unexpected size/)
  oversize = 0
  const events: number[] = []
  await assert.rejects(
    downloadModels(new AbortController().signal, (p) => {
      assert.equal(p.role, 'vocals')
      events.push(p.received)
    }),
    /failed its checksum/,
  )
  assert.equal(events[0], 0)
  assert.equal(events.at(-1), PAIR.vocals.size)
  assert.equal(f.mock.callCount(), 2)
})

function stalled(_url: string, options: RequestInit) {
  return new Promise((_resolve, reject) => {
    options.signal!.addEventListener('abort', () => reject(options.signal!.reason), { once: true })
  })
}

test('abort stops a pending request and never starts a second model', async (t) => {
  const f = t.mock.method(globalThis, 'fetch', stalled)
  const controller = new AbortController()
  const task = downloadModels(controller.signal, ignore)
  controller.abort()
  await assert.rejects(task, { name: 'AbortError' })
  await assert.rejects(downloadModels(controller.signal, ignore), { name: 'AbortError' })
  assert.equal(f.mock.callCount(), 1)
})

test('an idle connection times out and offers local files', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.mock.method(globalThis, 'fetch', stalled)
  const task = run()
  t.mock.timers.tick(45_001)
  await assert.rejects(task, /timed out.*choose both files/)
})

test('in-memory models are matched by role, irrespective of order', () => {
  const v = new ArrayBuffer(PAIR.vocals.size)
  const a = new ArrayBuffer(PAIR.accompaniment.size)
  assert.equal(selectModels([a, v]).vocals, v)
  assert.equal(selectModels([a, v]).accompaniment, a)
  assert.throws(() => selectModels([v, v]), /FP32/)
})
