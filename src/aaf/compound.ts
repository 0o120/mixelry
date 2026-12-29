import type { Job } from '../model'
import { readBytes } from '../media/common'
import { auid, check, hex, LIMIT, utf16, view } from './common'

const FREE = 0xffffffff,
  END = 0xfffffffe,
  FAT = 0xfffffffd,
  DIF = 0xfffffffc
export type Directory = {
  id: number
  name: string
  kind: number
  classId: string
  first: number
  size: number
  left: number
  right: number
  child: number
  items: Map<string, Directory>
}
function words(bytes: Uint8Array) {
  const d = view(bytes)
  const array = new Uint32Array(bytes.length / 4)
  for (let i = 0; i < array.length; i++) array[i] = d.getUint32(i * 4, true)
  return array
}

/** Read-only Compound File Binary subset. Mount directory data and the
 * bounded small-stream store. Large essence remains a list of Blob ranges. */
export class Compound {
  private size = 0
  private count = 0
  private fat = new Uint32Array()
  private used = new Uint8Array()
  private miniFat = new Uint32Array()
  private miniUsed = new Uint8Array()
  private mini = new Uint8Array()
  private streams = new Map<number, Blob>()
  private metadata = 0
  private fragments = 0
  root!: Directory
  private constructor(
    private file: Blob,
    private job: Job,
  ) {}
  static async open(blob: Blob, job: Job = {}) {
    const compound = new Compound(blob, job)
    await compound.mount()
    return compound
  }
  private mark(id: number) {
    check(id < this.count && !this.used[id], 'Missing or overlapping AAF sectors.')
    this.used[id] = 1
  }
  private chain(first: number, count: number | undefined, small = false, limit = this.count) {
    const used = small ? this.miniUsed : this.used
    const fat = small ? this.miniFat : this.fat
    if (count === 0) {
      check(first === END || first === FREE || first === 0, 'Invalid empty AAF stream.')
      return []
    }
    const ids: number[] = []
    for (let at = first; at !== END; at = fat[at]) {
      if (!(ids.length % 32768)) this.job.signal?.throwIfAborted()
      check(
        at < used.length &&
          at < fat.length &&
          !used[at] &&
          ids.length < limit &&
          (count === undefined || ids.length < count),
        'Invalid, overlapping or circular AAF sector chain.',
      )
      used[at] = 1
      ids.push(at)
    }
    check(count === undefined || ids.length === count, 'Truncated AAF sector chain.')
    return ids
  }
  private pieces(ids: number[], length: number) {
    const chunks: Blob[] = []
    let remaining = length
    for (let i = 0; i < ids.length;) {
      let next = i + 1
      while (next < ids.length && ids[next] === ids[next - 1] + 1) next++
      const first = (ids[i] + 1) * this.size
      const n = Math.min(remaining, (next - i) * this.size)
      check(
        ++this.fragments <= LIMIT.fragments && n > 0 && first + n <= this.file.size,
        'AAF data is too fragmented or incomplete.',
      )
      chunks.push(this.file.slice(first, first + n))
      remaining -= n
      i = next
    }
    check(!remaining, 'Incomplete AAF stream.')
    return new Blob(chunks)
  }
  private async sectors(ids: number[]) {
    const size = ids.length * this.size
    const blob = this.pieces(ids, size)
    return new Uint8Array(await blob.arrayBuffer())
  }
  private async mount() {
    this.job.signal?.throwIfAborted()
    check(this.file.size >= 512 && this.file.size <= LIMIT.file, 'Choose an AAF smaller than 2 GiB.')
    const header = await readBytes(this.file, 0, 512)
    const d = view(header)
    check(hex(header.subarray(0, 8)) === 'd0cf11e0a1b11ae1', 'Expected an AAF compound file.')
    const version = d.getUint16(26, true)
    const shift = d.getUint16(30, true)
    check(
      (version === 3 || version === 4) &&
        (shift === 9 || shift === 12) &&
        d.getUint16(28, true) === 0xfffe &&
        d.getUint16(32, true) === 6 &&
        d.getUint32(56, true) === 4096,
      'Unsupported AAF compound file geometry.',
    )
    this.size = 2 ** shift
    this.count = this.file.size / this.size - 1
    check(Number.isInteger(this.count) && this.count >= 2, 'Truncated AAF compound file.')
    this.used = new Uint8Array(this.count)
    const directoryCount = d.getUint32(40, true),
      fatCount = d.getUint32(44, true),
      directoryStart = d.getUint32(48, true)
    const smallStart = d.getUint32(60, true),
      smallCount = d.getUint32(64, true)
    const difCount = d.getUint32(72, true)
    let continuation = d.getUint32(68, true)
    const capacity = this.size / 4
    check(
      fatCount >= Math.ceil(this.count / capacity) &&
        fatCount <= Math.ceil(this.count / capacity) + 16 &&
        directoryCount * this.size <= LIMIT.directory &&
        smallCount * this.size <= LIMIT.mini / 16 + this.size &&
        difCount <= Math.ceil(fatCount / (capacity - 1)) + 1,
      'Invalid or oversized AAF allocation table.',
    )
    const tables: number[] = [],
      extensions: number[] = []
    function append(value: number) {
      if (value === FREE) return
      check(tables.length < fatCount, 'Extra AAF allocation table sectors.')
      tables.push(value)
    }
    for (let i = 0; i < 109; i++) append(d.getUint32(76 + 4 * i, true))
    for (let i = 0; i < difCount; i++) {
      this.job.signal?.throwIfAborted()
      this.mark(continuation)
      extensions.push(continuation)
      const row = words(await readBytes(this.file, (continuation + 1) * this.size, this.size))
      for (let j = 0; j < capacity - 1; j++) append(row[j])
      continuation = row[capacity - 1]
    }
    check(
      (continuation === END || continuation === FREE) && tables.length === fatCount,
      'Truncated AAF allocation table.',
    )
    for (const id of tables) this.mark(id)
    this.fat = words(await this.sectors(tables))
    check(
      tables.every((i) => this.fat[i] === FAT) && extensions.every((i) => this.fat[i] === DIF),
      'Damaged AAF sector allocation table.',
    )
    this.job.progress?.(0.24)
    const directoryIds = this.chain(
      directoryStart,
      directoryCount || undefined,
      false,
      LIMIT.directory / this.size,
    )
    const directory = await this.sectors(directoryIds)
    this.root = this.parseDirectory(directory)
    this.job.progress?.(0.62)
    this.miniFat = words(await this.sectors(this.chain(smallStart, smallCount)))
    check(this.root.size <= LIMIT.mini, 'AAF small-stream store exceeds 64 MiB.')
    this.miniUsed = new Uint8Array(Math.ceil(this.root.size / 64))
    check(this.miniFat.length >= this.miniUsed.length, 'Incomplete AAF small-stream table.')
    const ids = this.chain(this.root.first, Math.ceil(this.root.size / this.size))
    this.mini = new Uint8Array(await this.pieces(ids, this.root.size).arrayBuffer())
    this.job.signal?.throwIfAborted()
    this.job.progress?.(1)
  }
  private parseDirectory(bytes: Uint8Array) {
    const entries: (Directory | undefined)[] = []
    for (let p = 0; p < bytes.length; p += 128) {
      const d = view(bytes.subarray(p, p + 128))
      const kind = d.getUint8(66)
      if (!kind) {
        entries.push(undefined)
        continue
      }
      const n = d.getUint16(64, true)
      check(
        n >= 2 &&
          n <= 64 &&
          n % 2 === 0 &&
          d.getUint16(n - 2, true) === 0 &&
          (p === 0 ? kind === 5 : kind === 1 || kind === 2),
        'Invalid AAF directory entry.',
      )
      const name = utf16(bytes.subarray(p, p + n - 2))
      check(name.length > 0, 'Empty AAF directory name.')
      const size = Number(d.getBigUint64(120, true))
      check(kind === 1 || size <= LIMIT.file, 'Oversized AAF stream.')
      entries.push({
        id: p / 128,
        name,
        kind,
        size,
        first: d.getUint32(116, true),
        left: d.getUint32(68, true),
        right: d.getUint32(72, true),
        child: d.getUint32(76, true),
        classId: auid(bytes.subarray(p + 80, p + 96)),
        items: new Map(),
      })
    }
    const root = entries[0]
    check(root?.kind === 5 && root.left === FREE && root.right === FREE, 'Invalid AAF root storage.')
    const visited = new Set([0])
    const pending = [{ id: root.child, parent: root, depth: 1 }]
    while (pending.length) {
      const { id, parent, depth } = pending.pop()!
      if (id === FREE) continue
      const entry = entries[id]
      check(entry && !visited.has(id) && depth <= LIMIT.depth, 'Circular or missing AAF directory reference.')
      visited.add(id)
      const key = entry.name.toUpperCase()
      check(!parent.items.has(key), 'Ambiguous AAF directory name.')
      parent.items.set(key, entry)
      pending.push({ id: entry.left, parent, depth }, { id: entry.right, parent, depth })
      if (entry.kind === 1) pending.push({ id: entry.child, parent: entry, depth: depth + 1 })
      else check(entry.child === FREE, 'Malformed AAF data stream.')
    }
    return root
  }
  child(parent: Directory, name: string, kind: number) {
    const item = parent.items.get(name.toUpperCase())
    check(item && item.kind === kind, 'Missing AAF storage or referenced property.')
    return item
  }
  stream(entry: Directory) {
    const prior = this.streams.get(entry.id)
    if (prior) return prior
    this.job.signal?.throwIfAborted()
    check(entry.kind === 2, 'Expected an AAF data stream.')
    const { size } = entry
    let file: Blob
    if (size < 4096) {
      const ids = this.chain(entry.first, Math.ceil(size / 64), true)
      const data = new Uint8Array(size)
      for (const [n, id] of ids.entries()) {
        const count = Math.min(size - 64 * n, 64)
        check(id * 64 + count <= this.mini.length, 'Invalid mini-stream offset.')
        data.set(this.mini.subarray(id * 64, id * 64 + count), 64 * n)
      }
      file = new Blob([data])
    } else file = this.pieces(this.chain(entry.first, Math.ceil(size / this.size)), size)
    check(file.size === size, 'Incorrect AAF stream length.')
    this.streams.set(entry.id, file)
    return file
  }
  async bytes(entry: Directory) {
    check(
      entry.size <= LIMIT.property && (this.metadata += entry.size) <= LIMIT.properties,
      'AAF metadata exceeds the bounded reader.',
    )
    const bytes = await readBytes(this.stream(entry), 0, entry.size)
    this.job.signal?.throwIfAborted()
    return bytes
  }
}
