import type { ModulePlan } from './bundle'
import { bridgeModule } from './bridge-built'

const bridge = new WebAssembly.Module(bridgeModule)
const decode = new TextDecoder(),
  encode = new TextEncoder()
const functions = [
  'query',
  'restart',
  'wake',
  'callback',
  'main_thread',
  'audio_thread',
  'event_size',
  'event_get',
  'event_push',
  'rescan',
  'clear',
  'flush',
  'changed',
  'log_message',
  'read_stream',
  'write_stream',
] as const
const arenaBytes = 192 * 1024
const maxState = 1024 * 1024
export const eventLimit = 1024
export const eventStride = 56

export function requireClap(ok: unknown, message = 'Invalid WebCLAP response.'): asserts ok {
  if (!ok) throw Error(message)
}

/** This object belongs to a single disposable worker. Keep all host state
 * outside the guest memory. Re-read buffer views after calls that can grow
 * the guest heap, including shared WASI memory. */
export class Memory {
  private memory!: WebAssembly.Memory
  private view!: DataView
  private table!: WebAssembly.Table
  private functions = {} as Record<(typeof functions)[number], number>
  private start = 0
  private cursor = 0
  private extensions = new Map<string, number>()
  private pendingCallback = false
  private pendingRestart = false
  private pendingLatency = false
  private state?: Uint8Array
  private offset = 0
  private writing = false
  private seed = 648929
  private stash = new Map<string, number>()
  readonly entry: number
  readonly legacy: boolean
  readonly host: number
  readonly inputs: number
  readonly outputs: number
  readonly stream: number
  readonly events: number
  readonly scratch: number
  count = 0
  audio = false
  now = 0n
  private get data() {
    const buf = this.memory.buffer
    if (this.view?.buffer !== buf) this.view = new DataView(buf)
    return this.view
  }
  constructor(plan: ModulePlan) {
    const env: WebAssembly.ModuleImports = {}
    if (plan.memory) {
      try {
        env.memory = this.memory = new WebAssembly.Memory(plan.memory)
      } catch {
        throw Error('This plug-in needs WebAssembly memory unavailable in your browser.')
      }
    }
    const instance = new WebAssembly.Instance(plan.module, { env, wasi_snapshot_preview1: this.wasi() })
    const api = instance.exports
    if (!this.memory) this.memory = api[plan.memoryName!] as WebAssembly.Memory
    this.table = api[plan.tableName] as WebAssembly.Table
    const entry = api.clap_entry
    requireClap(entry instanceof WebAssembly.Global && typeof entry.value === 'number', 'Missing clap_entry.')
    const late = entry.value === 0
    if (typeof api._initialize === 'function') api._initialize()
    this.entry = entry.value
    // Early as-clap reactors set the entry pointer in _initialize and
    // leave the three revision fields blank. Accept only that shape.
    this.legacy = late && this.unversioned(this.entry)
    requireClap(
      this.entry > 0 && (this.u32(this.entry) === 1 || this.legacy),
      'Only CLAP 1.x modules are supported.',
    )
    const base =
      typeof api.malloc === 'function'
        ? api.malloc(arenaBytes)
        : typeof api.cabi_realloc === 'function'
          ? api.cabi_realloc(0, 0, 16, arenaBytes)
          : 0
    requireClap(
      base > 0 && Number.isInteger(base) && base % 8 === 0 && base + arenaBytes <= this.data.byteLength,
      'The plug-in could not reserve memory for the host.',
    )
    this.start = this.cursor = base
    this.bytes(base, arenaBytes).fill(0)
    this.install()
    this.host = this.reserve(48)
    this.put(
      this.host,
      1,
      2,
      11,
      0,
      this.str('mixelry'),
      this.str('mixelry'),
      this.str('https://0o120.github.io/mixelry/'),
      this.str('1.0.0'),
      this.functions.query,
      this.functions.restart,
      this.functions.wake,
      this.functions.callback,
    )
    this.extension('clap.thread-check', this.functions.main_thread, this.functions.audio_thread)
    this.extension('clap.params', this.functions.rescan, this.functions.clear, this.functions.flush)
    this.extension('clap.latency', this.functions.changed)
    this.extension('clap.log', this.functions.log_message)
    this.inputs = this.reserve(12)
    this.outputs = this.reserve(8)
    this.stream = this.reserve(8)
    this.events = this.reserve(eventStride * eventLimit)
    this.scratch = this.reserve(4096)
    this.put(this.inputs, 0, this.functions.event_size, this.functions.event_get)
    this.put(this.outputs, 0, this.functions.event_push)
  }
  unversioned(ptr: number) {
    return this.u32(ptr) === 0 && this.u32(ptr + 4) === 0 && this.u32(ptr + 8) === 0
  }
  private extension(name: string, ...functions: number[]) {
    const p = this.reserve(4 * functions.length)
    this.put(p, ...functions)
    this.extensions.set(name, p)
  }
  reserve(n: number) {
    const ptr = this.cursor
    this.cursor += (n + 15) & ~15
    requireClap(this.cursor <= this.start + arenaBytes, 'Insufficient plug-in host memory.')
    return ptr
  }
  bytes(ptr: number, n: number) {
    requireClap(
      Number.isSafeInteger(ptr) &&
        Number.isSafeInteger(n) &&
        ptr >= 0 &&
        n >= 0 &&
        ptr + n <= this.data.byteLength,
      'Plug-in returned an invalid memory range.',
    )
    return new Uint8Array(this.memory.buffer, ptr, n)
  }
  floats(ptr: number, n: number) {
    return new Float32Array(this.memory.buffer, ptr, n)
  }
  str(s: string) {
    const prior = this.stash.get(s)
    if (prior) return prior
    const encoded = encode.encode(s)
    const ptr = this.reserve(encoded.length + 1)
    this.bytes(ptr, encoded.length).set(encoded)
    this.stash.set(s, ptr)
    return ptr
  }
  text(ptr: number, max = 256) {
    if (!ptr) return ''
    const b = this.bytes(ptr, Math.min(this.data.byteLength - ptr, max))
    const last = b.indexOf(0)
    requireClap(last !== -1, 'A plug-in text field exceeds its limit.')
    return decode
      .decode(b.slice(0, last))
      .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
      .trim()
  }
  u32(p: number) {
    return this.data.getUint32(p, true)
  }
  dbl(p: number) {
    return this.data.getFloat64(p, true)
  }
  put(p: number, ...fields: number[]) {
    const d = this.data
    for (let i = 0; i < fields.length; i++) d.setUint32(p + i * 4, fields[i], true)
  }
  setU32(p: number, v: number) {
    this.data.setUint32(p, v, true)
  }
  setDouble(p: number, v: number) {
    this.data.setFloat64(p, v, true)
  }
  set64(p: number, v: bigint) {
    this.data.setBigInt64(p, v, true)
  }
  short(p: number, v: number) {
    this.data.setInt16(p, v, true)
  }
  call(p: number, ...args: number[]) {
    const index = this.u32(p)
    requireClap(index > 0 && index < this.table.length, 'Missing plug-in callback.')
    const f = this.table.get(index)
    requireClap(typeof f === 'function', 'Unavailable plug-in operation.')
    const result: unknown = f(...args)
    if (result === undefined) return 0
    requireClap(typeof result === 'number' && Number.isInteger(result), 'Unexpected WebCLAP result.')
    return result
  }
  beginState(data?: Uint8Array) {
    this.state = data ?? new Uint8Array(maxState)
    this.offset = 0
    this.writing = !data
    this.put(this.stream, 0, this.writing ? this.functions.write_stream : this.functions.read_stream)
  }
  endState() {
    const result = this.writing && this.state ? this.state.slice(0, this.offset) : undefined
    this.state = undefined
    this.offset = 0
    return result
  }
  takeCallback() {
    const pending = this.pendingCallback
    this.pendingCallback = false
    return pending
  }
  checkChange() {
    requireClap(!this.pendingRestart, 'This plug-in needs dynamic reconfiguration. Choose a simpler device.')
    requireClap(!this.pendingLatency, 'The plug-in changed its delay while rendering. Try fixed settings.')
  }
  settle() {
    this.pendingLatency = this.pendingRestart = false
  }
  private transfer(write: boolean, ptr: number, amount: bigint) {
    const buffer = this.state
    if (this.audio || !buffer || this.writing !== write || amount < 0n || amount > BigInt(maxState))
      return -1n
    const count = Math.min(Number(amount), buffer.length - this.offset)
    if (write && count !== Number(amount)) return -1n
    const guest = this.bytes(ptr, count)
    if (write) buffer.set(guest, this.offset)
    else guest.set(buffer.subarray(this.offset, this.offset + count))
    this.offset += count
    return BigInt(count)
  }
  private install() {
    const none = () => {}
    const exports = new WebAssembly.Instance(bridge, {
      env: {
        mx_query: (_host: number, p: number) => this.extensions.get(this.text(p)) ?? 0,
        mx_restart: () => {
          this.pendingRestart = true
        },
        mx_callback: () => {
          this.pendingCallback = true
        },
        mx_main: () => +!this.audio,
        mx_audio: () => +this.audio,
        mx_wake: none,
        mx_push: () => 0,
        mx_flush: none,
        mx_rescan: none,
        mx_clear: none,
        mx_changed: () => {
          this.pendingLatency = true
        },
        mx_log: none,
        mx_size: () => this.count,
        mx_get: (_list: number, i: number) => (i >= 0 && i < this.count ? this.events + i * eventStride : 0),
        mx_read: (_s: number, p: number, n: bigint) => this.transfer(false, p, n),
        mx_write: (_s: number, p: number, n: bigint) => this.transfer(true, p, n),
      },
    }).exports
    const start = this.table.grow(functions.length)
    functions.forEach((key, i) => {
      this.table.set(start + i, exports[key])
      this.functions[key] = start + i
    })
  }
  /** A closed preview1 environment. No network, disk, user arguments,
   * environment, wall clock, machine entropy or logging channel. */
  private wasi() {
    const badFile = () => 8
    const unsupported = () => 52
    const empty = (a: number, b: number) => {
      this.setU32(a, 0)
      this.setU32(b, 0)
      return 0
    }
    return {
      args_get: () => 0,
      environ_get: () => 0,
      args_sizes_get: empty,
      environ_sizes_get: empty,
      clock_res_get: (_id: number, ptr: number) => {
        this.set64(ptr, 1000000n)
        return 0
      },
      clock_time_get: (_id: number, _precision: bigint, ptr: number) => {
        this.set64(ptr, this.now)
        return 0
      },
      random_get: (ptr: number, n: number) => {
        if (n < 0 || n > 65536) return 28
        const out = this.bytes(ptr, n)
        for (let i = 0; i < n; i++) {
          this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0
          out[i] = this.seed >>> 24
        }
        return 0
      },
      fd_write: (fd: number, iovec: number, n: number, written: number) => {
        if (fd !== 1 && fd !== 2) return 8
        if (n < 0 || n > 256) return 28
        let total = 0
        for (let i = 0; i < n; i++) total += this.u32(iovec + i * 8 + 4)
        this.setU32(written, total)
        return 0
      },
      fd_close: badFile,
      fd_seek: badFile,
      fd_tell: badFile,
      fd_prestat_get: badFile,
      fd_prestat_dir_name: badFile,
      fd_fdstat_get: badFile,
      fd_filestat_get: badFile,
      fd_read: badFile,
      fd_readdir: badFile,
      fd_sync: badFile,
      fd_advise: badFile,
      path_open: badFile,
      path_readlink: badFile,
      path_filestat_get: badFile,
      poll_oneoff: unsupported,
      sched_yield: () => 0,
      proc_exit: () => {
        throw Error('The plug-in stopped during processing.')
      },
    }
  }
}
