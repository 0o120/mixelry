/** Only the Wasm payload crosses into the host. Bundle UI, scripts,
 * sidecar files, links and arbitrary network paths have no loader. */
export const webclapBytes = 32 * 1024 ** 2
const maxArchive = 64 * 1024 ** 2
const maxMembers = 4096
const maximumPages = 2048
const maximumTable = 65536
const decoder = new TextDecoder('utf-8', { fatal: true })
function check(value: unknown, message = 'Invalid WebCLAP file.'): asserts value {
  if (!value) throw Error(message)
}
function ascii(bytes: Uint8Array) {
  const zero = bytes.indexOf(0)
  return decoder.decode(zero < 0 ? bytes : bytes.subarray(0, zero))
}
function octal(field: Uint8Array) {
  const s = ascii(field).trim()
  check(/^[0-7]+$/.test(s), 'Invalid archive size or checksum.')
  return parseInt(s, 8)
}
export function extractModule(tar: Uint8Array) {
  check(tar.length <= maxArchive && tar.length % 512 === 0, 'Incomplete or oversized plug-in archive.')
  let module: Uint8Array | undefined
  let files = 0
  for (let at = 0; at < tar.length;) {
    const block = tar.subarray(at, at + 512)
    if (!block.some(Boolean)) {
      check(!tar.subarray(at).some(Boolean), 'Extra data after the plug-in archive.')
      break
    }
    check(++files <= maxMembers, 'Too many entries in this plug-in bundle.')
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : block[i]
    check(octal(block.subarray(148, 156)) === sum, 'Damaged plug-in archive header.')
    const size = octal(block.subarray(124, 136))
    const kind = block[156]
    const prefix = ascii(block.subarray(345, 500))
    const name = ((prefix ? prefix + '/' : '') + ascii(block.subarray(0, 100))).replace(/^(\.\/)+/, '')
    check(
      !name.includes('\\') && !name.startsWith('/') && !name.split('/').includes('..') && !name.includes(':'),
      'Unsafe path in plug-in archive.',
    )
    check(
      [0, 48, 53, 120, 103].includes(kind),
      'Only files and directories are supported in plug-in bundles.',
    )
    at += 512
    check(at + size <= tar.length, 'Truncated plug-in archive.')
    if ((kind === 0 || kind === 48) && /(^|\/)module\.wasm$/.test(name)) {
      check(!module, 'Choose a bundle containing one module.wasm file.')
      check(size > 8 && size <= webclapBytes, 'The plug-in module must be under 32 MiB.')
      module = tar.subarray(at, at + size)
    }
    at += Math.ceil(size / 512) * 512
  }
  check(module, 'This bundle has no module.wasm file.')
  return module
}
export async function payload(input: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  check(input.length > 8 && input.length <= webclapBytes, 'Choose a WebCLAP file up to 32 MiB.')
  if ((input[0] === 0x4d && input[1] === 0x5a) || (input[0] === 0x7f && input[1] === 69))
    throw Error('This is a native plug-in. Choose a WebCLAP build (.wclap, .wasm or .wclap.tar.gz).')
  if (input[0] !== 31 || input[1] !== 139) return input
  check(
    typeof DecompressionStream === 'function',
    'This browser cannot unpack gzip. Choose a standalone .wclap file.',
  )
  const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream('gzip'))
  const reader = stream.getReader()
  let total = 0
  const parts: Uint8Array[] = []
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.length
      check(total <= maxArchive, 'The expanded plug-in bundle exceeds 64 MiB.')
      parts.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  const tar = new Uint8Array(total)
  let pos = 0
  for (const part of parts) {
    tar.set(part, pos)
    pos += part.length
  }
  return extractModule(tar)
}

function uleb(value: number) {
  const out: number[] = []
  do {
    const next = value & 127
    value >>>= 7
    out.push(value ? next | 128 : next)
  } while (value)
  return out
}
class Cursor {
  at = 0
  constructor(readonly bytes: Uint8Array) {}
  read(length: number) {
    check(length >= 0 && length <= this.bytes.length - this.at, 'Truncated WebAssembly section.')
    const p = this.at
    this.at += length
    return this.bytes.subarray(p, this.at)
  }
  byte() {
    check(this.at < this.bytes.length, 'Incomplete WebAssembly declaration.')
    return this.bytes[this.at++]
  }
  uint() {
    let value = 0
    for (let shift = 0; shift <= 28; shift += 7) {
      const byte = this.byte()
      check(shift !== 28 || byte < 16, 'Invalid WebAssembly integer.')
      value += (byte & 127) * 2 ** shift
      if (!(byte & 128)) return value
    }
    throw Error('Invalid WebAssembly integer.')
  }
  string() {
    const n = this.uint()
    check(n <= 256, 'Unsupported WebAssembly import name.')
    return decoder.decode(this.read(n))
  }
  limits(table: boolean) {
    const flags = this.uint()
    check(
      flags <= 3 && flags !== 2 && (!table || flags <= 1),
      'Use a single-threaded wasm32 WebCLAP plug-in.',
    )
    const initial = this.uint()
    const limit = table ? maximumTable : maximumPages
    check(
      initial <= (table ? 32768 : 1024),
      table ? 'Too many function entries.' : 'Plug-in needs over 64 MiB of initial memory.',
    )
    const maximum = flags & 1 ? Math.min(this.uint(), limit) : limit
    check(maximum >= initial, 'Invalid WebAssembly capacity.')
    return { initial, maximum, shared: !!(flags & 2) }
  }
}
const wasiFunctions = new Set([
  'args_get',
  'args_sizes_get',
  'environ_get',
  'environ_sizes_get',
  'clock_time_get',
  'clock_res_get',
  'random_get',
  'proc_exit',
  'sched_yield',
  'fd_write',
  'fd_read',
  'fd_seek',
  'fd_tell',
  'fd_close',
  'fd_fdstat_get',
  'fd_filestat_get',
  'fd_prestat_get',
  'fd_prestat_dir_name',
  'path_open',
  'path_filestat_get',
  'path_readlink',
  'fd_readdir',
  'fd_sync',
  'fd_advise',
  'poll_oneoff',
])
/** Check resource declarations before instantiating anything. Only lower
 * unbounded or oversized maxima on private, defined tables and memories.
 * Imported memory is constructed by us with the smaller ceiling. */
export function boundedModule(raw: Uint8Array) {
  check(raw.byteLength <= webclapBytes, 'The WebAssembly file exceeds 32 MiB.')
  const bytes = new Cursor(raw)
  const header = bytes.read(8)
  check(
    header.every((v, i) => v === [0, 97, 115, 109, 1, 0, 0, 0][i]),
    'Choose a WebCLAP build. Desktop VST and CLAP files require a native host.',
  )
  let memory: WebAssembly.MemoryDescriptor | undefined,
    defined = false,
    table = false
  let sections = 0
  const pieces = [header]
  const failures = new Set<string>()
  while (bytes.at < raw.length) {
    check(++sections <= 256, 'Too many WebAssembly sections.')
    const from = bytes.at,
      id = bytes.byte(),
      length = bytes.uint()
    const section = new Cursor(bytes.read(length))
    if (id === 2) {
      const count = section.uint()
      check(count <= 128, 'Too many imported functions.')
      for (let i = 0; i < count; i++) {
        const ns = section.string(),
          name = section.string(),
          kind = section.byte()
        if (kind === 0) {
          section.uint()
          if (ns !== 'wasi_snapshot_preview1' || !wasiFunctions.has(name)) failures.add(ns + '.' + name)
        } else if (kind === 2) {
          check(!memory && !defined && ns === 'env' && name === 'memory', 'Unsupported memory import.')
          memory = section.limits(false)
        } else throw Error('Only local WebAssembly functions and memory are supported.')
      }
      check(section.at === length)
    } else if (id === 4 || id === 5) {
      const isTable = id === 4
      check(section.uint() === 1, 'Expected one memory and one function table.')
      if (isTable) {
        check(!table && section.byte() === 112, 'Expected one function reference table.')
        table = true
      } else {
        check(!memory && !defined, 'Multiple WebAssembly memories are unsupported.')
        defined = true
      }
      const { initial, maximum, shared } = section.limits(isTable)
      check(section.at === length, 'Unsupported WebAssembly memory or table encoding.')
      const declaration = [1, ...(isTable ? [112] : []), shared ? 3 : 1, ...uleb(initial), ...uleb(maximum)]
      pieces.push(Uint8Array.of(id, ...uleb(declaration.length), ...declaration))
      continue
    }
    pieces.push(raw.subarray(from, bytes.at))
  }
  if (failures.size)
    throw Error('Unsupported host import. ' + [...failures].slice(0, 3).join(', ').slice(0, 160))
  check((memory || defined) && table, 'This file is missing the WebCLAP memory or function table.')
  const bytesOut = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of pieces) {
    bytesOut.set(part, at)
    at += part.length
  }
  const module = new WebAssembly.Module(bytesOut)
  const names = WebAssembly.Module.exports(module)
  const tableNames = names.filter((x) => x.kind === 'table')
  const memoryName = names.find((x) => x.kind === 'memory')?.name
  check(
    names.length <= 4096 &&
      tableNames.length === 1 &&
      (memory || memoryName) &&
      names.some((x) => x.kind === 'global' && x.name === 'clap_entry') &&
      names.some((x) => x.kind === 'function' && (x.name === 'malloc' || x.name === 'cabi_realloc')),
    'Missing WebCLAP entry, allocator, memory or exported table.',
  )
  return { module, memory, memoryName, tableName: tableNames[0].name }
}
export type ModulePlan = ReturnType<typeof boundedModule>
