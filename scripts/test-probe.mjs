import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
function run(script, args, env = {}) {
  execFileSync(process.execPath, [resolve('node_modules', script), ...args], {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  })
}
run('vite/bin/vite.js', ['build', '--mode', 'probe', '--outDir', 'artifacts/probe'])
const args = process.argv.slice(2)
if (!args.length) args.push('--project=chromium')
if (!existsSync('artifacts/probe/index.html')) throw Error('Build missing')
for (const base of ['/mixelry/', '/'])
  run(
    '@playwright/test/cli.js',
    [
      'test',
      'tests/e2e/bus.spec.ts',
      ...args,
      '--output=artifacts/bus-' + (base === '/' ? 'root' : 'subpath'),
    ],
    { MX_PROBE: '1', MX_PATH: base, MX_DIST: 'artifacts/probe', MX_PORT: '4280' },
  )
