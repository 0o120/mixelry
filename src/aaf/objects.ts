import { auid, check, hex, LIMIT, utf16, view } from './common'
import type { Compound, Directory } from './compound'

type Field = { form: number; body: Uint8Array }
const raw = 0x82,
  stream = 0x42,
  strong = 0x22,
  vector = 0x32,
  set = 0x3a,
  weak = 0x02

export const kind = {
  group: 0x0a,
  filler: 0x09,
  selector: 0x0e,
  sequence: 0x0f,
  sourceClip: 0x11,
  timecode: 0x14,
  transition: 0x17,
  content: 0x18,
  control: 0x19,
  essence: 0x23,
  aifc: 0x26,
  wave: 0x2c,
  header: 0x2f,
  network: 0x32,
  text: 0x33,
  composition: 0x35,
  master: 0x36,
  source: 0x37,
  timeline: 0x3b,
  constant: 0x3d,
  varying: 0x3e,
  sound: 0x42,
  multiple: 0x44,
  pcm: 0x48,
  importDescriptor: 0x4a,
} as const

function rational(data: Uint8Array) {
  check(data.length === 8, 'Invalid AAF rational number.')
  const d = view(data)
  const bottom = d.getInt32(4, true)
  check(bottom > 0, 'Invalid AAF rate denominator.')
  return d.getInt32(0, true) / bottom
}
export class Objects {
  private known = new Map<number, RecordNode>()
  private collections = new Map<number, RecordNode[]>()
  private links = 0
  constructor(readonly storage: Compound) {}
  async open(directory: Directory) {
    let item = this.known.get(directory.id)
    if (!item) {
      check(this.known.size < LIMIT.records, 'AAF object count exceeded.')
      const data = await this.storage.bytes(this.storage.child(directory, 'properties', 2))
      item = new RecordNode(this, directory, data)
      this.known.set(directory.id, item)
    }
    return item
  }
  async collection(parent: Directory, field: Field) {
    check(field.form === vector || field.form === set, 'Expected a strong AAF reference collection.')
    const name = utf16(field.body)
    const index = this.storage.child(parent, name + ' index', 2)
    const known = this.collections.get(index.id)
    if (known) return known
    const data = await this.storage.bytes(index)
    const d = view(data)
    const isSet = field.form === set
    const offset = isSet ? 15 : 12
    check(data.length >= offset, 'Incomplete AAF reference index.')
    const count = d.getUint32(0, true),
      keySize = isSet ? data[14] : 0
    const stride = isSet ? 8 + keySize : 4
    check(
      (!isSet || keySize === 16 || keySize === 32) &&
        count <= LIMIT.children &&
        (this.links += count) <= LIMIT.steps &&
        offset + count * stride === data.length,
      'Invalid or oversized AAF reference index.',
    )
    const records: RecordNode[] = []
    const keys = new Set<number>()
    for (let i = 0; i < count; i++) {
      const position = offset + i * stride
      const key = d.getUint32(position, true)
      check(!keys.has(key), 'Duplicate object in AAF collection.')
      keys.add(key)
      const directory = this.storage.child(parent, name + '{' + key.toString(16) + '}', 1)
      const item = await this.open(directory)
      if (isSet) {
        const identity = item.get(d.getUint16(12, true))
        if (identity)
          check(
            identity.body.length === keySize &&
              identity.body.every((value, n) => data[position + 8 + n] === value),
            'Contradictory object identifiers in AAF collection.',
          )
      }
      records.push(item)
    }
    this.collections.set(index.id, records)
    return records
  }
}

export class RecordNode {
  readonly type: number
  private fields = new Map<number, Field>()
  constructor(
    private graph: Objects,
    readonly directory: Directory,
    data: Uint8Array,
  ) {
    const id = directory.classId.match(/^0d010101-0101-([a-f0-9]{2})00-060e-2b3402060101$/)
    this.type = id ? parseInt(id[1], 16) : -1
    check(data.length >= 4 && data[0] === 0x4c, 'AAF requires little-endian property records.')
    const d = view(data),
      count = d.getUint16(2, true)
    let first = 4 + count * 6
    check(count <= 4096 && first <= data.length, 'Oversized or truncated AAF properties.')
    for (let i = 0; i < count; i++) {
      const entry = 4 + i * 6,
        pid = d.getUint16(entry, true),
        form = d.getUint16(entry + 2, true),
        n = d.getUint16(entry + 4, true)
      check(!this.fields.has(pid) && first + n <= data.length, 'Duplicate or truncated AAF property.')
      this.fields.set(pid, { form, body: data.subarray(first, first + n) })
      first += n
    }
    check(first === data.length, 'Unexpected data after AAF properties.')
  }
  get(key: number) {
    return this.fields.get(key)
  }
  has(key: number) {
    return this.fields.has(key)
  }
  private required(key: number, ...formats: number[]) {
    const value = this.fields.get(key)
    check(
      value && formats.includes(value.form),
      'Missing or incompatible AAF property 0x' + key.toString(16) + '.',
    )
    return value.body
  }
  int(key: number, fallback?: number) {
    if (!this.has(key) && fallback !== undefined) return fallback
    const data = this.required(key, raw)
    const d = view(data)
    if (data.length === 1) return data[0]
    if (data.length === 2) return d.getUint16(0, true)
    if (data.length === 4) return d.getUint32(0, true)
    check(data.byteLength === 8, 'Invalid AAF integer size.')
    const n = Number(d.getBigInt64(0, true))
    check(Number.isSafeInteger(n) && Math.abs(n) <= LIMIT.time, 'AAF integer exceeds the timing limits.')
    return n
  }
  text(key: number) {
    if (!this.has(key)) return ''
    const data = this.required(key, raw)
    check(data.length <= 8192, 'AAF text is too long.')
    return utf16(data)
  }
  rate(key: number) {
    const value = rational(this.required(key, raw))
    check(value >= 1 && value <= 768000, 'Unsupported AAF edit rate.')
    return value
  }
  factor(key: number) {
    return rational(this.required(key, raw))
  }
  indirect(key: number) {
    const data = this.required(key, raw)
    if (
      data.length !== 25 ||
      data[0] !== 0x4c ||
      auid(data.subarray(1, 17)) !== '03010100-0000-0000-060e-2b3401040101'
    )
      return
    return rational(data.subarray(17))
  }
  uid(key: number) {
    const field = this.get(key)
    if (!field) return ''
    const bytes = this.required(key, weak, raw)
    if (field.form === weak) {
      check(bytes[4] === 16 && bytes.length === 21, 'Invalid AAF weak identifier.')
      return auid(bytes.subarray(5))
    }
    return auid(bytes)
  }
  mob(key: number) {
    const bytes = this.required(key, raw, weak)
    const body = this.get(key)!.form === weak ? bytes.subarray(5) : bytes
    check(body.length === 32, 'Invalid AAF source identifier.')
    return hex(body)
  }
  ids(key: number) {
    if (!this.has(key)) return []
    const bytes = this.required(key, raw, 0xd2)
    check(bytes.length % 4 === 0 && bytes.length <= 128, 'Invalid AAF channel lookup.')
    const d = view(bytes)
    return Array.from({ length: bytes.length / 4 }, (_, i) => d.getUint32(i * 4, true))
  }
  one(key: number) {
    const name = utf16(this.required(key, strong))
    return this.graph.open(this.graph.storage.child(this.directory, name, 1))
  }
  async many(key: number) {
    const field = this.get(key)
    if (!field) return []
    return this.graph.collection(this.directory, field)
  }
  file(key: number) {
    const data = this.required(key, stream)
    check(data.length > 2 && [0x55, 0x4c, 0x42].includes(data[0]), 'Invalid AAF media stream name.')
    const name = utf16(data.subarray(1))
    return this.graph.storage.stream(this.graph.storage.child(this.directory, name, 2))
  }
}
