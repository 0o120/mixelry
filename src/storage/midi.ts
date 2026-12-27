import { MidiTake } from '../controller'
import { newTrack, songTemplate } from '../domain'
import { PPQ, type Song } from '../model'
import { writeMidi } from '../smf'
import { result, transaction } from './db'
import { hashBytes } from './hash'
import {
  captureClock,
  checkEntries,
  MIDI_EVENT_LIMIT,
  type MidiClock,
  type MidiEntry,
  type MidiPacket,
  type MidiTakeInfo,
} from './midiFormat'
import { check, checkRevision, digestId, integer, record, safeId } from './validate'
import { assertWriter } from './writer'

const HEADER = 'midi1.header'
const CLOCK = 'midi1.clock'
const BATCH = 'midi1.batch'
const CLOCK_BYTES = 2 * 1024 ** 2
const BATCH_BYTES = 32768
const HEADER_BYTES = 16384
const encoder = new TextEncoder()
type Key = Pick<MidiTakeInfo, 'id' | 'projectId' | 'stamp'>
type Header = Omit<MidiTakeInfo, 'stamp' | 'active' | 'damaged'> & {
  batches: number
  owner: string
  clock: string
  head: string
  sealed: boolean
}
type Signed = { data: string; stamp: string }

function sign(data: string, max: number) {
  check(typeof data === 'string' && data.length <= max, 'MIDI checkpoint size')
  const bytes = encoder.encode(data)
  check(bytes.length <= max, 'MIDI checkpoint size')
  return hashBytes(bytes)
}
function signed(value: unknown, max: number): Signed {
  const data = JSON.stringify(value)
  return { data, stamp: sign(data, max) }
}
function checked(row: Signed, max: number) {
  check(record(row) && digestId(row.stamp) && sign(row.data, max) === row.stamp, 'MIDI checkpoint checksum')
  return JSON.parse(row.data)
}
function validateHeader(h: Header, id: string) {
  check(
    record(h) && h.id === id && safeId(h.id) && safeId(h.projectId) && safeId(h.trackId) && safeId(h.owner),
    'MIDI take identity',
  )
  check(
    integer(h.start) &&
      integer(h.frame) &&
      (h.pass === undefined || integer(h.pass)) &&
      integer(h.time, 0, Number.MAX_SAFE_INTEGER),
    'MIDI take position',
  )
  check(
    integer(h.events, 1, MIDI_EVENT_LIMIT) &&
      integer(h.batches, 1, h.events) &&
      typeof h.sealed === 'boolean' &&
      digestId(h.clock) &&
      digestId(h.head),
    'MIDI take checkpoint',
  )
  const t = h.target
  if (t !== undefined)
    check(
      record(t) &&
        safeId(t.setId) &&
        safeId(t.sceneId) &&
        t.trackId === h.trackId &&
        typeof t.overdub === 'boolean',
      'MIDI recording slot',
    )
  return h
}
function header(row: Signed, id: string) {
  return validateHeader(checked(row, HEADER_BYTES), id)
}
function clockSong(clock: MidiClock) {
  const song = { ...songTemplate('Recovered MIDI take'), ...captureClock(clock) }
  checkRevision({ id: 'capture', parent: null, song, time: 0, label: '', branch: '' }, {})
  return song
}
function range(id: string) {
  return IDBKeyRange.bound([BATCH, id, 0], [BATCH, id, Number.MAX_SAFE_INTEGER])
}
function batch(id: string, index: number, prior: string, entries: MidiEntry[]) {
  return signed([id, index, prior, entries], BATCH_BYTES)
}

/** One strict transaction links the immutable event batch to a new verified
 * header. A held-key checkpoint replaces only the header. */
export async function appendMidi(packet: MidiPacket, owner: string) {
  const { id, projectId, entries, initial, previous, frame, pass, sealed } = packet
  check(safeId(id) && safeId(projectId) && safeId(owner), 'MIDI session')
  checkEntries(entries)
  const clock = initial ? signed(captureClock(initial.clock), CLOCK_BYTES) : undefined
  if (initial) clockSong(initial.clock)
  return transaction(['leases', 'takeChunks'], 'readwrite', async (tx) => {
    await assertWriter(tx, projectId, owner)
    const store = tx.objectStore('takeChunks')
    const before = await result<Signed | undefined>(store.get([HEADER, id]))
    let h: Header
    if (initial && clock) {
      check(!before && previous === undefined && entries.length, 'MIDI first checkpoint')
      const t = initial.target
      h = {
        id,
        projectId,
        owner,
        start: initial.start,
        trackId: initial.trackId,
        target: t && { trackId: t.trackId, setId: t.setId, sceneId: t.sceneId, overdub: t.overdub },
        events: 0,
        batches: 0,
        clock: clock.stamp,
        head: clock.stamp,
        time: Date.now(),
        frame,
        pass,
        sealed,
      }
      store.add(clock, [CLOCK, id])
    } else {
      check(before && before.stamp === previous, 'MIDI checkpoint has changed')
      h = header(before, id)
      check(h.owner === owner && h.projectId === projectId && !h.sealed, 'MIDI take is closed')
      h.frame = frame
      h.pass = pass
      h.sealed = sealed
    }
    if (entries.length) {
      const row = batch(id, h.batches, h.head, entries)
      const key = [BATCH, id, h.batches]
      check((await result(store.getKey(key))) === undefined, 'duplicate MIDI packet')
      store.put(row, key)
      h.head = row.stamp
      h.events += entries.length
      h.batches++
    }
    validateHeader(h, id)
    const current = signed(h, HEADER_BYTES)
    store.put(current, [HEADER, id])
    // All validations and writes are queued. Start the strict commit now,
    // while the recording page still exists. transaction() awaits completion.
    tx.commit?.()
    return current.stamp
  })
}

export async function listMidi(projectId?: string): Promise<MidiTakeInfo[]> {
  const native = new Set<string>()
  const rows = await transaction(['leases', 'takeChunks'], 'readonly', async (tx) => {
    const store = tx.objectStore('takeChunks')
    const match = IDBKeyRange.bound([HEADER, ''], [HEADER, '\uffff'])
    const keys = await result(store.getAllKeys(match))
    const list: MidiTakeInfo[] = []
    for (const key of keys) {
      if (!Array.isArray(key) || key.length !== 2 || !safeId(key[1])) continue
      const id = key[1]
      const row = await result<Signed>(store.get(key))
      let h: Header
      try {
        h = header(row, id)
      } catch {
        if (!projectId)
          list.push({
            id,
            projectId: '',
            trackId: '',
            start: 0,
            time: 0,
            events: 0,
            frame: 0,
            active: false,
            damaged: true,
            stamp: '',
          })
        continue
      }
      if (projectId && h.projectId !== projectId) continue
      const lease = await result(tx.objectStore('leases').get(h.projectId))
      const sameWriter = !h.sealed && lease?.owner === h.owner
      const active = sameWriter && lease.expires > Date.now()
      if (sameWriter && lease.native === true) native.add(id)
      const { trackId, target, time, frame, pass, start, events } = h
      list.push({
        id,
        projectId: h.projectId,
        trackId,
        start,
        target,
        time,
        frame,
        pass,
        events,
        active,
        stamp: row.stamp,
      })
    }
    return list
  })
  // Native writer locks vanish on page death before the IDB lease expires.
  // The actual recovery/discard operation always reacquires the writer.
  if (native.size && typeof navigator.locks?.query === 'function') {
    const held = await navigator.locks.query().catch(() => undefined)
    if (held?.held) {
      const names = new Set(held.held.map((lock) => lock.name))
      for (const row of rows)
        if (native.has(row.id)) row.active = names.has('mixelry.writer.' + row.projectId)
    }
  }
  return rows.sort((a, b) => b.time - a.time)
}

async function snapshot(tx: IDBTransaction, key: Key, owner: string, closed: boolean) {
  check(safeId(key.id) && safeId(key.projectId) && digestId(key.stamp), 'MIDI recovery entry')
  await assertWriter(tx, key.projectId, owner)
  const row = await result<Signed | undefined>(tx.objectStore('takeChunks').get([HEADER, key.id]))
  if (!row || row.stamp !== key.stamp)
    throw new Error('The MIDI checkpoint changed. Refresh Projects and try again.')
  const h = header(row, key.id)
  check(h.projectId === key.projectId, 'MIDI project')
  if (h.owner === owner && !h.sealed && !closed)
    throw new Error('Stop the active MIDI take before recovering it.')
  return h
}

/** Replay the same FIFO note closures and loop visits used by live input. */
export class MidiReplay {
  private readonly take: MidiTake
  private readonly song: Song
  constructor(trackId: string, start: number, clock: MidiClock) {
    this.song = clockSong(clock)
    this.take = new MidiTake(trackId, start, this.song)
  }
  append(entries: MidiEntry[]) {
    checkEntries(entries)
    for (const e of entries) {
      const [frame, pass] = e
      if (e[2] === 2) this.take.release(frame, pass ?? undefined)
      else if (e[2] === 1)
        this.take.add({ kind: 'control', channel: e[3], cc: e[4], value: e[5] }, frame, pass ?? undefined)
      else
        this.take.add(
          { kind: 'note', channel: e[3], pitch: e[4], velocity: e[5], releaseVelocity: e[6] ?? undefined },
          frame,
          pass ?? undefined,
        )
    }
  }
  finish(frame: number, pass?: number) {
    const clip = this.take.finish(this.song, frame, pass)
    if (!clip) throw new Error('This checkpoint contains no recoverable notes or controls.')
    return { clip, clock: captureClock(this.song) }
  }
}
export async function readMidi(key: Key, owner: string, closed: boolean) {
  const { replay, frame, pass } = await transaction(['leases', 'takeChunks'], 'readonly', async (tx) => {
    const h = await snapshot(tx, key, owner, closed)
    const store = tx.objectStore('takeChunks')
    const raw = await result<Signed>(store.get([CLOCK, h.id]))
    check(raw?.stamp === h.clock, 'MIDI clock reference')
    const replay = new MidiReplay(h.trackId, h.start, checked(raw, CLOCK_BYTES))
    const count = await result(store.count(range(h.id)))
    check(count === h.batches, 'MIDI packet count')
    let prior = h.clock,
      events = 0
    for (let index = 0; index < count; index++) {
      const row = await result<Signed>(store.get([BATCH, h.id, index]))
      const data = checked(row, BATCH_BYTES)
      check(
        Array.isArray(data) &&
          data.length === 4 &&
          data[0] === h.id &&
          data[1] === index &&
          data[2] === prior,
        'MIDI packet order',
      )
      const entries = data[3]
      check(
        Array.isArray(entries) && entries.length && events + entries.length <= h.events,
        'MIDI packet length',
      )
      replay.append(entries)
      events += entries.length
      prior = row.stamp
    }
    check(events === h.events && prior === h.head, 'MIDI packet chain')
    return { replay, frame: h.frame, pass: h.pass }
  })
  return replay.finish(frame, pass)
}

export async function dropMidi(key: Key, owner: string, closed: boolean) {
  return transaction(['leases', 'takeChunks'], 'readwrite', async (tx) => {
    const { id } = await snapshot(tx, key, owner, closed)
    const store = tx.objectStore('takeChunks')
    store.delete(range(id))
    store.delete([CLOCK, id])
    store.delete([HEADER, id])
  })
}

export async function exportMidi(key: Key, owner: string, closed: boolean) {
  const { clip, clock } = await readMidi(key, owner, closed)
  const track = newTrack('instrument', 'Recovered MIDI take')
  track.clips.push(clip)
  return writeMidi({ ...songTemplate('Recovered MIDI take'), ...clock, tracks: [track] }, 1, PPQ * 32)
}
