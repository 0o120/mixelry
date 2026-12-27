/** Developer-only integrity check. No network and no project media. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

export const sha256 = (input: Uint8Array | string) => createHash('sha256').update(input).digest('hex')
const known: Record<string, string> = {
  lame: '8cdb32adfc0fbf02bf530e1510c26d8f461d00ab763b76aa04e9df8db8563f6f',
  flac: '0f1275da2fa046d33d4e3cabeea7054b418c4f7faa699404e8a3658158f87357',
  vorbis: 'cd1f50349e58e650e33e3f0b850a785ed612c4abaa4756e520e50b2583cf07ed',
  puff: 'e55e803264dc0f2eb2823141893387f14097dc1f11dc771066aa57abc1271d1f',
  mpg123: 'f0e9e8848367320ccb757e4092f0d6809668cfe38f43139d47b447151d7dff6b',
}

export async function codecFingerprint() {
  const measurements: { name: string; bytes: number; sha256: string }[] = []
  function check(name: string, source: BufferSource) {
    const data = ArrayBuffer.isView(source)
      ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
      : new Uint8Array(source)
    const digest = sha256(data)
    assert.ok(WebAssembly.validate(data), 'Invalid WebAssembly for ' + name)
    assert.equal(
      digest,
      known[name],
      'New native code in ' + name + '. Recheck provenance before accepting it.',
    )
    measurements.push({ name, bytes: data.length, sha256: digest })
  }
  const wasm = WebAssembly
  const originalInstantiate = wasm.instantiate,
    originalCompile = wasm.compile
  let active = ''
  const host = globalThis as typeof globalThis & { exports?: { default?: () => Promise<unknown> } }
  const old = host.exports
  try {
    wasm.instantiate = new Proxy(originalInstantiate, {
      apply(target, owner, args) {
        if (!(args[0] instanceof wasm.Module)) check(active, args[0])
        return Reflect.apply(target, owner, args)
      },
    })
    wasm.compile = new Proxy(originalCompile, {
      apply(target, owner, args) {
        check(active === 'mpg123' && args[0].byteLength < 10000 ? 'puff' : active, args[0])
        return Reflect.apply(target, owner, args)
      },
    })
    for (const [pkg, name] of [
      ['mp3', 'lame'],
      ['flac', 'flac'],
    ]) {
      active = name
      const base = resolve('node_modules', '@mediabunny', pkg + '-encoder')
      const readme = await readFile(resolve(base, 'README.md'), 'utf8')
      assert.ok(readme.includes(known[name]))
      // Upstream's dist/modules/build JS uses import.meta.url and exports.default
      // together. Provide the expected CommonJS object to the Node ESM loader.
      host.exports = {}
      const glue = await import(pathToFileURL(resolve(base, 'dist/modules/build', name + '.js')).href)
      const create = host.exports.default ?? glue.default?.default ?? glue.default
      assert.equal(typeof create, 'function')
      await create()
    }
    active = 'mpg123'
    const { MPEGDecoder } = await import('mpg123-decoder')
    const decoder = new MPEGDecoder()
    await decoder.ready
    decoder.free()
  } finally {
    wasm.instantiate = originalInstantiate
    wasm.compile = originalCompile
    if (old === undefined) delete host.exports
    else host.exports = old
  }
  const encoded = await readFile('node_modules/@audio/encode-ogg/ogg-encode.js', 'utf8')
  const url = encoded.match(/data:application\/wasm;base64,([A-Za-z0-9+/=]+)/)
  assert.ok(url)
  check('vorbis', Uint8Array.from(Buffer.from(url[1], 'base64')))
  assert.deepEqual(measurements.map((m) => m.name).sort(), Object.keys(known).sort())
  return measurements
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  console.log(JSON.stringify(await codecFingerprint(), null, 2))
