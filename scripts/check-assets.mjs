import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
const files = (await readdir('dist', { recursive: true })).map((s) => s.replaceAll('\\', '/'))
let total = 0
for (const file of files) {
  const path = join('dist', file),
    info = await stat(path)
  if (!info.isFile()) continue
  total += info.size
  assert(info.size > 0 && info.size < 100 * 1024 ** 2, 'Review file size ' + file)
  assert(
    !/\.(wav|mp3|ogg|aif|flac|mixelry|env|map|zip|mp4)$/i.test(file),
    'Unexpected media or private input in dist',
  )
  if (!/\.(html|js|css)$/.test(file)) continue
  const code = await readFile(path, 'utf8')
  assert(
    !code.includes('__mixelryBusEvidence') && !code.includes('mixelry-bus-probe'),
    'Test code leaked into ' + file,
  )
  if (file === 'index.html') {
    assert(!/(href|src)=["'](https?:|\/)/.test(code), 'Build needs relative URLs')
    assert(code.includes('Content-Security-Policy'), 'Missing static content policy')
  }
  if (file !== 'mixelry-sw.js')
    for (const match of code.matchAll(
      /(?:["'(])((?:\.\/)?(?:assets\/)?[\w.-]+-[\w-]{7,}\.(?:js|css|woff2|wasm|svg))["')]/g,
    )) {
      const f = match[1].replace(/^\.\//, '')
      assert(files.includes(f) || files.includes('assets/' + f), 'Missing asset ' + f + ' in ' + file)
    }
}
for (const file of ['mixelry-sw.js', 'manifest.webmanifest', 'icon.svg', 'THIRD_PARTY.txt', 'index.html'])
  assert(files.includes(file), 'Missing ' + file)
for (const prefix of ['worklet', 'worker', 'feeder'])
  assert(
    files.some((n) => n.startsWith('assets/' + prefix + '-')),
    'Missing ' + prefix,
  )
// Keep optional local banks from bringing a second encoder dependency tree
// into the offline shell via a nested worker build.
for (const name of ['mediabunny-mp3-encoder', 'mediabunny-flac-encoder', 'vorbis', 'mpg123-decoder']) {
  const entries = files.filter((f) => f.startsWith('assets/' + name + '-') && f.endsWith('.js'))
  assert.equal(
    entries.length,
    1,
    'Check the ' + name + ' worker inputs. Found ' + entries.length + ' bundles.',
  )
}
console.log('Static build', files.length, 'paths,', (total / 1048576).toFixed(2), 'MiB')
