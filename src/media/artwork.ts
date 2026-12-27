import { code } from './common'

export const COVER_LIMIT = 4 * 1024 * 1024

function jpegSize(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  let p = 2
  while (p + 9 <= data.length && data[p] === 0xff) {
    while (p < data.length && data[p] === 0xff) p++
    const marker = data[p++]
    if (marker === 0xda || marker === 0xd9 || p + 8 > data.length) break
    if (marker >= 0xd0 && marker <= 0xd8) continue
    const size = view.getUint16(p)
    if (size < 2 || p + size > data.length) break
    if (size >= 8 && [0xc0, 0xc1, 0xc2].includes(marker))
      return [view.getUint16(p + 5), view.getUint16(p + 3)]
    p += size
  }
}

/** Embed only a bounded, self-contained user file. Never follow image URLs. */
export async function coverImage(file: Blob) {
  if (file.size > COVER_LIMIT) throw new Error('Cover art exceeds 4 MiB. Choose a smaller PNG or JPEG.')
  const data = new Uint8Array(await file.arrayBuffer())
  const view = new DataView(data.buffer)
  let dimensions: number[] | undefined
  let mimeType = 'image/jpeg'
  if (
    data.length >= 33 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    code(data, 12) === 'IHDR' &&
    code(data, data.length - 8) === 'IEND'
  ) {
    dimensions = [view.getUint32(16), view.getUint32(20)]
    mimeType = 'image/png'
  } else if (
    data.length >= 16 &&
    view.getUint16(0) === 0xffd8 &&
    view.getUint16(data.length - 2) === 0xffd9
  ) {
    dimensions = jpegSize(data)
  }
  if (!dimensions) throw new Error('Cover art must be a complete PNG or JPEG.')
  const [width, height] = dimensions
  if (!width || !height || width * height > 16777216)
    throw new Error('Cover art needs valid dimensions up to 16 megapixels.')
  if (typeof createImageBitmap === 'function') {
    const image = await createImageBitmap(new Blob([data], { type: mimeType }))
    image.close()
  }
  return { data, mimeType, kind: 'coverFront' as const }
}
