import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
const projects = process.argv.slice(2)
if (!projects.length) projects.push('--project=chromium')
for (const isolated of ['0', '1'])
  for (const path of ['/', '/mixelry/']) {
    const target =
      'artifacts/punch-' + (isolated === '1' ? 'isolated-' : 'default-') + (path === '/' ? 'root' : 'path')
    console.log('Punch and multichannel regressions', path, 'MX_ISOLATED=' + isolated)
    execFileSync(
      process.execPath,
      [
        resolve('node_modules/@playwright/test/cli.js'),
        'test',
        'tests/e2e/collection.spec.ts',
        'tests/e2e/multichannel.spec.ts',
        '--grep',
        'automatic punch|six input planes',
        ...projects,
        '--output=' + target,
      ],
      {
        windowsHide: true,
        stdio: 'inherit',
        env: { ...process.env, MX_PATH: path, MX_ISOLATED: isolated, MX_PORT: process.env.MX_PORT ?? '4632' },
      },
    )
  }
