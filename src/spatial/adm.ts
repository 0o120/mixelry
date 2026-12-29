import { RATE } from '../model'
import { layouts, type Layout } from './model'
import type { ObjectPlane } from './motion'

/** BS.2094 common definitions. Keep the physical channels in WAVE speaker
 * order, including backs before sides. CHNA maps them to the ADM pack. */
const common: Partial<Record<Layout, { pack: number; channels: number[] }>> = {
  '5.1': { pack: 3, channels: [1, 2, 3, 4, 5, 6] },
  '7.1': { pack: 15, channels: [1, 2, 3, 4, 28, 29, 10, 11] },
  '5.1.4': { pack: 5, channels: [1, 2, 3, 4, 5, 6, 13, 15, 16, 18] },
  '7.1.4': { pack: 23, channels: [1, 2, 3, 4, 28, 29, 10, 11, 34, 35, 30, 31] },
}
type Assignment = { uid: string; track: string; pack: string }
type ObjectData = Pick<ObjectPlane, 'feed' | 'path'>
const hex = (n: number, width = 4) => n.toString(16).toUpperCase().padStart(width, '0')
const encoder = new TextEncoder()
function xml(s: string) {
  const text = Array.from(s, (c) => {
    const code = c.codePointAt(0)!
    return code < 32 || code === 0xfffe || code === 0xffff ? ' ' : c
  }).join('')
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}
const billion = 1000000000n
function ns(sample: number) {
  return (BigInt(sample) * billion + 24000n) / 48000n
}
function stamp(n: bigint) {
  const s = Number(n / billion)
  const pad = (v: number) => v.toString().padStart(2, '0')
  return (
    pad(Math.floor(s / 3600)) +
    ':' +
    pad(Math.floor(s / 60) % 60) +
    ':' +
    pad(s % 60) +
    '.' +
    String(n % billion).padStart(9, '0')
  )
}
function ref(name: string, id: string) {
  const tag = 'audio' + name + 'IDRef'
  return '<' + tag + '>' + id + '</' + tag + '>'
}
function document(name: string, layout: Layout, objects: ObjectData[], frames: number) {
  const bed = common[layout]
  if (!bed || bed.channels.length !== layouts[layout].length)
    throw Error('Choose a supported ADM bed layout.')
  const assignments: Assignment[] = []
  const all: string[] = [],
    audioObjects: string[] = [],
    packs: string[] = [],
    formats: string[] = [],
    streams: string[] = [],
    tracks: string[] = []
  const programme = xml(name),
    duration = stamp(ns(frames))
  const zero = stamp(0n)
  function channel(track: string, pack: string) {
    const uid = 'ATU_' + hex(assignments.length + 1, 8)
    assignments.push({ uid, track, pack })
    return '<audioTrackUIDRef>' + uid + '</audioTrackUIDRef>'
  }
  function addObject(label: string, pack: string, uids: string) {
    const id = 'AO_' + hex(0x1001 + audioObjects.length)
    all.push(ref('Object', id))
    audioObjects.push(
      '<audioObject audioObjectID="' +
        id +
        '" audioObjectName="' +
        label +
        '" start="' +
        zero +
        '" duration="' +
        duration +
        '">' +
        ref('PackFormat', pack) +
        uids +
        '</audioObject>',
    )
  }
  const bedPack = 'AP_0001' + hex(bed.pack)
  addObject(
    layout + ' bed',
    bedPack,
    bed.channels.map((n) => channel('AT_0001' + hex(n) + '_01', bedPack)).join(''),
  )
  const pcm = ' formatDefinition="PCM" formatLabel="0001"'
  const type = ' typeDefinition="Objects" typeLabel="0003"'
  for (const [i, obj] of objects.entries()) {
    const label = xml(obj.feed.name)
    const code = '0003' + hex(0x1001 + i),
      pack = 'AP_' + code,
      channelId = 'AC_' + code,
      stream = 'AS_' + code,
      track = 'AT_' + code + '_01'
    addObject(label, pack, channel(track, pack))
    packs.push(
      '<audioPackFormat audioPackFormatID="' +
        pack +
        '" audioPackFormatName="' +
        label +
        '"' +
        type +
        '>' +
        ref('ChannelFormat', channelId) +
        '</audioPackFormat>',
    )
    const blocks = obj.path.map((segment, j) => {
      const start = ns(segment.start),
        length = ns(segment.end) - start
      const phi = Number(segment.azimuth.toFixed(9))
      return (
        '<audioBlockFormat audioBlockFormatID="AB_' +
        code +
        '_' +
        hex(j + 1, 8) +
        '" rtime="' +
        stamp(start) +
        '" duration="' +
        stamp(length) +
        '">' +
        '<position coordinate="azimuth">' +
        phi +
        '</position><position coordinate="elevation">' +
        Number(segment.elevation.toFixed(9)) +
        '</position><position coordinate="distance">1</position>' +
        (length === 0n ? '<jumpPosition>1</jumpPosition>' : '') +
        '</audioBlockFormat>'
      )
    })
    formats.push(
      '<audioChannelFormat audioChannelFormatID="' +
        channelId +
        '" audioChannelFormatName="' +
        label +
        '"' +
        type +
        '>' +
        blocks.join('') +
        '</audioChannelFormat>',
    )
    streams.push(
      '<audioStreamFormat audioStreamFormatID="' +
        stream +
        '" audioStreamFormatName="PCM ' +
        label +
        '"' +
        pcm +
        '>' +
        ref('ChannelFormat', channelId) +
        ref('TrackFormat', track) +
        '</audioStreamFormat>',
    )
    tracks.push(
      '<audioTrackFormat audioTrackFormatID="' +
        track +
        '" audioTrackFormatName="PCM ' +
        label +
        '"' +
        pcm +
        '>' +
        ref('StreamFormat', stream) +
        '</audioTrackFormat>',
    )
  }
  const uids = assignments.map(
    ({ uid, track, pack }) =>
      '<audioTrackUID UID="' +
      uid +
      '" sampleRate="48000" bitDepth="24">' +
      ref('TrackFormat', track) +
      ref('PackFormat', pack) +
      '</audioTrackUID>',
  )
  const data = encoder.encode(
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<ebuCoreMain xmlns="urn:ebu:metadata-schema:ebuCore_2017"><coreMetadata><format><audioFormatExtended>' +
      '<audioProgramme audioProgrammeID="APR_1001" audioProgrammeName="' +
      programme +
      '" start="' +
      zero +
      '" end="' +
      duration +
      '">' +
      ref('Content', 'ACO_1001') +
      '</audioProgramme>' +
      '<audioContent audioContentID="ACO_1001" audioContentName="' +
      programme +
      '">' +
      all.join('') +
      '</audioContent>' +
      [audioObjects, packs, formats, streams, tracks, uids].map((v) => v.join('')).join('') +
      '</audioFormatExtended></format></coreMetadata></ebuCoreMain>',
  )
  return { assignments, data }
}

/** Direct BS.2088 container, PCM format 1 with explicit track identities.
 * Durations use differences of rounded boundaries to keep all adjacent
 * metadata blocks contiguous, including long exported selections. */
export function admHeader(name: string, layout: Layout, objects: ObjectData[], frames: number) {
  if (!Number.isSafeInteger(frames) || frames < 1 || frames >= 360000 * RATE)
    throw Error('ADM delivery requires a nonempty interval shorter than 100 hours.')
  const { assignments, data } = document(name, layout, objects, frames)
  const count = assignments.length
  const mapSize = 4 + 40 * count
  const header = new Uint8Array(12 + 36 + 24 + 8 + mapSize + 8 + data.length + (data.length & 1) + 8)
  const stride = 3 * count,
    size = frames * stride
  const v = new DataView(header.buffer)
  const ascii = (at: number, value: string) => header.set(encoder.encode(value), at)
  function tag(at: number, key: string, length: number) {
    ascii(at, key)
    v.setUint32(at + 4, length, true)
  }
  tag(0, 'BW64', 0xffffffff)
  ascii(8, 'WAVE')
  tag(12, 'ds64', 28)
  v.setBigUint64(20, BigInt(header.length - 8 + size + (size & 1)), true)
  v.setBigUint64(28, BigInt(size), true)
  // The two reserved words at 36 and 40 and table length at 44 stay zero.
  tag(48, 'fmt ', 16)
  v.setUint16(56, 1, true)
  v.setUint16(58, count, true)
  v.setUint32(60, RATE, true)
  v.setUint32(64, RATE * stride, true)
  v.setUint16(68, stride, true)
  v.setUint16(70, 24, true)
  tag(72, 'chna', mapSize)
  v.setUint16(80, count, true)
  v.setUint16(82, count, true)
  for (const [i, record] of assignments.entries()) {
    const at = 84 + i * 40
    v.setUint16(at, i + 1, true)
    ascii(at + 2, record.uid)
    ascii(at + 14, record.track)
    ascii(at + 28, record.pack)
  }
  tag(80 + mapSize, 'axml', data.length)
  header.set(data, 88 + mapSize)
  tag(header.length - 8, 'data', 0xffffffff)
  return header
}
