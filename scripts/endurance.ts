/** Keep npm commands identical under PowerShell, cmd and POSIX shells.
 * The original environment variables still work for individual harnesses. */
const channels: string[] = []
for (const value of process.argv.slice(2)) {
  if (value.startsWith('--run=')) process.env.MIXELRY_ENGINE_RUN = value.slice(6)
  else if (value.startsWith('--seconds=')) {
    const seconds = Number(value.slice(10))
    if (!Number.isFinite(seconds) || seconds <= 0) throw Error('Use a positive measurement time.')
    process.env.MIXELRY_ENGINE_SECONDS = String(seconds)
  } else if (value === '--trace') process.env.MIXELRY_ENGINE_TRACE = '1'
  else if (['chromium', 'chrome', 'msedge', 'firefox', 'webkit'].includes(value)) channels.push(value)
  else throw Error('Use --run=mix32, --seconds=300, --trace or a browser project name.')
}
process.env.MIXELRY_ENGINE_RUN ??= 'mix32'
process.argv.splice(2, process.argv.length - 2, ...channels)
await import('./engine-browser.ts')
export {}
