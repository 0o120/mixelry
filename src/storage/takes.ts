import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { PCM } from '../model'
import type { TakePlan } from '../takes'
import { waveHeader } from '../media/pcm'
import { all, prefix, read, result, transaction } from './db'
import { assertWriter } from './writer'
import { check, integer, MAX_PAYLOAD, record, safeId } from './validate'

export type TakeStart = {
  projectId: string
  trackId: string
  name: string
  start: number
  rate: number
  channels: number
  settings?: MediaTrackSettings
  /** Includes the exact optional channel / channelRight pair for each route. */
  placement?: Pick<TakePlan, 'offset' | 'routes' | 'loop' | 'punch'>
}

export type TakeTail = { frames: number; blocks: { offset: number; channels: Float32Array[] }[] }

export type TakeInfo = TakeStart & {
  id: string
  time: number
  /** Native input frames, including any gaps. */
  frames: number
  /** Number of native frames missing from the committed sequence. */
  gaps: number
}

type Take = { info: TakeInfo; blocks: number; owner: string }
type Packet = { offset: number; channels: Float32Array[]; hash: string }

function checksum(offset: number, channels: Float32Array[]) {
  const hash = sha256.create()
  hash.update(new TextEncoder().encode(offset + ':' + channels.length + ':'))
  for (const ch of channels) hash.update(new Uint8Array(ch.buffer, ch.byteOffset, ch.byteLength))
  return bytesToHex(hash.digest())
}

export function checkStart(data: TakeStart) {
  check(safeId(data.projectId) && safeId(data.trackId) && integer(data.start), 'take position')
  check(integer(data.rate, 1000, 768000) && integer(data.channels, 1, 32), 'take format')
  if (data.placement) {
    const { routes, offset, loop, punch } = data.placement
    check(integer(offset, -1e12) && Array.isArray(routes) && routes.length, 'take placement')
    for (const route of routes)
      check(
        record(route) &&
          safeId(route.id) &&
          (route.channel === undefined || integer(route.channel, 0, data.channels - 1)) &&
          (route.channelRight === undefined ||
            (route.channel !== undefined &&
              route.channelRight !== route.channel &&
              integer(route.channelRight, 0, data.channels - 1))),
        'take channel route',
      )
    for (const range of [loop, punch])
      if (range) check(integer(range.start) && integer(range.end, range.start + 1), 'take range')
  }
}

export async function startTake(data: TakeStart, owner: string) {
  checkStart(data)
  const info: TakeInfo = { ...data, id: crypto.randomUUID(), frames: 0, gaps: 0, time: Date.now() }
  await transaction(['takes', 'leases'], 'readwrite', async (tx) => {
    await assertWriter(tx, data.projectId, owner)
    tx.objectStore('takes').add({ info, owner, blocks: 0 } satisfies Take, info.id)
  })
  return info.id
}

function validBlock(channels: Float32Array[], expected: number) {
  return (
    Array.isArray(channels) &&
    channels.length === expected &&
    channels[0]?.length > 0 &&
    channels.every((ch) => ch instanceof Float32Array && ch.length === channels[0].length)
  )
}

/** The metadata and its numbered dry PCM block commit together. A killed
 * tab can lose in-flight work but cannot claim an uncommitted frame. */
export async function append(id: string, offset: number, channels: Float32Array[], owner: string) {
  check(safeId(id) && integer(offset), 'recording offset')
  const packet: Packet = { offset, channels, hash: checksum(offset, channels) }
  await transaction(['takes', 'takeChunks', 'leases'], 'readwrite', async (tx) => {
    const store = tx.objectStore('takes')
    const take = await result<Take | undefined>(store.get(id))
    if (!take || take.owner !== owner)
      throw new Error('Recording session was interrupted. Recover the saved portion.')
    const { info } = take
    await assertWriter(tx, info.projectId, owner)
    if (!validBlock(channels, info.channels)) throw new Error('The recording channel layout changed.')
    if (offset < info.frames) throw new Error('Overlapping recording blocks. Recovery is incomplete.')
    tx.objectStore('takeChunks').add(packet, [id, take.blocks])
    info.gaps += offset - info.frames
    info.frames = offset + channels[0].length
    take.blocks++
    store.put(take, id)
  })
}

export async function pending(projectId?: string) {
  const takes = await all<Take>('takes')
  return takes
    .map((take) => take.info)
    .filter((info) => info.frames && (!projectId || info.projectId === projectId))
    .sort((a, b) => b.time - a.time)
}

export async function takeInfo(id: string) {
  const take = await read<Take>('takes', id)
  if (!take) throw new Error('This recording is no longer available.')
  return take.info
}

async function scan(info: TakeInfo, accept: (offset: number, data: Float32Array[]) => void, tail?: TakeTail) {
  const blocks = tail?.blocks ?? []
  let i = 0
  let next = 0,
    stored = 0
  function emit(offset: number, data: Float32Array[]) {
    // A final transport block can be written while finish() is draining.
    // The stored overlap wins. Preserve any uncommitted samples beyond it.
    const skip = Math.max(0, next - offset)
    if (skip >= data[0].length) return
    accept(offset + skip, skip ? data.map((channel) => channel.subarray(skip)) : data)
    next = offset + data[0].length
    stored += data[0].length - skip
  }
  function fillBefore(offset: number) {
    while (i < blocks.length && blocks[i].offset < offset) {
      const block = blocks[i]
      const room = offset - block.offset
      if (room < block.channels[0].length) {
        emit(
          block.offset,
          block.channels.map((channel) => channel.subarray(0, room)),
        )
        break
      }
      emit(block.offset, block.channels)
      i++
    }
  }
  await transaction(
    ['takeChunks'],
    'readonly',
    (tx) =>
      new Promise<void>((resolve, reject) => {
        const cursor = tx.objectStore('takeChunks').openCursor(prefix(info.id))
        cursor.onerror = () => reject(cursor.error)
        cursor.onsuccess = () => {
          const row = cursor.result
          if (!row) {
            resolve()
            return
          }
          try {
            const packet: Packet = row.value ?? {}
            const { offset, channels: data } = packet
            if (
              integer(offset, next, info.frames) &&
              validBlock(data, info.channels) &&
              offset + data[0].length <= info.frames &&
              checksum(offset, data) === packet.hash
            ) {
              fillBefore(offset)
              emit(offset, data)
            }
            row.continue()
          } catch (error) {
            reject(error)
          }
        }
      }),
  )
  fillBefore(info.frames)
  if (!stored) throw new Error('No intact recording blocks were found.')
  info.gaps = info.frames - stored
}

export async function recover(id: string, start = 0, length?: number): Promise<{ info: TakeInfo; pcm: PCM }> {
  const info = await takeInfo(id)
  checkStart(info)
  const frames = length ?? info.frames - start
  check(integer(start) && integer(frames, 1) && start + frames <= info.frames, 'recording recovery range')
  if (frames * info.channels * 4 > 512 * 1024 ** 2) {
    throw new Error('This recording exceeds the 512 MiB editor buffer. Recover it in smaller ranges.')
  }
  const channels = Array.from({ length: info.channels }, () => new Float32Array(frames))
  await scan(info, (offset, data) => {
    const lo = Math.max(start, offset),
      hi = Math.min(start + frames, offset + data[0].length)
    if (lo < hi) {
      for (let c = 0; c < data.length; c++)
        channels[c].set(data[c].subarray(lo - offset, hi - offset), lo - start)
    }
  })
  return { info, pcm: { rate: info.rate, channels } }
}

/** Serialize directly from the numbered packet cursor. A composite Blob
 * keeps JS scratch space bounded independently of the take duration. */
export async function finalize(id: string, tail?: TakeTail) {
  const info = await takeInfo(id)
  checkStart(info)
  if (tail) {
    check(integer(tail.frames, info.frames), 'final recording frame count')
    let next = 0
    for (const block of tail.blocks) {
      check(
        integer(block.offset, next, tail.frames) && validBlock(block.channels, info.channels),
        'unwritten recording block',
      )
      next = block.offset + block.channels[0].length
      check(next <= tail.frames, 'unwritten recording range')
    }
    info.frames = tail.frames
  }
  const { channels, frames, rate } = info
  const size = channels * frames * 4
  check(integer(size, 4, MAX_PAYLOAD), 'recording size')
  const header = waveHeader({ channels, rate, frames, bits: 32 })
  const parts: Blob[] = [new Blob([header])]
  const stride = channels * 4
  const capacity = Math.floor(1024 ** 2 / stride)
  const bytes = new Uint8Array(capacity * stride),
    data = new DataView(bytes.buffer)
  let placed = 0,
    used = 0
  const flush = () => {
    if (used) parts.push(new Blob([bytes.subarray(0, used * stride)]))
    used = 0
  }
  function appendFrames(count: number, input?: Float32Array[]) {
    let source = 0
    while (source < count) {
      const n = Math.min(count - source, capacity - used)
      if (input) {
        let dest = used * stride
        for (let f = source; f < source + n; f++) {
          for (let c = 0; c < channels; c++) {
            data.setFloat32(dest, input[c][f], true)
            dest += 4
          }
        }
      } else bytes.fill(0, used * stride, (used + n) * stride)
      placed += n
      source += n
      used += n
      if (used === capacity) flush()
    }
  }
  await scan(
    info,
    (offset, packet) => {
      appendFrames(offset - placed)
      appendFrames(packet[0].length, packet)
    },
    tail,
  )
  appendFrames(frames - placed)
  flush()
  const blob = new Blob(parts, { type: 'audio/wav' })
  if (blob.size !== size + header.byteLength) throw new Error('Incomplete recording file.')
  return { info, blob }
}

export async function discard(id: string, projectId: string, owner: string) {
  check(safeId(id), 'recording ID')
  await transaction(['leases', 'takes', 'takeChunks'], 'readwrite', async (tx) => {
    await assertWriter(tx, projectId, owner)
    const takes = tx.objectStore('takes')
    const take = await result<Take | undefined>(takes.get(id))
    if (take?.info.projectId !== projectId)
      throw new Error('The recovered take belongs to a different project.')
    tx.objectStore('takeChunks').delete(prefix(id))
    takes.delete(id)
  })
}
