import type { Page } from '@playwright/test'
type Virtual = {
  sent: { data: number[]; at: number }[]
  config: { sysex: boolean }
  opens: number
  clears: number
}
declare global {
  interface Window {
    virtualDevice: Virtual
  }
}
export async function simulatedPorts(page: Page) {
  await page.addInitScript(() => {
    const log: Virtual = { sent: [], config: { sysex: true }, opens: 0, clears: 0 }
    window.virtualDevice = log
    const input = {
      id: 'test-input',
      name: 'Test keys',
      state: 'connected',
      onmidimessage: null as null | ((e: { data: Uint8Array; timeStamp: number }) => void),
      open: async () => {
        log.opens++
      },
      close: async () => {},
    }
    const output = {
      id: 'test-output',
      name: 'Test receiver',
      state: 'connected',
      send(data: number[], at = performance.now()) {
        log.sent.push({ data: [...data], at })
      },
      clear() {
        log.clears++
      },
      open: async () => {},
      close: async () => {},
    }
    const access = {
      inputs: new Map([[input.id, input]]),
      outputs: new Map([[output.id, output]]),
      onstatechange: null as null | (() => void),
    }
    Object.defineProperty(navigator, 'requestMIDIAccess', {
      configurable: true,
      value: async (options: { sysex: boolean }) => {
        log.config = options
        return access
      },
    })
    window.addEventListener('test-midi-at', (e) => {
      const { timestamp, bytes } = (e as CustomEvent<{ timestamp: number; bytes: number[] }>).detail
      input.onmidimessage?.({ data: new Uint8Array(bytes), timeStamp: timestamp })
    })
    window.addEventListener('port-state', (e) => {
      input.state = (e as CustomEvent<string>).detail
      access.onstatechange?.()
    })
    window.addEventListener('test-midi', (e) =>
      input.onmidimessage?.({
        data: new Uint8Array((e as CustomEvent<number[]>).detail),
        timeStamp: performance.now(),
      }),
    )
  })
}
export const send = (p: Page, bytes: number[]) =>
  p.evaluate((data) => window.dispatchEvent(new CustomEvent('test-midi', { detail: data })), bytes)
export const unplug = (p: Page, state: string) =>
  p.evaluate((detail) => window.dispatchEvent(new CustomEvent('port-state', { detail })), state)
