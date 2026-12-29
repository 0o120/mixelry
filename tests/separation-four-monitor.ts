/** Isolated browser benchmark only. Install counters before importing ORT. */
const memories = new Set<WebAssembly.Memory>()
WebAssembly.Memory = new Proxy(WebAssembly.Memory, {
  construct(t, args, n) {
    const m = Reflect.construct(t, args, n) as WebAssembly.Memory
    memories.add(m)
    return m
  },
})
for (const key of ['instantiate', 'instantiateStreaming'] as const) {
  const start = WebAssembly[key]
  if (!start) continue
  Reflect.set(
    WebAssembly,
    key,
    new Proxy(start, {
      apply: async (t, owner, args) => {
        const result = await Reflect.apply(t, owner, args)
        for (const group of [(result.instance ?? result).exports, ...Object.values(args[1] ?? {})]) {
          for (const v of Object.values(group ?? {})) if (v instanceof WebAssembly.Memory) memories.add(v)
        }
        return result
      },
    }),
  )
}
let submits = 0
if (typeof GPUQueue !== 'undefined') {
  const submit = GPUQueue.prototype.submit
  GPUQueue.prototype.submit = function (commands) {
    submits++
    return submit.call(this, commands)
  }
}
Object.assign(globalThis, {
  auditMemory: () => ({ submits, wasm: [...memories].reduce((sum, m) => sum + m.buffer.byteLength, 0) }),
})

export {}
