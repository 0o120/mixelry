import type { Page } from '@playwright/test'
export function watch(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url() + ' ' + r.status())
  })
  page.on('request', (r) => {
    if (/^https?:/.test(r.url()) && (!r.url().startsWith('http://127.0.0.1:') || r.method() !== 'GET'))
      errors.push(r.url())
  })
  return errors
}

export async function holdWorklet(page: Page) {
  // Intercept just the worklet promise, independent of whether browser
  // protocol routing sees AudioWorklet imports. Execute the actual module.
  await page.addInitScript(() => {
    const original = AudioWorklet.prototype.addModule
    AudioWorklet.prototype.addModule = async function (module, options) {
      if (String(module).includes('/worklet-')) {
        document.documentElement.dataset.engineWaiting = 'true'
        await new Promise<void>((resolve) =>
          window.addEventListener('release-engine', () => resolve(), { once: true }),
        )
        await original.call(this, module, options)
        document.documentElement.dataset.engineReady = 'true'
        return
      }
      return original.call(this, module, options)
    }
  })
  return () => page.evaluate(() => window.dispatchEvent(new Event('release-engine')))
}
