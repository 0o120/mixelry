import type { OutputWriter } from './encode'

type Part = { bytes: Uint8Array<ArrayBuffer>; pos: number }

function uint(value: number, length: number) {
  const out = new Uint8Array(length)
  for (let i = length - 1; i >= 0; i--) {
    out[i] = value % 256
    value = Math.floor(value / 256)
  }
  if (value !== 0) throw new Error('WebM size field overflow.')
  return out
}

function size(value: number, length: number) {
  if (value >= 2 ** (length * 7) - 1) throw new Error('WebM element exceeds reserved space.')
  return uint(value + 2 ** (length * 7), length)
}

function element(data: Uint8Array, offset: number) {
  const idBytes = Math.clz32(data[offset]) - 23
  if (idBytes > 4) throw new Error('Invalid WebM element.')
  let id = 0
  for (let i = 0; i < idBytes; i++) id = (id << 8) | data[offset + i]
  const pos = offset + idBytes
  const width = Math.clz32(data[pos]) - 23
  if (width > 6 || pos + width > data.length) throw new Error('Unsupported WebM element size.')
  let length = data[pos] & (255 >>> width)
  for (let i = 1; i < width; i++) length = length * 256 + data[pos + i]
  return { id, width, length, pos, data: pos + width, end: pos + width + length }
}

/** Only operates on the known shape emitted by our WebM muxer.
 * Hold the final cluster and cues, never all encoded audio. DiscardPadding
 * expresses sub-millisecond tail trimming in nanoseconds. */
export class WebmTiming {
  private prefix = new Uint8Array(4096)
  private cluster?: Part
  private suffix: Part[] = []
  private frames: number
  private encoded = 0
  private skip = 0
  private audioTrack: number

  constructor(frames: number, audioTrack = 1) {
    this.frames = frames
    this.audioTrack = audioTrack
  }

  packet(timestamp: number, duration: number) {
    if (!this.encoded) this.skip = Math.max(0, Math.round(-timestamp * 48000))
    this.encoded += Math.round(duration * 48000)
  }

  onCluster = (data: Uint8Array, pos: number) => {
    this.cluster = { bytes: data.slice(), pos }
    this.suffix = []
  }

  capture(data: Uint8Array, position: number) {
    if (position < this.prefix.length)
      this.prefix.set(data.subarray(0, this.prefix.length - position), position)
    if (!this.cluster) return
    const start = this.cluster.pos + this.cluster.bytes.length
    if (position + data.length > start) {
      const pos = Math.max(start, position)
      this.suffix.push({ pos, bytes: data.slice(pos - position) })
    }
  }

  async finish(write: OutputWriter) {
    const cluster = this.cluster
    const padding = this.encoded - this.frames - this.skip
    if (!cluster || padding < 0 || padding > 5760) throw new Error('Invalid WebM Opus padding.')
    const segment = element(this.prefix, element(this.prefix, 0).end)
    const seek = element(this.prefix, segment.data)
    const info = element(this.prefix, seek.end)
    if (segment.id !== 0x18538067 || seek.id !== 0x114d9b74 || info.id !== 0x1549a966)
      throw new Error('Unsupported WebM segment layout.')
    const duration = element(this.prefix, element(this.prefix, info.data).end)
    if (duration.id !== 0x4489 || duration.length !== 8) throw new Error('Missing WebM duration.')
    const time = new Uint8Array(8)
    new DataView(time.buffer).setFloat64(0, (this.frames + this.skip) / 48)
    await write(time, duration.data)
    if (!padding) return

    const header = element(cluster.bytes, 0)
    let last: ReturnType<typeof element> | undefined
    for (let i = header.data; i < header.end;) {
      const group = element(cluster.bytes, i)
      if (group.id === 0xa0) {
        const block = element(cluster.bytes, group.data)
        if (block.id === 0xa1 && cluster.bytes[block.data] === (128 | this.audioTrack)) last = group
      }
      i = group.end
    }
    if (header.id !== 0x1f43b675 || header.end !== cluster.bytes.length || !last)
      throw new Error('Missing final WebM block group.')
    const trim = new Uint8Array([0x75, 0xa2, 0x84, 0, 0, 0, 0])
    new DataView(trim.buffer).setInt32(3, Math.round((padding * 1e9) / 48000))
    const width = last.width + Number(last.length + trim.length >= 2 ** (7 * last.width) - 1)
    const added = trim.length + width - last.width
    const replacement = new Uint8Array(cluster.bytes.length + added)
    replacement.set(cluster.bytes.subarray(0, last.pos))
    replacement.set(size(header.length + added, header.width), header.pos)
    replacement.set(size(last.length + trim.length, width), last.pos)
    replacement.set(cluster.bytes.subarray(last.data, last.end), last.pos + width)
    replacement.set(trim, last.end + width - last.width)
    replacement.set(cluster.bytes.subarray(last.end), last.end + added)
    await write(replacement, cluster.pos)

    const cues = cluster.pos + cluster.bytes.length
    if (
      !this.suffix.length ||
      this.suffix[0].pos !== cues ||
      element(this.suffix[0].bytes, 0).id !== 0x1c53bb6b
    )
      throw new Error('Missing WebM seek table.')
    // Every cluster starts at the same offset as before, so the cue entries are
    // valid. Only the SeekHead pointer to the cues table moves.
    for (const part of this.suffix) await write(part.bytes, part.pos + added)
    let entry = element(this.prefix, seek.data)
    while (entry.end < seek.end) entry = element(this.prefix, entry.end)
    const id = element(this.prefix, entry.data)
    const position = element(this.prefix, id.end)
    if (
      id.id !== 0x53ab ||
      new DataView(this.prefix.buffer).getUint32(id.data) !== 0x1c53bb6b ||
      position.id !== 0x53ac
    )
      throw new Error('Missing WebM cue pointer.')
    await write(uint(cues + added - segment.data, position.length), position.data)
    await write(size(segment.length + added, segment.width), segment.pos)
  }
}
