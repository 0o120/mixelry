/** Closed, opt-in compatibility lab. The user supplies both the exact
 * reviewed guest and one exact effect build, outside project loading.
 * No persisted path, URL, or executable input is accepted. */
export const runtimeDigest = '6cc5c73505a5582979c0c31fd23e1659b554009d58bd23d1d231f16f3ed3a276'
export const runtimeSize = 98802699
export const effectDigest = 'a127c8b16d195b1df552decb7a9a2faf89583f8f57ce00525addaa1cc7385031'
export const effectZip = '3db3ef447657acb6739a6e4a067475dfb56697c42d40cbe3e1e0a2b8b0add314'
export const modulePath = 'OpenUtility.vst3/Contents/x86_64-win/OpenUtility.vst3'
export const id = 'open-utility-win64-050'
export const maxSeconds = 60
export const maxPasses = 128
export const parameters = [
  3165055, 110749, 1348743282, 113126854, 870520734, 1221999973, 3357411, 685492497, 1170633140, 3543443,
  2019985453, 391179398, 3363353,
]

async function digest(buffer: ArrayBuffer) {
  const data = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, '0')).join('')
}
export async function readKit(file: Blob) {
  if (!(file instanceof Blob) || file.size !== runtimeSize)
    throw Error('Select the matching mixelry-x64.mxvm lab runtime.')
  const data = await file.arrayBuffer()
  if ((await digest(data)) !== runtimeDigest)
    throw Error('This runtime does not match the reviewed lab build. Nothing started.')
  const header = new DataView(data)
  if (new TextDecoder().decode(new Uint8Array(data, 0, 8)) !== 'MXGUEST1') throw Error('Invalid guest kit.')
  const parts: ArrayBuffer[] = []
  let offset = 32
  for (let i = 0; i < 6; i++) {
    const size = header.getUint32(8 + i * 4, true)
    if (!size || offset + size > data.byteLength) throw Error('Incomplete guest kit.')
    parts.push(data.slice(offset, offset + size))
    offset += size
  }
  if (offset !== data.byteLength) throw Error('Unexpected guest resource.')
  return parts
}
export async function readDevice(file: Blob) {
  const bad =
    'Choose Open Utility 0.5.0 for Windows x64, either the original plug-in ZIP or the inner .vst3 file.'
  if (!(file instanceof Blob) || ![6220020, 7137280].includes(file.size)) throw Error(bad)
  const bytes = await file.arrayBuffer()
  const sum = await digest(bytes)
  if (sum === effectDigest) return new Uint8Array(bytes)
  if (sum !== effectZip) throw Error(bad)
  const { ZipReader, BlobReader, Uint8ArrayWriter } = await import('@zip.js/zip.js/lib/zip-core-native.js')
  const zip = new ZipReader(new BlobReader(new Blob([bytes])), { useWebWorkers: false })
  try {
    const entry = (await zip.getEntries()).find((e) => e.filename === modulePath)
    if (!entry || entry.directory || entry.encrypted || entry.uncompressedSize !== 7137280) throw Error(bad)
    const extracted = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })
    const unpacked = new Uint8Array(extracted)
    if ((await digest(unpacked.buffer)) !== effectDigest) throw Error(bad)
    return unpacked
  } finally {
    await zip.close()
  }
}
