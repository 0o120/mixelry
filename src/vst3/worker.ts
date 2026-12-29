import { readKit, readDevice, maxPasses } from './kit'
import {
  readCatalog,
  encodeAudio,
  checkOutput,
  type LabInfo,
  type Reply,
  type Start,
  type JobRequest,
} from './packets'

type Guest = {
  add_listener(name: string, handler: (value: number) => void): void
  create_file(path: string, bytes: Uint8Array): Promise<void>
  read_file(path: string): Promise<Uint8Array | undefined>
  stop(): Promise<void>
  run(): Promise<void>
}
type Constructor = new (options: Record<string, unknown>) => Guest
let guest: Guest | undefined,
  info: LabInfo | undefined,
  fault = '',
  active = false,
  expected = 1
function emit(message: Reply, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer })
}
function notify(step: string) {
  emit({ op: 'opening', step })
}
const delay = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))
const decode = new TextDecoder()
async function waitFor(machine: Guest, index: number) {
  const end = performance.now() + (index ? 120000 : 300000)
  while (performance.now() < end) {
    const state = await machine.read_file('/status' + index).catch(() => undefined)
    if (state?.length) {
      const response = decode.decode(state)
      if (response === index + ' 0\n') return
      if (response.endsWith('\n'))
        throw Error('The Windows host could not complete this pass. Reload the lab to try again.')
    }
    if (fault) throw Error(fault)
    await delay(index ? 27 : 250)
  }
  throw Error('The Windows lab timed out. Your original clip is unchanged.')
}
async function open(task: Start) {
  const start = performance.now()
  notify('Checking the selected files')
  const device = await readDevice(task.device)
  const [js, wasm, bios, vga, kernel, image] = await readKit(task.kit)
  // These bytes come exclusively from the exact pinned runtime. No project
  // content, render state, WASM file, caller-provided URL, or plug-in bytes
  // can be evaluated as JavaScript by this loader.
  const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }))
  let V86: Constructor
  try {
    ;({ V86 } = await import(/* @vite-ignore */ url))
  } finally {
    URL.revokeObjectURL(url)
  }
  const wasmURL = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }))
  notify('Starting the temporary x64 system')
  const machine = (guest = new V86({
    wasm_path: wasmURL,
    memory_size: 1024 * 1024 * 1024,
    vga_memory_size: 4 * 1024 * 1024,
    bios: { buffer: bios },
    vga_bios: { buffer: vga },
    bzimage: { buffer: kernel },
    initrd: { buffer: image },
    cmdline:
      'console=ttyS0,115200 earlyprintk=serial,ttyS0,115200 rdinit=/init maxcpus=1 loglevel=4 quiet random.trust_cpu=on',
    disable_mouse: true,
    disable_keyboard: true,
    disable_speaker: true,
    autostart: false,
    acpi: false,
    // A new RAM-backed exchange. No system disks, remote filesystem or network relay.
    filesystem: {},
  }))
  let line = ''
  machine.add_listener('serial0-output-byte', (ch) => {
    if (ch === 10) {
      const text = line.trim()
      line = ''
      if (text === 'lab/graphics') notify('Preparing the virtual display')
      if (text === 'lab/start') notify('Starting Wine and opening Open Utility')
      if (text.startsWith('lab/error-') || text === 'lab/closed')
        fault = 'The Windows guest stopped. Restart the lab before continuing.'
    } else if (ch !== 13 && line.length < 64) line += String.fromCharCode(ch)
  })
  await new Promise<void>((resolve) => machine.add_listener('emulator-ready', () => resolve()))
  URL.revokeObjectURL(wasmURL)
  await machine.create_file('/device', device)
  await machine.run()
  await waitFor(machine, 0)
  const catalog = await machine.read_file('/params')
  if (!catalog) throw Error('No controls were returned by the Windows test host.')
  info = readCatalog(catalog)
  await machine.stop()
  emit({ op: 'ready', info, elapsed: performance.now() - start })
}
async function render(task: JobRequest) {
  const machine = guest
  if (!machine || !info || task.serial !== expected || task.serial > maxPasses)
    throw Error('Start a new lab session.')
  const start = performance.now()
  const packet = encodeAudio(task, info)
  await machine.create_file('/input' + task.serial, packet)
  await machine.run()
  await waitFor(machine, task.serial)
  await machine.stop()
  const data = await machine.read_file('/output' + task.serial)
  if (!data) throw Error('The Windows host did not return audio.')
  const result = checkOutput(data, task.audio[0].length, task.serial, performance.now() - start)
  expected++
  emit({ op: 'done', result }, [result.pcm.channels[0].buffer])
}
self.onmessage = async ({ data }: MessageEvent<Start | JobRequest>) => {
  try {
    if (active || (data.op === 'open' && guest)) throw Error('This test host is busy.')
    active = true
    if (data.op === 'open') await open(data)
    else await render(data)
  } catch (e) {
    emit({ op: 'error', message: e instanceof Error ? e.message.slice(0, 260) : 'The VST3 lab stopped.' })
  } finally {
    active = false
  }
}
